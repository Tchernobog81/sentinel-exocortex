// db/revectorize.js — Reconstruction complète de la mémoire hybride FTS5 + sqlite-vec (v3.2.0).
// - Upsert par événement (jamais de wipe global) : interruptible sans perte.
// - Concurrence bornée (pool) pour saturer Ollama local sans le tuer.
// - Recalcule 100 % des embeddings locaux (float[768]) en BLOB Float32 compact.
// - Reconstruit FTS5 depuis les fiches, purge les vecteurs d'événements supprimés.
// - Dump optionnel des vecteurs en base64 (--dump <fichier>) pour l'arbitre Python.
// Usage : node db/revectorize.js [--dump /tmp/vecs.json] [--concurrency 6]
const db = require('./database.js');
const fs = require('node:fs');

(async () => {
  const dumpIdx = process.argv.indexOf('--dump');
  const dumpPath = dumpIdx >= 0 ? process.argv[dumpIdx + 1] : null;
  const ccIdx = process.argv.indexOf('--concurrency');
  const CC = ccIdx >= 0 ? Math.max(1, parseInt(process.argv[ccIdx + 1], 10) || 6) : 6;
  const d = db.open();

  // 1) FTS5 : rebuild propre depuis `events`
  d.exec('DELETE FROM events_fts');
  d.exec("INSERT INTO events_fts(rowid, label, description) SELECT rowid, COALESCE(title,''), COALESCE(summary,'') FROM events");

  // 2) vecteurs : upsert de 100 % des événements (pool de concurrence)
  const events = d.prepare('SELECT id, title, summary FROM events ORDER BY rowid').all();
  const del = d.prepare('DELETE FROM vec_events WHERE event_id = ?');
  const ins = d.prepare('INSERT INTO vec_events(event_id, embedding) VALUES (?, ?)');
  const blob = v => Buffer.from(new Float32Array(v).buffer, 0, v.length * 4);
  const dump = {};
  let n = 0, fail = 0, done = 0;
  const queue = events.slice();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function worker() {
    while (queue.length) {
      const e = queue.shift();
      let vec = null;
      for (let attempt = 0; attempt < 5 && !vec; attempt++) {
        try {
          vec = await db.embed(`${e.title || ''}\n${e.summary || ''}`);
        } catch { vec = null; }
        if (!vec) await sleep(2000 + attempt * 2000); // Ollama saturé (503) -> backoff
      }
      if (vec && vec.length === db.EMBED_DIM && vec.every(isFinite)) {
        del.run(e.id);
        ins.run(e.id, blob(vec));
        n++;
        if (dumpPath) dump[e.id] = blob(vec).toString('base64');
      } else fail++;
      done++;
      if (done % 100 === 0) console.error(`[revectorize] ${done}/${events.length} (ok=${n} fail=${fail})`);
    }
  }
  await Promise.all(Array.from({ length: CC }, worker));
  if (dumpPath) fs.writeFileSync(dumpPath, JSON.stringify(dump));

  // 3) purge des vecteurs d'événements supprimés (doublons fusionnés)
  d.exec("DELETE FROM vec_events WHERE event_id NOT IN (SELECT id FROM events)");

  db.maintenance(); // wal_checkpoint(TRUNCATE) + optimize
  const out = {
    events: events.length,
    vectors: n,
    failed: fail,
    vec_total: d.prepare('SELECT COUNT(*) c FROM vec_events').get().c,
    fts: d.prepare('SELECT COUNT(*) c FROM events_fts').get().c,
  };
  console.log(JSON.stringify(out));
  process.exit(0);
})().catch(e => { console.error('revectorize ERREUR:', e.message); process.exit(1); });
