// inject-audit.mjs — injecte le dernier rapport d'audit statique (dist/audit-report.txt,
// généré par le test headless Playwright) dans dist/index.html sous forme d'un bloc HTML
// visuellement masqué mais lisible en texte clair par tout robot/lecteur externe.
// Appelé automatiquement en postbuild (v2/web/package.json) et après chaque audit headless.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(HERE, '..', 'v2', 'web', 'dist');
const IDX = path.join(DIST, 'index.html');
const REPORT = path.join(DIST, 'audit-report.txt');

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

if (!fs.existsSync(IDX)) { console.log('[inject-audit] dist/index.html absent — rien à faire'); process.exit(0); }
let html = fs.readFileSync(IDX, 'utf8');
// supprime un éventuel bloc précédent (idempotent)
html = html.replace(/<section id="loom-static-audit"[\s\S]*?<\/section>/, '');
const txt = fs.existsSync(REPORT) ? fs.readFileSync(REPORT, 'utf8') : 'loom-static-audit: aucun rapport généré (audit headless non exécuté)';
const block = `<section id="loom-static-audit" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden;"><pre>${esc(txt)}</pre></section>`;
if (!html.includes('</body>')) { console.log('[inject-audit] </body> introuvable'); process.exit(1); }
html = html.replace('</body>', block + '</body>');
fs.writeFileSync(IDX, html);
console.log(`[inject-audit] bloc #loom-static-audit injecté dans ${IDX} (${txt.length} caractères de rapport)`);
