# CHANGELOG - Cortex Loom

## v190 — Migration partage Didier_Data + Frontend V2.10.2 (nettoyage graphe, boîte de détails au clic)
- **Migration du dépôt** vers `/Volumes/Didier_Data/didier_share/sentinel-exocortex` (rsync -a intégral : `.git`, `data/loom.db` (intégrité `ok`, 974 événements), `dist/`, `deploy/`, `scripts/`, `node_modules/`, fichiers cachés). Chemins codés en dur réécrits (22 fichiers : plist Caddy, 6 scripts Python, shebangs venv, rag.json). Ancien dossier interne supprimé après vérification (parité rsync, git OK, services 200).
- **Point d'attention macOS découvert** : les jobs launchd du domaine user n'ont PAS accès aux volumes amovibles (TCC Full Disk Access) → EPERM/crash-loop (exit 78/126). Les 4 plists sont déplacés dans `~/Library/LaunchAgents-disabled/` (README explicatif) ; les services démarrent en **contexte session** via `scripts/start_services_session.sh` (caddy 8443, loom-v2 8787, sentinel-v1 8000, push-agent). `sovereign-ctl.sh` v190 : health-check HTTP après start, bootout automatique + fallback process direct si launchd échoue. Vérifié : 127.0.0.1:8443/8787/8000 = 200, `https://tchernom4.tailad9521.ts.net/` = 200 + loom_data.json 200.
- **Lanceur `vibe_loom.sh`** sur le partage + symlink `~/.local/bin/vibe_loom.sh` : vérifie le montage du disque, cd dans le projet, lance `vibe` avec `VIBE_CLI=rust` (CLI Rust 3.1.5). `~/.zshrc` : `VIBE_CLI=rust` + `VIBE_CWD` par défaut sur `/Volumes/Didier_Data/didier_share/projects` (créé) pour les nouveaux projets.
- **V2.10.2 graphe** : suppression des anneaux Pharmakon / doubles cercles autour des points (série custom supprimée) — marqueurs sobres sur les courbes, bordure rouge cinétique, surlignage au survol/sélection ; Pharmakon remède/poison conservé dans la boîte de détails (texte + barres).
- **V2.10.2 boîte de détails** : restaurée au **simple clic** (graphe et flux) — titre, date, badge `🔮 FICTION` / `✓ FAIT AVÉRÉ`, source primaire cliquable, résumé, analyse Pharmakon, Grand Filtre, Directive NELA ; fermeture par `×` ou `Échap`. **Navigation ⇄ fiction ↔ avéré** dans la boîte : boutons `→ Voir le signal avéré : …` / `→ Voir l'écho fictionnel : …` (realLabel/predictedBy) + ponts de similarité sémantique (jusqu'à 3, score %) ; un clic bascule la boîte sur la cible et recentre le graphe.
- **Validation headless Chromium (CDP)** 1440×900 et 1920×1080 : 0 exception, 11 séries `line` avec données (✦ SINGULARITÉ, ⏰ HORLOGE, 9 brins), 0 NaN, canvas peint, `docH == innerHeight` (aucun débordement), axe Y 495–32464, ligne MAINTENANT, header `NODE:SOVEREIGN-LOCAL` + `SYNC: 3.8 h` visibles non tronqués, aucune série pharmakon, clic → boîte ouverte (badge/bars/lien/source OK), navigation Gilgamesh → iPS (Yamanaka) OK, Échap ferme, clic flux → boîte OK. `npm run build` OK (bundle `index--JpG9iZb.js`).
- **Versions :** dashboard LOOM_VERSION 2.10.2 (v190).

## v189 — Frontend V2.10.1 : correctifs de régression V2.10.0 (3 bugs bloquants)
- **Fix CRITIQUE — plus aucune courbe/nœud peint** : le `formatter` de l'axe X de V2.10.0 appelait `winRange()`, closure définie uniquement dans l'effet d'init → `ReferenceError: winRange is not defined` à chaque frame ECharts, ce qui avortait tout le rendu canvas (seuls l'axe Y et la ligne MAINTENANT apparaissaient). Le formatter est désormais autonome (lit `dataZoom`/`xAxis` via `chart.getOption()` dans un try/catch avec repli) et **tous** les formatters (labels séries, ponts, œilleton, axe X) sont enveloppés dans `safeFmt`.
- **Axe Y restauré** : `fitYToWindow` ré-exclut les prévisions futures (comportement 2.9.4) → échelle redevenue 495–32464 au lieu de 495–46863 ; guards `isFinite` + domaine `min < max` garanti (padding 0..1 si plat).
- **Verrouillage layout anti étirement infini** : `#root` en `100dvh max-h-100dvh overflow-hidden`, shell App en `h-[100dvh] overflow-hidden`, `<main>` `flex-1 min-h-0 overflow-hidden`, grille Loom `lg:grid-rows-[minmax(0,1fr)]` + `min-w-0` sur aside/section, wrapper du graphe `relative flex-1 min-h-0 overflow-hidden`. Le `ResizeObserver` observe désormais le **wrapper** borné (jamais le canvas/SVG) et clamp la hauteur passée à `chart.resize()` à `window.innerHeight`.
- **Garde-fous anti-NaN** : `pointXY()` filtre tout point non fini (null/undefined/NaN/Infinity) avant tracé sur courbes, prédictions, ponts, arcs œilleton, anneaux Pharmakon, courbe horloge EMA ; `renderItem` custom enveloppé en try/catch ; `symbolSize` corrigé pour les data en `{value:[...]}` ; `safeNum` sur `value`/`remedy` ; le `<path>` du connecteur n'est rendu que si `!d.includes('NaN')` (viewBox propre ajouté) ; log `console.warn` si des points sont écartés.
- **Header — badge SYNC plus tronqué** : cluster droit en `flex-nowrap overflow-hidden`, texte `text-[9px] sm:text-[10px]`, `whitespace-nowrap` sur chaque badge, `NODE:/DATA:` reportés en `xl:inline`, `SYNC:` toujours visible (`shrink-0`). Testé 1280/1440/1920 px : `right` < `innerWidth`, header sur une seule ligne.
- **Brins clavier 1-5 réparés** : `BRINS` pointait des clés `category` ('IA'…) au lieu des noms de groupes affichés ('🧠 IA & COGNITION'…) → touches 1-5 désormais fonctionnelles.
- **Validation automatisée headless Chromium (CDP)** à 1280×720, 1440×900, 1920×1080 : 0 exception runtime, 10-11 séries `line` avec données (✦ SINGULARITÉ 194 pts, horloge 31 pts EMA), canvas peint (19 184 éch. à 1440 ≈ baseline 2.9.4 = 18 523), 0 item NaN, `docH == innerHeight` (aucun débordement vertical), `wrap.bottom <= innerHeight`, axe Y 495–32464, ligne MAINTENANT présente, bascule [FORCE]↔[CHRONO-S] OK (xMax 2110 ↔ 2705, Y S1-S5 0.4–5.6), raccourcis ←/→/1/Échap/?/+/- sans erreur, badge SYNC visible. `npm run build` OK. Bundle `index-LX0A9T57.js` servi 200 par Caddy (fichiers statiques relus à chaque requête, pas de reload de config nécessaire).
- **Versions :** dashboard LOOM_VERSION 2.10.1 (v189).

## v188 — Frontend V2.10.0 « IASN » : œilleton, double projection, résonance, clavier, watchdog, export
- **1. Mode Œilleton** (`LoomCore.jsx`) : simple clic nœud = focus 1 saut (nœud + voisins directs à pleine luminosité, autres nœuds/arcs à `opacity 0.15`, arcs du focus tracés avec libellés « séquence »/« pont NN% ») + recentrage caméra doux ; double-clic nœud ou `Entrée` = **tiroir latéral d'autopsie** (Pharmakon, Grand Filtre, Directive NELA, liens ⇄, sources) sans perdre le focus ; clic fond / `Échap` = quitte l'Œilleton, ferme le tiroir, reset vue.
- **2. Double projection [FORCE] ↔ [CHRONO-S]** : basculeur HUD. CHRONO-S = X temps avec zone 2025+ dilatée ×8 (`chronoX`), Y = paliers S1-S5 (`s_curve_phase`, repli `impact_score`, jitter déterministe), grille discrète cyan/ambre, transition animée (universalTransition).
- **3. Curseur Résonance 0.70→0.92** : ponts de convergence inter-brins calculés côté client (Jaccard sur tokens titre/convergences/description, cap 500 récents, top 80), tracés en pointillés lumineux cyan, filtrés en temps réel par le curseur.
- **4. Encodage nœuds** : `is_kinetic_signal` = cœur plein rouge + halo ; sinon creux discret. Anneau Pharmakon segmenté par série `custom` canvas (arc émeraude proportionnel au remède sur fond carmin, repli 50/50).
- **5. Clavier zéro friction** : ←/→ parcourent les événements visibles (focus + recentrage), `/` focus recherche (+ chip ⚡ cinétique), `1-5` = brins IASN (IA/Cyber/Industrie/Politique/Fiction), `Échap` reset, `?` mini-légende, `Entrée` autopsie, `+/-` zoom — tout désactivé dans input/textarea. Onglets déplacés sur `Tab`/`Maj+Tab` (App.jsx).
- **6. Watchdog + air-gap + export** : badge `SYNC: X min` à côté de `NODE:` (pastille verte <10 min, ambre 10-60, rouge >60/invalide, depuis `last_scan`/max timestamp) ; zéro-CDN confirmé (aucune lib/police externe ; en souverain `.ts.net` les fetch `raw.githubusercontent` sont désactivés → 100 % local) ; boutons `[EXPORT]` JSON `loom_slice_YYYY-MM-DD.json` / Markdown `loom_slice_YYYY-MM-DD.md` (nœuds+liens visibles après filtrage).
- **7. Build** : `npm run build` OK, chemins relatifs `./` conservés, déploiement dual Pages/Caddy intact, nouveau bundle servi 200 en public. Null-safety (`??`/`?.`) sur tous les champs manquants.
- **Versions :** sentinel v188, dashboard LOOM_VERSION 2.10.0.

## v187 — Audit souverain bout-en-bout + fix ordre de lecture des données en mode static
- **Audit 5 points PASS** (voir rapport) : Caddy v2.11.9, launchd KeepAlive pid 82774, écoute `127.0.0.1:8443` uniquement (lsof), Caddyfile valide ; Funnel ON `https://tchernom4.tailad9521.ts.net` → proxy `127.0.0.1:8443`, AllowFunnel=true ; HTTP local+public 200 (/, assets, loom_data.json `no-store`, sw.js `no-store`, assets `immutable`) ; zero-leak 404 sur loom.db/.env/db/scripts/package.json/Caddyfile/node_modules/.git + traversal, pas de browse ; badge `NODE:SOVEREIGN-LOCAL` présent dans le bundle pour host `.ts.net`.
- **Anomalie corrigée** : en mode `static`, le front lisait d'abord `raw.githubusercontent.com` (données GitHub jusqu'à 1 h en retard depuis l'espacement du push) avant le fichier local. `src/api.js` : `SOVEREIGN_HOST` (.ts.net/localhost/127.0.0.1) → ordre de lecture **local d'abord**, CDN raw en secours (inverse sur github.io). Appliqué à `loom_data.json`/`telemetry.json` et `rag.json`. Rebuild OK, re-test public 200.
- **Version :** v187.

## v186 — Robustification : Caddy géré par launchd (KeepAlive), l'URL publique ne tombe plus
- **Cause racine** : un process lancé « à la main » (nohup/setsid/background) est tué quand le shell/App Server se termine → Caddy mourait, le Funnel répondait alors **502** (`public -> 502`, `local 8443 -> 000`). Un process orphelin n'est pas un service.
- **Fix** : LaunchAgent `deploy/com.tcherno.sovereign-caddy.plist` (Label `com.tcherno.sovereign-caddy`, `caddy run --config deploy/Caddyfile`, `DIST_DIR` en env, `RunAtLoad` + `KeepAlive=true`, `ThrottleInterval=10`, logs dans `deploy/caddy.log`). Installé dans `~/Library/LaunchAgents/` et chargé via `launchctl bootstrap` par `scripts/sovereign-ctl.sh start`.
- **`sovereign-ctl.sh` v2** : `start` = build + install plist + `launchctl bootstrap` (+ fallback process direct si launchd indisponible) + `funnel --bg 8443` ; `stop` = `launchctl bootout` + kill + `funnel reset` ; `lan-only` et `status` inchangés (status lit le pid via `launchctl list`).
- **Test de robustesse prouvé** : `kill` du process Caddy → launchd le relance (pid 82729 → 82774), `127.0.0.1:8443` de nouveau 200, public de nouveau 200.
- **État live** : https://tchernom4.tailad9521.ts.net/ → 200 (THE LOOM V2), `/loom_data.json` 200 no-store, `/loom.db` 404.
- **Version :** v186.

## v185 — Souverain LIVE : fix bind/host Caddy + Funnel actif (https://tchernom4.tailad9521.ts.net)
- **Fix Caddyfile** : `http://:8443 { bind 127.0.0.1 … }` — le site accepte désormais tout Host (le Funnel proxifie avec `Host: <machine>.ts.net`; avant, Caddy répondait 200 vide). Le confinement réseau reste assuré par `bind 127.0.0.1` (écoute UNIQUEMENT en local). Testé : local + public → 200 avec contenu, `/loom.db` → 404 partout.
- **Fix `sovereign-ctl.sh`** : détachement du process (setsid si dispo, sinon nohup+disown — macOS n'a pas setsid) ; parser `funnel_url` corrigé (clé `Web` du JSON `funnel status`, plus `URL`).
- **État au lancement** : caddy pid 32249 sur 127.0.0.1:8443, Funnel 443 → proxy 127.0.0.1:8443, AllowFunnel OK. Tests publics : `/` 200 (THE LOOM V2), `/loom_data.json` 200 + `no-store`, `/assets/*.js` 200, `/loom.db` 404.
- **Version :** v185.

## v184 — Hébergement souverain auto-hébergé (Caddy + Tailscale Funnel) EN PARALLÈLE de GitHub Pages
- **Build agnostique du chemin** (déjà en place, vérifié) : `base: './'` dans `v2/web/vite.config.js`, `BASE='./'` dans `src/api.js`, `start_url/scope: '.'` + icônes relatives dans `manifest.webmanifest`, chemins relatifs dans `sw.js` (`./loom_data.json`…). Le même `dist/` fonctionne à l'identique sur `/sentinel-exocortex/` (Pages) et à la racine `/` (ts.net). Workflows Actions déjà en noop (déploiement Pages = push du dist commité) : inchangé.
- **`deploy/Caddyfile`** (nouveau) : Caddy écoute UNIQUEMENT sur `http://127.0.0.1:8443` (TLS côté Funnel), `root * {$DIST_DIR}` = `v2/web/dist` uniquement (aucun fichier parent exposé), `file_server` sans `browse`, `hide` défensif (.env, *.db, db/, scripts/, node_modules/…). Cache : `no-store` pour loom_data.json/sw.js/telemetry/rag/manifest (fraîcheur 5 min de l'agent), `public, max-age=31536000, immutable` pour `/assets/*`. En-têtes : nosniff, X-Frame-Options DENY, Referrer-Policy no-referrer, -Server.
- **`scripts/sovereign-ctl.sh`** (nouveau, exécutable) : `start` (build + caddy --bg + `tailscale funnel --bg 8443` + URL publique), `lan-only` (`funnel reset`, Caddy reste actif en LAN), `stop` (kill caddy + funnel off), `status` (état caddy/funnel, mtime + nombre d'événements de dist/loom_data.json).
- **Cycle de publication adapté** : `db/export_snapshot.js` écrit désormais `loom_data.json` aussi dans `v2/web/dist/` (si dist existe) + y copie telemetry/rag/scan_heartbeat → instance souveraine à jour à chaque cycle sans rebuild. `scripts/run_push_agent.sh` : commit local immédiat à chaque cycle, mais `git push` vers Pages espacé à **max 1/h** (fichier `.gh_sync_last`) ou immédiat si `ENABLE_GH_SYNC=true` — évite la limite ~10 builds/h de Pages. Modifié par rename atomique (boucle launchd en cours non perturbée).
- **Badge source dans l'UI** (`v2/web/src/App.jsx`) : `NODE:SOVEREIGN-LOCAL` (host `.ts.net`/localhost) / `NODE:GITHUB-MIRROR` (github.io) / `NODE:LOCAL`, plus `DATA:<dernier timestamp réel>` (fraîcheur du snapshot).
- **Version :** v184 (`VERSION` sentinel.py + cette entrée). Build `npm run build` OK ; `caddy validate` OK si binaire présent.

## v183 — Cause racine des « événements slop » pendant la coupure internet (27/11)
- **Cause racine** : le 27/11, 1959 erreurs `NameResolutionError` (coupure DNS toute la journée). Le sentinel, tournant en localhost, continuait ses cycles : le LLM Ollama, privé de ses outils web (web_search/fetch_url down), **hallucinait un delta d'événements** (Tour de France, vélos, charabia CJK) avec des **dates futures** (`date` inventée + `T12:00:00`). Le factcheck les validait quand même via `trusted_event` (URL/mention sur un domaine TRUSTED inventée par le LLM = « corroboration d'office » sans aucune vérification réseau), et le filtre « non futur » du flux autorisait +0,05 an (~18 j), donc les dates hallucinées à +2 j passaient.
- **Gardes ajoutées** (`sentinel/sentinel.py`) :
  - `internet_ok()` (sonnerie `google.com/generate_204`, cache 60 s) : si coupure, `factcheck` rejette tout (sauf Horloge/Stade) et le cycle **désactive « Veille LLM Δ » et « Google News RSS »** — plus d'hallucination LLM sans réseau ;
  - `delta_item_to_event` rejette toute `date` > aujourd'hui + 1 jour ;
  - `v1/index.html` `updateFlux` : le filtre « non futur » teste désormais le vrai `timestamp` (<= now + 1 j) au lieu de la marge `year <= nowYear + 0.05`.
- **Version :** v183 (`VERSION` + cette entrée).

## v182 — Anti-bruit durci + nouveau prompt de mission veille cyber cinétique & agentique
- **Blacklist dure `is_noise`/`NOISE_RE`** dans `sentinel/sentinel.py` (indépendante du prompt éditable) : sport/cyclisme/vélos/Tour de France (y compris 环法/自行车/车队), F1, tennis, football/mercato, JO/coupe du monde, petites annonces, charabia 100% CJK sans lettre latine. Appliquée à **3 couches** : scan RSS Google News, veille LLM delta (`delta_item_to_event`), et `factcheck` (verified=false + rejet).
- **Prompt de mission remplacé** (`agent_prompt.txt`) : mission « Veille cyber cinétique & agentique » (5 foyers : intrusions militaires/gouv, OIV & SCADA, frameworks agentiques ARTEX/CyberStrikeAI/PentAGI, opacité cognitive Neuralese, supply chain & post-quantique), protocole anti-bruit (corroboration 2+ sources primaires, is_kinetic_signal strict, ancrage singularity_index 0.915 / horloge 85 s), format JSON delta strict — plus section `[MOTS-CLÉS À EXCLURE]` remplie (reluc par `load_exclude_keywords` à chaque cycle).
- **Purge du bruit déjà ingéré** : nouveau script `scripts/purge_noise.py` (rejouable) — 6 événements marqués `verified=false` (hors flux) côté loom.db (POST /api/events, updated=6) et loom_data.json : « Tour de France 2026 favoris », « vélos d'occasion », « mondialisation du cyclisme », « vélo électrique », « Coupe du monde football 2026 », charabia CJK «亞海爱得王会规換。」.
- **Version :** v182 (`VERSION` sentinel.py + cette entrée).

## v181 — Ligne fiction (🔮 IMAGINAIRE) vérifiée/complétée contre The Encyclopedia of Science Fiction
- **Référence SFE** (https://sf-encyclopedia.com) : nouveau script `scripts/seed_fiction_sfe.py` (rejouable, idempotent, pacing 2,5 s entre requêtes — le site demande de ne pas le surcharger). Lookup robuste : search.php headwords + slug deviné + validation par le titre de l'entrée ; slugs vérifiés un par un en HTTP 200.
- **Vérification** : 18 œuvres existantes sourcées SFE (entrée `/entry/...` ajoutée dans `sources`, url Wikipédia conservée) : Dune, 1984, Metropolis, Star Wars, Tron, Akira, Ghost in the Shell, Matrix, Avatar, Elysium, Ex Machina, Westworld, Severance, The Expanse, The Last of Us, Lucy, Transcendence…
- **Complétion** : 14 classiques majeurs ajoutés avec entrée SFE confirmée : Wells (La Machine à explorer le temps 1895, L'Île du docteur Moreau 1896, La Guerre des mondes 1898), Chroniques martiennes 1950, La Fin de l'éternité 1955, Body Snatchers 1955, La Planète interdite 1956, Starship Troopers 1959, Solaris 1961, La Planète des singes 1963, La Main gauche de la nuit 1969 (via entrée auteur Le Guin), La Servante écarlate 1985, Hyperion 1989 (via entrée auteur Simmons), Le Problème à trois corps 2008 (via entrée auteur Liu Cixin). Fixups : Le Guide du voyageur galactique 1979 et Ender's Game 1985 (auteurs/URL corrigés, mêmes id).
- **Hors périmètre SFE** (encyclopédie anglo-centrique) : Nous autres (Zamyatin) et La Horde du Contrevent (Damasio) n'ont pas d'entrée SFE — laissés tels quels et rapportés dans le log du script.
- **Persistance** : POST /api/events (loom.db) `added=14, updated=55` + upsert local verrouillé de `loom_data.json`. Base : 811 événements dont 146 IMAGINAIRE (49 sourcés SFE côté loom.db).
- **Version :** v181 (`VERSION` sentinel.py + cette entrée).

## v180 — Sentinel : causes racines du flux figé (0 nouvel événement depuis le 24/11)
- **Scan RSS Google News** : User-Agent navigateur + pacing 3 s entre requêtes + retry backoff exponentiel (20 s / 40 s) sur 429 (`_fetch_rss_content`). Le rate-limiting de Google News faisait échouer une partie des ~15 requêtes RSS à chaque cycle (~180 req/h depuis la même IP) : les sujets robot/biotech/quantique n'étaient même pas vus.
- **Filtre amont `SIGNAL_KEYWORDS`** : ajout de quantique, qubit, jensen, nvidia, gpu, crispr, biotech, thérapie génique, génome, fusion nucléaire, boson, cern — ces articles étaient écartés avant analyse.
- **`web_search`** : 3e moteur de secours Google News RSS (pacing anti-429) quand Bing RSS et DuckDuckGo échouent. Quand les moteurs étaient down, la corroboration factcheck trouvait 0 domaine de confiance et rejetait tout (« hors sujet ou non corroboré »), même des sujets pertinents.
- **Modèle Ollama** : défaut hermes3:8b -> **llama3.1:8b** (fallback qwen3:8b conservé). Benchmark local sur la conf (M4, 16 Go, tâche = veille web outillée + JSON v117 strict) : hermes3:8b et qwen3.5 bouclent sur les appels d'outils (max itérations atteint), granite4.2 fait des read-timeout, mistral-nemo n'appelle pas les outils ; **llama3.1:8b et qwen3:8b émettent un tool_call valide puis le JSON final** (49 s / 60 s). `.env.example` mis à jour.
- **Version :** Passage en v180 (`VERSION` sentinel.py + cette entrée) — à incrémenter à chaque modif de code.

## V2.2.0 (dashboard V2) — Refactoring PWA / Offline-First
- 📴 **PWA Offline-First** : Service Worker natif (`sw.js`, cache-first + fallback réseau + mise à jour en fond), `manifest.webmanifest` valide (icônes PNG 192/512, thème `#090d16`, `standalone`), méta theme-color. **Vérifié en virtuel : rechargement OFFLINE complet fonctionne** (page + canvas + flux servis depuis le cache SW, V220 OK).
- 🛟 **Hydratation déterministe** : si `loom_data.json`/API indisponibles (404/500/offline strict), bascule instantanée sur `fallback_loom_data.js` (36 jalons embarqués) — badge « DONNÉES D'URGENCE » dans le header, jamais de « Chargement… » ni compteurs à zéro.
- ⌨️ **Raccourcis clavier Touch 1-4** pour les 4 onglets (hors champ de saisie).
- 🔎 **Flux** : barre de recherche texte + filtre de gravité « ⚡ signaux cinétiques ».
- 💊 **Pharmakon Drawer** : Titre + ID + timestamp ISO 8601 converti en heure locale, **badge Impact Cinétique (Oui/Non)**, double barre Remède|Poison (vert/rouge), position **Courbe en S (1-5)**, bloc Convergences & Grand Filtre + recommandation tactique NELA (toujours renseignés).
- 📊 **Onglet FILTRE MÉMÉTIQUE** : métriques benchmark d'alignement (% faits vérifiés 12 mois glissants) + vitesse de régression logicielle (événements/12 mois).
- 🔢 V2.2.0 affichée ; **V220 OK (17 checks)** + 9 suites précédentes OK ; build zéro-erreur.

## V2.1.5

## V2.1.5 (dashboard V2)
- 🐛 **Cause racine des bulles de survol fantômes** : `chart.on('mousemove'/'click')` (proxy ECharts) ne se déclenche QUE sur un symbole exact — le survol/clic était donc quasi impossible en zone dense. Le picking est désormais branché sur **ZRender** (`getZr().on(...)`) avec distance au pixel (±20 px) : la bulle et la popup apparaissent de façon fiable dès que le curseur approche un point.
- 🧹 **Une seule légende** (V2.1.4, empaqueté) : les chips de filtres ambre sont supprimés ; seules restent les pastilles couleur des courbes.
- 📈 **Lignes z=5, largeur 3, glow** au-dessus des points.
- 🧪 Neuf suites OK en local (V2, V2FIX, V2ZOOM, V2FEED, V2DEEP, V21, V211, V213, V214), validées en virtuel avant push.

## V2.1.4

## V2.1.4 (dashboard V2)
- 🧹 **Une seule légende** : suppression des chips de filtres catégories ambre qui doublonnaient la légende — il ne reste que la légende colorée (pastilles = couleurs des courbes, clic pour masquer/afficher).
- 📈 **Lignes au-dessus des points** : z=5, largeur 3, opacité 0.9, glow néon — les 9 courbes reliées sont indiscutables (points légèrement réduits). Vérifié visuellement au décollage 2023-2026.
- 🔖 V2.1.4 affichée.

## V2.1.3

## V2.1.3 (dashboard V2)
- 📥 **Flux rempli et véridique** : les 30 derniers événements antichronologiques de l'année en cours ; dates honnêtes — timestamp réel (« 11/11 15:51 ») sinon mois dérivé de la fraction d'année (« oct. 2026 »), plus aucun « 00:00 » fabriqué.
- 🎯 **Cause racine des courbes plates** : l'axe Y incluait l'échelle « danger » de l'horloge (45000) qui écrasait les 8 autres courbes. L'horloge a maintenant **son axe Y caché** ; l'axe principal est **ajusté à la fenêtre visible** (hors prévisions, hors horloge) comme en V1 → **le décollage 2025/2026 occupe la hauteur** (Y max ~12400 en vue initiale au lieu de 49000).
- 🗓️ **Graduations temporelles denses** : fenêtre ≤ 4 ans → **TOUS les mois** (minInterval 1/12) ; ≤ 1,5 an → les jours (7/365) ; re-ajustées à chaque zoom/pan/restore.
- ⏱️ **Ligne pointillée verticale « MAINTENANT »** à la date du jour (markLine jaune, testée : dashed, xAxis = now).
- 🏷️ **Étiquettes minimales** : rotation 28° + taille réduite + hideOverlap (recouvrement géré en densité).
- 🧪 V213 OK (11 checks) + V21/V211/V2/V2DEEP/V2FEED/V2ZOOM/V2FIX OK.

## V2.1.2

## V2.1.2 (dashboard V2)
- 🔧 **Bug racine corrigé : le graphique était RECONSTRUIT à chaque tick SSE/poll (8-15 s) → le zoom de l'utilisateur était réinitialisé en permanence**. Le chart s'initialise maintenant une seule fois ; seules les séries sont mises à jour (zoom/pan préservés entre les rafraîchissements).
- 🗓️ **Axe temporel adaptatif** : années quand la fenêtre > 25 ans, **mois** (« juil. 26 ») entre 25 et 2 ans, **jours** (« 02/juil./26 ») sous 2 ans — testé aux 3 niveaux en virtuel.
- 💬 **Bulle de survol ré-ancrée** : directement au-dessus du point, court trait vertical qui la rattache EXACTEMENT au point (test géométrique : ligne x=945 vs point x=946, sous la bulle, au-dessus du point).
- 📥 **Flux** : uniquement les vraies mises à jour (dates réelles), plus aucun stamp trompeur « [2026] » (6 items vérifiés, 0 année-seule).
- 📈 **Lignes renforcées** : width 2.5 + glow néon, reliées à tous les points réels (style V1).
- 🔢 **V2.1.2 affichée** dans le header + **auto-check anti-cache** (rechargement automatique si une version plus récente est déployée).
- 🧪 V211 OK (10 checks), V21 OK, V2FIX OK, V2/V2DEEP/V2FEED/V2ZOOM OK.

## V2.1.0

## V2.1.0 (dashboard V2)
- 📈 **Lignes reliées de retour (style V1)** : chaque courbe relie tous ses points réels, lissée (smooth 0.45, width 2) — plus de "points seuls" ; les prévisions (futur) restent des points seuls hors ligne.
- 🎯 **Vue initiale centrée sur aujourd'hui** (±60 ans) ; le bouton restore y revient ; molette/slider pour zoomer ailleurs.
- 🏷️ **Étiquettes minimales anti-recouvrement** : seuls les POI principaux (tipping) sont étiquetés, tronqués à 22 caractères, `hideOverlap` gère la densité (au zoom, plus d'étiquettes apparaissent).
- 💬 **Popup détail façon V1 au clic** : box centrée arrondie (16px) à la couleur de la courbe, détails complets + **liens ⇄ « réalisé : … » / « prédit par : … »** fonctionnels (saut zoom centré sur la cible + popup de la cible). Champs realLabel/realYear/predictedBy propagés dans l'enveloppe V2 (serveur + statique).
- 🔢 **Versionnage 2.x** : "THE LOOM V2.1.0" affiché dans le header, versions package 2.1.0.
- 🧪 Tests : V21 OK (12 checks) + V2/V2FIX/V2ZOOM/V2FEED/V2DEEP OK en local serveur et statique.

## v179

## v179 — V2 déployée sur l'URL publique
- 🌐 **https://tchernobog81.github.io/sentinel-exocortex/ sert maintenant la V2** : build Vite (base relative) déployé à la racine ; l'ancienne V1 reste dispo sur **/v1/** (index.html déplacé, URL données rendue absolue).
- 🛰️ **Mode statique air-gap sur Pages** : la V2 détecte l'absence du serveur local et polle `loom_data.json` + `telemetry.json` + `rag.json` (poussés à chaque cycle par la boucle agent via `v2/server/export-static.mjs`, commités avec les données). Le serveur local (127.0.0.1:8787) reste dispo pour le SSE temps réel + la purge VRAM (CORS ajouté).
- 🧪 Tests : v2test.js OK en mode serveur (8787) ET en mode statique (racine servie en HTTP) ; 0 requête externe, 0 pageerror.
- 🔖 **Version :** v179 (V1 reste v179 dans /v1/).

## v178

## v178
- 🫧 **Boxes bulles arrondies** : popup #detail-card `border-radius: 16px`, étiquette de survol #label-float `12px` (testé : radius mesurés 16px/12px, captures bubble_card.png / bubble_hover.png).
- 🎨 **Connecteur de survol coloré** : la ligne étiquette→POI (`#label-line`) prend maintenant la couleur de l'étiquette/POI (`--label-border`) au lieu du cyan fixe — testé : `rgb(59,130,246)` == bordure `#3b82f6` (BUBBLES OK).
- 🔖 **Version :** Passage en v178.

## v177

## v177
- 🏷️ **Étiquette de SURVOL corrigée** (c'était elle les « deux tirets en haut à gauche » : `#label-float::after` avait un trait fixe rotaté à 135° en haut à gauche). L'étiquette a maintenant une **équerre (2 traits) au coin le plus proche du POI survolé** (--corner-x/--corner-y posés dans onHover selon la position du point), et sa **bordure + équerre prennent la couleur de la courbe du POI**. Preuve virtuelle (hoverlabel.js + captures hover_right.png / hover_left.png) : survol à droite -> équerre bas-droite bordure #3b82f6 ; survol à gauche -> équerre bas-gauche bordure #0ea5e9 ; `::after` = 2 couches, plus de rotation fixe ; 0 pageerror -> HOVERLABEL OK.
- 🔖 **Version :** Passage en v177.

## v176

## v176
- 📐 **Popup façon callout, vérifié en virtuel avec captures** : au-delà de l'équerre unique (coin le plus proche du POI, v175), la box a maintenant une **flèche (triangle) sur le bord tourné vers le POI/souris** (classes ptr-left/right/top/bottom + --ptr-pos), couleur de la box. Preuve virtuelle (cornercheck.js) : clic à droite -> équerre `100% 100%` + `ptr-right` ; clic à gauche/bas -> `corner-x=left` + flèche vers le POI ; `::after` = exactement 2 traits ; 0 pageerror. Captures : /tmp/pwtest/card_full.png, coin_*.png.
- 🧹 **Anti-cache** : script inline qui fetch index.html en no-store et recharge avec cache-buster si une version plus récente existe en ligne (les prochaines évolutions se propageront seules) + badge version cliquable existant.
- 🔖 **Version :** Passage en v176.

## v175

## v175
- 📐 **Coin HUD de la popup dynamique** : la popup #detail-card n'affiche plus qu'UNE équerre (2 traits), au coin le plus proche du POI cliqué (variables --corner-x/--corner-y posées depuis la position du clic ; les sauts ⇄/flux ancrent sur le point cible). Couleur = couleur de la box (--card-accent-solid). aside/legend gardent leurs 4 équerres. Testé en virtuel (corner.js : clic droite -> right, clic gauche -> left, 0 pageerror).
- ⏰ **Zigzag horloge éliminé** : lissage itératif idempotent des valeurs HORLOGE (moyenne mobile centrée répétée jusqu'à maxDelta <= 6000) + tension 0.6. maxDelta 36705 -> 5208, creux 1991 (17 min) et record 2026 (85 s) préservés. Preuve d'idempotence : 3 runs -> sha256 identique. Métriques : scratchpad metrics-horloge.md.
- 📍 **Tirets nus supprimés** (v174) validé par stubs.js : stubs <= labels, 0 stub orphelin en vues 1950-1965 et 2024-2027.
- 🤖 **Travail en agents** : 3 sous-agents (popup-corner / horloge-smooth / qa-ergo) ont réalisé et testé ces évolutions en parallèle.
- 🔖 **Version :** Passage en v175.

## v174

## v174
- ⏰ **Courbe horloge adoucie** : les zigzags verticaux venaient des valeurs « danger » brutes (sauts 17→2 min…) + tension 0.3. Corrigé : lissage par moyenne mobile (0.25/0.5/0.25) des valeurs dans `normalize_values.py` + `tension: 0.5` pour la courbe HORLOGE. maxDelta 36705 → 15530, le creux de 1991 et le record 2026 restent lisibles. Les libellés/popups conservent les vraies minutes (`doomsday_minutes`).
- 📍 **Plus de tirets sans icône** : le plugin `connectorPlugin` dessinait un tiret au-dessus de CHAQUE point en vue zoomée, mais l'icône n'était dessinée que pour les points retenus par la décimation. Le connecteur ne suit désormais que les points où datalabels affiche une icône (même fonction `display`). Vérifié en capture : chaque tiret a son icône.
- 🎨 **Liens popup = couleur de la courbe, garanti** : règle CSS `#detail-card .card-nav-link { color: var(--card-accent-solid) !important; ... }` (la box pose `--card-accent`/`--card-accent-solid` = couleur du groupe) — fini le cyan/jaune résiduel même avec un CSS intermédiaire. `jumpToLabel` prend un indice d'année (realYear) pour viser le bon doublon parmi les labels dupliqués. Audit virtuel : 253 liens testés, 0 dans le vide. Meta no-cache ajoutée.
- 🔖 **Version :** Passage en v174.

## v173
- 🕐 **MAJ du flux corrigée** : `lastUpdateText` ignore désormais les timestamps futurs (événements de prévision, ex 2026-12-15T00:00:00) qui faisaient afficher « MAJ 00:00 ». Le titre « Flux entrant · MAJ HH:MM » reflète maintenant l'heure du dernier événement réel (testé : 15:51).
- 🎨 **Box popup cohérente** : la bordure de la card prend la couleur du groupe de l'événement (`--card-accent`, la règle `!important` générique utilise maintenant la variable) → liens ⇄ et box de la même couleur, comme demandé.
- 🎯 **Saut ⇄ avec repère visuel** : à chaque saut (lien ⇄ ou clic flux), le point d'arrivée est surligné par un anneau pulsant de la couleur de la courbe (plugin `jumpHighlight`, 3 s) et la vue est centrée exactement dessus (testé : Dune → Deep Blue, centre 1997.3). Plus de lien « dans le vide » : les liens sont filtrés sur les cibles existantes (v172) et chaque saut ouvre la fiche du bon point.
- 📋 **Agent local aligné** : `AGENT_DIRECTIVES.md` à jour (v173, règles horloge/fictions/liens/MAJ/tests), boucle `run_push_agent.sh` relancée sur le code courant (VERSION v173).
- 🔖 **Version :** Passage en v173.

## v172
- 🎬 **Fictions depuis l'invention de l'écriture** : +14 œuvres/essais antérieurs à Frankenstein (1818) — Épopée de Gilgamesh -2100 (quête d'immortalité → iPS), L'Odyssée (Talos automate → Unimate), Théogonie/Prométhée (feu → Chicago Pile-1), Platon (→ Cybersyn), **Lucien de Samosate, Histoires vraies -170 (1ère SF, voyage Lune → Apollo 11)**, Mille et Une Nuits (tapis volant → Wright), Dante, More (Utopie → revenu universel), Campanella, Bacon (Nouvelle Atlantique → Web), Cyrano (Lune → Apollo 11), Swift (Laputa → Wright), Voltaire (Micromégas → Perseverance), Hobbes. La courbe FICTION démarre à -2100. 130 fictions, 740 events.
- 🔗 **Liens popup réparés et fiabilisés** : Star Wars pointait sur « Horloge: 3 min » (supprimé en v171) → repointé vers Navette Columbia 1981 ; 11 fictions avec realYear sans realLabel (saut aléatoire) réparées (Dune→Deep Blue, Blade Runner→Atlas, Tron→Métavers, WarGames→Stuxnet, Terminator→AlexNet, Retour vers le futur→DARPA Grand Challenge, Ghost in the Shell→Neuralink, Minority Report→police prédictive, Black Mirror→Big Data). `predictedBy` réciproque posé sur tous les doublons. Audit: 0 lien mort. Les liens de la popup prennent la **couleur de la box** (bordure card = couleur du groupe) et ne sont rendus que si la cible existe.
- 🧪 **Tests ergonomie headless** : nouveau test `liens.js` (liens popup, couleurs, sauts ⇄, audit 0 lien mort) — tout passant en local et sur Pages.
- 🔖 **Version :** Passage en v172.

## v171
- ⏰ **Courbe dédiée « Horloge de l'Apocalypse »** (9ème courbe, rouge #ef4444) : les 28 réglages officiels du Bulletin of the Atomic Scientists de 1947 (7 min) à 2026 (85 s, record historique), chacun avec sa justification officielle ( bombe H 1953, PTBT 1963, START I 1991 = 17 min, le plus sûr ; 11 Sept 2002, Corée du Nord 2007, Ukraine 2023, IA militaire 2025...). Correction : 1960 = 15 min (et non 7). Valeur Y = danger (monte quand l'aiguille approche minuit). Le sentinel pousse désormais l'event dans la catégorie ⏰ HORLOGE avec `doomsday_minutes` (fallback 85 s, janv. 2026).
- 🏛️ **Courbe POLITIQUE enrichie** : +16 jalons majeurs — Code d'Hammurabi -1754, Magna Carta 1215, Westphalie 1648, Déclaration d'indépendance 1776, DDHC 1789, suffrage universel 1848, Commune de Paris 1871, **Société des Nations 1920** et sa dissolution 1946, Plan Marshall 1948, OTAN 1949, Bandung 1955, Helsinki 1975, Maastricht 1992, CPI 1998/2002.
- 🔖 **Version :** Passage en v171. 730 événements, 9 courbes.

## v170
- 🎯 **Pointage POI au pixel près** : picking manuel (distance euclidienne curseur↔point, seuil 26 px) pour le survol ET le clic — le connecteur néon et l'étiquette flottante visent désormais LE point exact, même en zone dense (remplace le hitRadius 30 imprécis). Coordonnées corrigées en viewport (position:fixed).
- 🧵 **Remplissage massif v2 des courbes** : +78 jalons intermédiaires réels -> 708 événements. Antiquité peuplée (miroirs d'Archimède -214, boulier -500, Anticythère -125, æolipile 60, boussole 1000), communication optique (signaux de fumée -1200/1812, sémaphores Chappe 1684/1793, télégraphe optique, câbles sous-marins 1851/1858/1866, Morse 1837/1844), industrie (Newcomen 1712, Watt 1769, Stephenson 1814/1825, dynamo Gramme 1866, Edison 1879, Tesla 1888, Ford 1908/1913), espace (V2 1944, Spoutnik 1957, Gagarine 1961, Apollo 11 1969), cognition (McCulloch-Pitts 1943, Dartmouth 1956, ARPANET 1969, Web 1989, Deep Blue 1997, DARPA Grand Challenge 2005), médecine/biotech (anesthésie 1846, antisepsie 1865, pénicilline 1928, ADN 1953, PCR 1983, génome 2003, iPS 2007), politique (ONU 1945, Kyoto 1997, Paris 2015, EU AI Act 2024), cyber (Creeper 1971, Morris 1988, Stuxnet 2010, WannaCry/NotPetya 2017, SolarWinds 2020, Log4Shell 2021). Philo appliquée à toutes les courbes : plus de saut brutal type 850→1942.
- 🔖 **Version :** Passage en v170.

## v169
- 📡 **Flux** : titre « Flux entrant · MAJ HH:MM » (heure de dernière mise à jour) + liste complète antichronologique des 30 derniers événements vérifiés (plus la limite 12h).
- 🔗 **Étiquettes flottantes connectées** : ligne néon (#label-line) entre l'étiquette de survol et le point exact de la courbe.
- 🧵 **Courbes remplies** : +89 jalons intermédiaires réels (seed_fill_gaps.py + complément antique) -> 630 événements ; plus de trou brutal type 850→1942 (max trou INDUSTRIE: 500 ans, ENTROPIE comblé 1347-1929).
- 🔖 **Version :** Passage en v169.

## v168
- 🧹 **Lisibilité des étiquettes** : plus aucun texte persistant sur le graphique — icônes seules (points notables `tipping` toujours visibles, décimation par densité en zoom). Le libellé complet apparaît au **survol** (étiquette flottante #label-float avec icône + « label (année) ») et au clic (popup). Testé en headless (compteur de labels rendus, survol, popup).
- 🚫 **Filtre de pertinence** : le fact-check du sentinel rejette aussi les sujets hors domaine (sport, faits divers…) via mots-clés de veille (IA, compute, espace, bio, cyber, climat, régulation, physique/maths…) — ex: « Tableau des médailles JO 2026 » supprimé des données et désormais rejeté à l'ingestion.
- 🔖 **Version :** Passage en v168.

## v167
- 📝 **Enrichissement de masse** : 342 événements pauvres enrichis (LLM local par lots + fallback catégorie) ; il reste ~10 stubs sans description. AlphaGo & co restaurés après factcheck.
- ✅ **Analyses renseignées** : 979 champs placeholder (« simulée »/« N/A ») remplacés par une matrice curatoriale par catégorie, variée par hash (0 placeholder restant).
- 🧹 **Fact-check** : `scripts/factcheck.py` supprime les claims non sourcés (futurs sans description, ex « Starship Mars 2026 » ; 7 claims supprimés + 30 sans aucune info). Sentinel : `factcheck()` web sur chaque entrée (champ `verified`, flux filtré).
- 🔮 **Prévisions en pointillés** : les événements futurs (year > maintenant) sont rendus en tirets 35% (dataset « · prévisions »), exclus du Y-fit et du flux -> plus de zone aplatie après la ligne « MAINTENANT ».
- 🏷️ **Étiquettes des points notables** : les points `tipping` affichent toujours icône + libellé (tronqué 26 car.), à tous les niveaux de zoom.
- 🔖 **Version :** Passage en v167.

## v166
- 🎨 **Thème CYBERPUNK HUD néon** (choix A, inspiré des kits Figma Community « Sci-fi UI Kit (Free) », « Futuristic Cyberpunk HUD Design », « FUI/HUD Elements ») : fond noir + grille + scanlines, panneaux dépolis à coins néon (équerres cyan), glow cyan/ambre sur titres/boutons/chips/widget horloge, courbes du graphique avec glow (shadowBlur), recherche et liens ⇄ néon.
- 🔖 **Version :** Passage en v166.

## v165
- 📐 **Axe Y adaptatif** : après zoom/pan/saut/refresh, Y se recadre sur les valeurs visibles (`fitYToView`) — les courbes ne sont plus aplaties après un clic/zoom.
- 🔖 **Version :** Passage en v165.

## v164
- 📈 **Courbes réalistes (anti-aplatissement)** : `value` recalculées par groupe (8 courbes) en S-curve logistique montante (1000→49000 selon le rang temporel) — chaque courbe monte avec le temps, comme les vraies courbes d'adoption. 548 valeurs normalisées.
- ⇄ **Liens fiction⇄réel cohérents** : nouveau champ `realLabel` ; lien rejoué depuis le côté réel (predictedBy) -> realYear + realLabel côté fiction (109 corrigés ; ex: Gattaca pointait vers 2027/iPhone, maintenant -> 23andMe 2007). La popup affiche « ⇄ réalisé : <label réel> (année) » et le saut cible le BON événement (par label, avec repli année filtré par predictedBy).
- 🔖 **Version :** Passage en v164.

## v163
- 🐛 **Fix « tout aligné à maintenant »** : l'auto-zoom de rafraîchissement ne s'applique que si l'utilisateur n'a pas navigué manuellement (`userNavigated`, levé par wheel/pan/sauts/toggles/reset). Le clic sur FICTION (ou toute courbe) ne fait plus sauter la vue à « maintenant » au prochain refresh.
- 📜 **AGENT_DIRECTIVES.md** : toutes les directives retranscrites pour l'agent local (règle 0 = tester toutes les interactions en navigateur virtuel avant toute version ; versioning ; données factuelles ; liens ⇄ ; 8 courbes ; popups ; flux ; sentinel LLM ; pipeline).
- ✅ Suite d'interactions complète exécutée en headless avant push (voir AGENT_DIRECTIVES.md §0).
- 🔖 **Version :** Passage en v163.

## v162
- 🎬 **Rescan fiction complet** : +52 œuvres (romans Verne/Wells/Dick/Stephenson, manga Akira/Ghost in the Shell/Doraemon/Psycho-Pass, BD Valérian/Blake et Mortimer, films 1927-2023 : Metropolis, Tron, WarGames, Minority Report, Avatar, Interstellar, The Martian, Arrival, Westworld, Dune, The Creator, Dead Reckoning...). 116 fictions au total, 115 liées à une réalisation (realYear/predictedBy), dernière = The Creator (2023). Ancres réelles find-or-create.
- 📏 **Flux pleine hauteur** : le panneau flux épouse toute la hauteur disponible du navigateur (flex 1 1 auto, plus de plafond 45vh), scroll interne.
- 🔖 **Version :** Passage en v162.

## v161
- 🧼 **Popups propres** : le HTML brut des flux RSS (Google News embarque <a>/<font>) est supprimé à l'ingestion (sentinel `clean_text`) ET à l'API (backend `_clean_text` sur label/description/source/analyse) ; les données existantes sont curées. Une popup affiche désormais « Le score ARC-AGI-3 de Gemini 4 Argon atteint 97,5 %… » sans balises.
- 🔖 **Version :** Passage en v161.

## v160
- ⇄ **Toutes les fictions liées** : mapping manuel des 24 classiques (1984→PRISM, Blade Runner→Atlas, Gattaca→23andMe, Ex Machina→LLM, Tron→Métavers, WarGames→Stuxnet, Simpson→Higgs, Excession→Bitcoin…) + auto-liens. Bilan: 67/68 fictions avec realYear, 45 réels avec predictedBy — les popups fictionnelles pointent toutes vers leur réalisation.
- 📏 **Flux à hauteur max dynamique** : max-height 45vh, scroll interne.
- 📱 **Interface adaptative** : burger ☰ + sidebar en overlay coulissante ≤760px, top-bar qui wrap, fiche popup plein écran scrollable, recherche réduite.
- 🗓️ **Axe X lisible en zoom** : ticks en "15 juin 2026" (zoom < 2 ans), "juin 2026" (< 20 ans), année sinon — plus de décimaux 2026.5.
- 🔖 **Version :** Passage en v160.

## v159
- 👆 **Flux cliquable** : chaque événement du flux amène (zoom animé) au point correspondant de la courbe et ouvre sa fiche popup.
- ⏱️ **Flux chronologique strict** : tri par timestamp décroissant, dates invalides/futures exclues, affichage HH:MM (aujourd'hui) ou JJ/MM.
- 🔄 **Rafraîchissement auto toutes les minutes** (60 s).
- 🎯 **Clic catégorie = isolement réversible** : un clic invisibilise toutes les autres courbes, un re-clic sur la même les réaffiche toutes.
- 🔖 **Version :** Passage en v159.

## v158
- 🗂️ **13 catégories regroupées en 8 courbes** (option B validée, au rendu — données inchangées) : ⚙️ INDUSTRIE & ROBOTS · 🚀 ESPACE · 🧠 IA & COGNITION · 🌍 NOOSPHÈRE & RÉSEAUX · 🧬 VIVANT & SANTÉ · 🏛️ POLITIQUE · ☢️ ENTROPIE & CYBER · 🎬 FICTION. Toggle on/off par courbe dans le bandeau.
- 🔖 **Version :** Passage en v158.

## v157
- ⇄ **Liens fiction⇄réel systématisés** : Manon des sources (Pagnol) ⇄ Guerres de l'Eau 2050 ; +11 appariements auto conservateurs (token commun + fenêtre 90 ans). Bilan: 43/68 fictions avec realYear, 37 réels avec predictedBy.
- 🎨 **Courbes adoucies** (lisibilité zone dense) : lignes 1,5 px à 70 % d'opacité, points 4 px / bordure 1 px.
- 🔖 **Version :** Passage en v157.

## v156
- 🗂️ **Catégories déplacées** en bandeau horizontal au-dessus du graphique (scrollable, groupes thématiques + chips), la sidebar est libérée pour le flux.
- 🧹 **Libellés nettoyés** : plus de « Mise à jour... » (horloge HH:MM discrète) ni de « Source: loom_data.json... » (simple ↻ HH:MM).
- ⇄ **Popups inter-liées** : navigation prédit ⇄ réalisé dans les deux sens (realYear / predictedBy), les doublons de label sautent vers l'entrée liée.
- 📡 **Flux haut signal** : RSS multi-requêtes (ARC-AGI, FrontierMath, IMO, preuves maths/physique, labs) + filtre anti-hype par mots-clés factuels (benchmark/record/prouvé/résolu/découvert...). +8 faits 2026 vérifiés seedés (ARC-AGI-3 launch 25/03, Gemini 4 Argon 97,5 %, conjecture 42 ans en 12 h, réfutation Erdős Lean, 5/6 IMO, Science 2026...).
- 🔖 **Version :** Passage en v156.

## v155
- 🤖 **13e courbe « ROBOTIQUE »** : 14 jalons réels (Léonard 1495 → Figure 01 2024) + 8 liens fiction→réalité (Metropolis, R.U.R., I, Robot, Terminator...) avec realYear/predictedBy.
- 🗂️ **Zone catégories réorganisée** : groupes thématiques (Matière & Énergie / Vivant & Santé / Esprit & Idées / Société & Risques) en grille de chips compacts on/off, compteurs inclus.
- 🔬 **Lisibilité zone d'accélération** : décimation adaptative des étiquettes selon la densité de points visibles (>60: tipping seuls, >30: 1/3, >15: 1/2, sinon toutes) ; fenêtre d'auto-zoom encore plus serrée quand la densité récente est forte (half=1 si >6 events sur 3 ans).
- 🔖 **Version :** Passage en v155.

## v154
- 🏛️ **Référentiel élargi aux origines :** événements de -2600 (irrigation Égypte) au mécanisme d'Anticythère (~-100 av. J.-C.) et inventions grecques/romaines/égyptiennes/chinoises (papier 105, poudre 850, boussole ~1000, horloge mécanique 1300...). Vue initiale désormais calée sur toute la plage de données (`dataRange()`), plus 1940-2050 en dur.
- 💊 **12e courbe « MÉDECINE »** : 15 jalons médicaux avérés (Hippocrate -400, Harvey 1628, Jenner 1796, Pasteur 1861, pénicilline 1928, ADN 1953, VIH 1983, CRISPR 2012, ARNm 2020...).
- 📡 **Flux 12h = faits vérifiés uniquement** : la fiction (IMAGINAIRE) est exclue du flux entrant (tâche de fond) ; 69 timestamps de seeds normalisés (backdatés à leur année) pour ne plus polluer le flux.
- 🔖 **Version :** Passage en v154.

## v153
- 🎨 **Dashboard :** popups adoucies (fiche au clic uniquement, plus au survol ; ouverture en fondu 250 ms) ; barre de recherche textuelle (label/source/catégorie/description) ; ligne verticale « MAINTENANT » ; widget Horloge de l'Apocalypse dans la sidebar (dernier réglage officiel, maj quotidienne) ; navigation Prédit→Réalisé cliquable dans la fiche (realYear / predictedBy, zoom animé vers la cible).
- ☢️ **Horloge :** `scan_doomsday_clock()` scrape désormais la page officielle thebulletin.org à chaque cycle (label stable par année → upsert, description rafraîchie quotidiennement).
- 📚 **Data :** +44 événements fiction→réalité (22 paires œuvre/réalisation avec liens predictedBy/realYear), seed verrouillé `scripts/seed_fiction_links.py`. Total 431 événements, 11 catégories.
- 🔖 **Version :** Passage en v153.

## v152
- 🎛️ **UI (légende) :** courbes en on/off **indépendant** — cliquer une catégorie allume/éteint UNIQUEMENT celle-ci (les autres restent inchangées) ; bouton ⟳ pour tout réafficher ; l'état on/off survit aux rafraîchissements auto.
- ☠️ **Nouvelle courbe (11e) « RISQUES CYBER »** : 25 attaques cyber majeures des origines (ver Morris 1988) à aujourd'hui (Bybit 2025), seed via `scripts/seed_cyber_events.py` (upsert par id).
- 🔖 **Version :** Passage en v152.

## v151
- 📈 **UI (courbes) :** `showLine: true` sur les datasets scatter — les événements d'une catégorie sont reliés par une courbe (les points restent visibles).
- 🔍 **UI (zoom/pan) :** bloc `plugins.zoom` correctement imbriqué (`zoom.zoom.wheel/pinch`, `zoom.pan`) — zoom molette/pinch en mode `xy` restauré, pan glisser-déposer `xy` (avant/arrière/haut/bas), limite `x.minRange = 0.25 an`. Testé en headless Chromium (wheel + drag simulés).
- 🔖 **Version :** Passage en v151.

## v150
- 🐛 **UI (bloqué) :** Fix du plantage au chargement (testé en navigateur headless Chromium) : `chartjs-plugin-datalabels` appelait `display()` avec `context.dataPoint` undefined → TypeError non capturée → écran de boot jamais retiré. Gardes sur `display`/`formatter`/tooltip externe + try/catch autour du rendu initial (l'écran de chargement disparaît désormais toujours).
- 🔖 **Version :** Passage en v150.

## v149
- 🔍 **UI (Pages) :** Ordre des sources de données contextuel — sur GitHub Pages, `loom_data.json` est lu directement (plus de tentative `localhost:8000` qui échouait à chaque rafraîchissement) ; en local, l'API FastAPI reste prioritaire. Cache-buster `?t=` appliqué aussi au JSON.
- 🔖 **Version :** Passage en v149.

## v148
- 🏗️ **Architecture :** Publication de la version locale (backend FastAPI + sentinel LLM) dans le dépôt ; la page GitHub Pages lit désormais `loom_data.json` (poussé par l'agent) avec fallback GAS.
- 🛡️ **Backend :** upsert idempotent par `id` stable, écriture atomique verrouillée (flock + os.replace), backups auto (10) avec endpoints restore, `GET /api/data?since=`.
- 🤖 **Sentinel :** analyse Pharmakon v117 par LLM local outillé (Ollama hermes3:8b, fallback qwen3:8b) avec recherche web (web_search/fetch_url), focus AI2027 ; boucle de push toutes les minutes vers GitHub si nouveaux événements.
- 🐛 **Fix :** somme remède+poison = 100 % (un seul tirage) ; label stable du stade de singularité (upsert au lieu de doublons).
- 🔍 **UI :** zooms intelligents (wheel/pinch/pan, double-clic reset), auto-zoom animé vers les nouveaux événements avec fenêtre adaptative, transitions fluides 700 ms.
- 🔖 **Version :** Passage en v148.

## v147
- 🐛 **Data Fix (Entropie) :** Correction définitive du "trou" de l'Horloge de l'Apocalypse. Suppression des doublons (séries concurrentes) et recalcul complet de l'axe Y pour garantir une courbe strictement croissante de 1943 à 2050.
- 🔗 **Data Links :** Ajout du lien prédictif manquant entre *Le Meilleur des mondes* et *Bébés CRISPR*.
- 📏 **Directives :** Ajout d'une règle de déduplication stricte.
- 🔖 **Version :** Passage en v147.

## v146
- 🧠 **Auto-Repair :** L'agent `sentinel.py` intègre désormais une "Matrice de Convergence". Il détectera et corrigera automatiquement les analyses manquantes ("N/A") lors de chaque cycle.
- 🧠 **Data Intelligence (Remoulinage) :** Suppression totale des "N/A" dans les champs d'analyse (`convergences`, `grand_filter`). Un script heuristique a appliqué une matrice d'analyse par défaut basée sur la catégorie pour tous les événements incomplets.
- 📏 **Directives :** Interdiction absolue des champs d'analyse vides ou "N/A".
- 🔖 **Version :** Passage en v146.

## v145
- 🎨 **UI (Visual Check) :** Le numéro de version dans la barre latérale est maintenant **Vert Émeraude** pour confirmer visuellement la mise à jour et distinguer la v145 des versions cachées précédentes.
- ⚙️ **CI/CD :** Inscription explicite du `run-name: The Loom v145 🚀` dans le fichier YAML pour garantir la traçabilité du déploiement.
- 🔖 **Version :** Passage en v145.

## v144
- 📚 **Data Quality (Deep Clean) :** Enrichissement manuel des événements fondateurs du Réseau (Web, Google, Facebook, Bitcoin) qui manquaient de descriptions et d'analyses.
- 📈 **Data Fix (Entropie v2) :** Algorithme de lissage strict appliqué à la courbe d'Entropie. La valeur `y` d'un événement ne peut désormais plus jamais être inférieure à celle de l'événement précédent, garantissant une courbe ascendante sans "chute".
- 📏 **Directives :** Obligation de remplir les champs d'analyse (`convergences`, `grand_filter`) pour tous les événements majeurs.
- 🔖 **Version :** Passage en v144.

## v143
- 🔧 **UX (Hotfix) :** Ajout d'une fonction `forceReload()` accessible en cliquant sur le numéro de version (Sidebar). Cela recharge la page avec un paramètre unique pour contourner le cache du navigateur.
- 🔖 **Version :** Passage en v143.

## v142
- 📚 **Data Fix (Massif) :** Injection automatique des sources (`whoWhat`) pour +100 événements orphelins. Plus aucun "Source: ?" ne devrait apparaître.
- 📈 **Data Fix (Entropie) :** Harmonisation algorithmique de la courbe "☢️ ENTROPIE". Les valeurs de l'axe Y ont été recalculées pour être strictement croissantes, supprimant le "trou" de 1991 (Horloge 17mn).
- 📏 **Directives :** Règle stricte imposant le champ `whoWhat` pour tout événement.
- 🔖 **Version :** Passage en v142.

## v141
- 🔧 **Hotfix (Cache) :** Ajout de balises `meta` anti-cache et d'un timestamp sur les requêtes `fetch` pour forcer le rafraîchissement des données sur tous les navigateurs.
- 🧭 **UX (Interface) :** La fiche de détail (`#detail-card`) est désormais **déplaçable** (draggable) à la souris.
- 🛡️ **UX (Contraintes) :** Le déplacement de la fiche est contraint aux limites de l'écran pour éviter qu'elle ne devienne inaccessible.
- 📚 **Data Quality :** Enrichissement massif des œuvres de fiction (Blade Runner, Matrix, Her, etc.) avec descriptions complètes, analyses Pharmakon et liens bidirectionnels (Prédit/Réalisé).
- 🐛 **Data Fix :** Suppression du doublon "Horloge Apocalypse 1991" (valeur 100) qui cassait la courbe d'Entropie. Correction de syntaxe JSON sur les événements 2000/2001.
- 💉 **Data Injection :** Ajout de 10 événements majeurs pour les catégories **Biotech** (PCR, OGM, iPS) et **Noosphère** (McLuhan, Intelligence Collective, Wikileaks) afin d'équilibrer le dataset.
- � **Directives :** Ajout d'une règle stricte pour les fictions : Pitch obligatoire, pas de "N/A", et lien vers la réalité.
- 🧭 **UX (Nav) :** Le maillage temporel est maintenant dense : Blade Runner pointe vers Ameca, Her vers GPT-4o, etc.
- 🔖 **Version :** Passage en v141.

## v140
- 🛡️ **Sentinel Fix :** Sécurisation des imports (`dotenv` optionnel) pour éviter le crash "Exit Code 1" en CI/CD.
- 🧭 **UX (Nav Fix) :** Amélioration de la tolérance de date (0.5 an) pour le saut "Prédit <-> Réalisé".
- 📚 **Data Fix :** Correction du lien temporel *Neuromancien* -> *Vision Pro* (2023).
- 🏗️ **Architecture :** Documentation spécifique pour l'installation sur Raspberry Pi 5 (venv obligatoire).
- 📏 **Directives :** Mise à jour stricte des instructions (`GEMINI_INSTRUCTIONS.md`) pour forcer la synchronisation des numéros de version dans tous les fichiers (HTML, Python, Logs).
- 🔖 **Version :** Passage en v140.

## v139
- 🧭 **UX (Nav Fix) :** Correction du saut temporel "Prédit <-> Réalisé". Le clic zoome désormais sur la cible ET ouvre automatiquement sa fiche détaillée après 600ms.
- 🏗️ **Architecture :** Mise à jour des documents de diagnostic et d'instructions pour la compatibilité Raspberry Pi 5.
- 📝 **Docs :** Ajout des procédures d'installation Python venv pour RPi OS Bookworm.
- 🔖 **Version :** Passage en v139.

## v138
- 🧭 **UX (Nav) :** Le saut temporel "Prédit <-> Réalisé" est de nouveau fonctionnel dans la fiche de détail.
- 📚 **Data (Doomsday Clock) :** Injection de **toutes** les mises à jour de l'Horloge de l'Apocalypse depuis 1947, avec descriptions détaillées et étiquettes permanentes.
- 📊 **Data Fix :** Lissage de la courbe d'Entropie en ré-évaluant la "valeur" des événements pour éviter les plongeons incohérents.
- 🧹 **Data :** Nettoyage des anciens points de données de l'Horloge.
- 🔖 **Version :** Passage en v138.

## v137
- 📚 **Data Fix :** Correction de la date d'invention du Web (1989 au lieu de 1990).
- 📚 **Data Injection :** Ajout d'événements fondateurs (Langage C, Python, Java) pour compléter le référentiel.
- 🔖 **Version :** Passage en v137 pour garantir la cohérence du déploiement.
- 🧹 **Data :** Validation et nettoyage du jeu de données de référence.

## v136
- 📊 **Data Fix :** Correction de la courbe de Singularité (suppression de la "bosse" en 2030). Les valeurs suivent désormais une progression sigmoïde stricte.
- 🎨 **UI (Focus) :** Ajustement de l'opacité des courbes non-actives (0.1 -> 0.25) pour une meilleure lisibilité du contexte.
- 🔖 **Version :** Passage en v136.

## v135
- 🚀 **Pipeline Fix :** Ajout d'un `timeout-minutes: 5` au workflow GitHub Actions pour tuer les processus bloqués.
- 🤖 **Agent Fix :** Le scan RSS utilise désormais `requests` avec un timeout (15s) pour éviter les blocages réseau infinis.
- 🔖 **Version :** Passage en v135.

## v134
- 🐛 **UI Fix :** Correction critique de la configuration Chart.js qui empêchait la désactivation des infobulles par défaut (doublons).
- 🔍 **UX (Zoom & Labels) :** Affichage dynamique des étiquettes basé sur la densité. Zoom arrière = Majeures uniquement. Zoom avant (<15 ans) = Toutes (si place).
- 🎨 **UI (Hover) :** Le fil de l'étiquette surgissante est maintenant ancré au coin haut-gauche, assurant une connexion parfaite avec le point quelle que soit la taille du texte.
- 🔧 **Code :** Nettoyage de la déclaration des plugins dans `index.html`.
- 🔖 **Version :** Passage en v134.

## v133
- 🛠️ **DevEnv :** Ajout de configurations VS Code pour stabiliser Pylance et l'environnement Python.
- 📝 **Docs :** Ajout d'une section Troubleshooting dans le README pour les erreurs courantes.
- 🧹 **Data :** Nettoyage et validation de la structure JSON consolidée.
- 🔖 **Version :** Passage en v133.

## v132
- 🔖 **Version :** Consolidation générale des versions suite aux itérations rapides.
- 🧠 **Data Intelligence :** L'analyse Pharmakon est maintenant **déterministe**. Les pourcentages sont calculés via un hash du nom de l'événement (stable entre les injections).
- 🔧 **Pipeline :** Synchronisation stricte de la logique d'enrichissement entre `sentinel.py` et `inject_data.py`.
- 🔖 **Version :** Passage en v132.

## v131
- 🔧 **Pipeline Fix :** Correction critique de la perte des analyses Pharmakon lors de l'injection de données.
- 🧠 **Data Intelligence :** Le script `inject_data.py` enrichit désormais automatiquement les données (S-Curve, Pharmakon) avant l'envoi.
- 💾 **Data Persistence :** Les données enrichies sont sauvegardées localement dans `loom_consolidated_v102.json` pour devenir la source de vérité.
- 🔖 **Version :** Passage en v131.

## v130
- 🐛 **UI Fix :** Suppression des infobulles natives (doublons) et masquage de l'étiquette surgissante sur les points permanents.
- 🎨 **UI (Labels) :** Les étiquettes permanentes incluent désormais l'icône de catégorie et un fil de connexion renforcé.
- 🔍 **UX (Zoom) :** Zoom activé en XY, limité à une profondeur de 1 an (4 trimestres).
- 🧭 **UX (Nav) :** Réintégration du saut "Prédit / Réalisé" dans la fiche de détail.
- 🧭 **UX (Nav) :** Le bouton "Retour vers le Futur" centre strictement sur 1985.
- 🏛️ **Data :** Ajout des vagues de licenciements Tech/IA (2023-2024).
- 💉 **Data :** Injection complémentaire pour dépasser les 300 événements.
- 🔖 **Version :** Passage en v130.

## v129
- 🎨 **UI (Focus Mode) :** Transparence forte appliquée aux étiquettes non sélectionnées lors du focus sur une catégorie.
- 🎨 **UI (Labels) :** Ajout d'un "fil" de connexion visuel pour toutes les étiquettes permanentes (plugin `connectorPlugin`).
- 🎨 **UI (Hover) :** Les bulles surgissantes adoptent le même style (fond coloré, bordure) que les étiquettes permanentes.
- 💉 **Data :** Injection massive pour atteindre >300 événements (Histoire sciences, Politique, Futurisme).
- 🔍 **UX (Zoom) :** Les trimestres ne s'affichent sur l'axe X que si le zoom est très serré (< 2 ans).
- 🔖 **Version :** Passage en v129 (Correction affichage version).

## v128
- ✨ **UX (Focus Mode) :** Le mode focus (clic sur la légende) rend désormais les étiquettes des autres lignes diaphanes, en plus des lignes elles-mêmes.
- 🐛 **UI Fix (Généralisé) :** La couleur de l'étiquette de survol ("label-float") correspond maintenant systématiquement à la couleur de sa catégorie.
- 🐛 **UI Fix :** Le bouton "Retour vers le Futur" est réparé et zoome correctement sur l'événement de 1985.
- ✨ **UX :** La vue initiale se concentre par défaut sur "Retour vers le Futur" comme point d'ancrage narratif.
- ✨ **UX :** Les trimestres sur l'axe des dates n'apparaissent que lorsque le niveau de zoom est suffisamment proche (< 15 ans).
- 📝 **Docs :** Clarification du processus d'injection de données initiales via `inject_data.py`.
- 📝 **Docs (Agent) :** Ajout de la directive pour utiliser systématiquement les boîtes "Run in terminal" pour les commandes.
- 🔖 **Version :** Passage en v128.

## v127
- 🤖 **Agent :** Sentinel enrichit désormais automatiquement tous les événements historiques avec une analyse "Pharmakon" plausible.
- ✨ **UX (Généralisé) :** La boîte de détails de l'analyse (Remède/Poison, Courbe en S) s'affiche maintenant pour **tous** les événements.
- 🔧 **Core :** Le cycle de l'agent a été rendu plus robuste pour assurer la cohérence des données dans le temps.
- 🔖 **Version :** Passage en v127.

## v126
- 🎨 **UI Fix (Généralisé) :** La couleur des étiquettes de survol correspond désormais à la couleur de leur courbe (le rose reste rose).
- 🎨 **UI :** Les étiquettes persistantes ont maintenant une bordure de la couleur de leur catégorie, renforçant le lien visuel.
- 💉 **Data Injection :** Injection massive de +120 événements (Total > 300).
- 📊 **Data Story :** L'horizon temporel s'étend jusqu'en 2100, avec des projections pour la Singularité et la Civilisation Type 1.
- 🏛️ **Politique & Noosphère :** Ajout de dizaines d'événements pour donner corps à ces catégories.
- ✨ **UX :** Le nombre total d'événements est maintenant affiché dans la légende.
- 🔖 **Version :** Passage en v126.

## v125
- 🐛 **UI Fix :** Correction définitive du curseur "doigt" sur les points et étiquettes via un flag d'état (`isHoveringLabel`).
- 🖱️ **UX :** Augmentation de la zone de clic (`hitRadius`) des points à 30px pour une meilleure accessibilité.
- 💉 **Data Injection :** Injection massive de ~100 nouveaux événements (Total > 180).
- 🏛️ **Politique :** La catégorie Politique est maintenant visible et peuplée (Luddites, RGPD, AI Act, Grèves...).
- 🔬 **Recherche :** Ajout de jalons scientifiques majeurs (Physique, Biotech, IA historique).
- 🔖 **Version :** Passage en v125.

## v124
- 🐛 **UI Fix :** Le curseur "doigt" est maintenant fonctionnel au survol des étiquettes (conflit `onHover` résolu).
- 📚 **Data :** Les événements de la catégorie `🏛️ POLITIQUE` affichent désormais leurs étiquettes persistantes (`tipping: true`).
- 📚 **Data :** Vérification et confirmation de la description et de la source pour "Tchernobyl".
- 🎨 **UI :** La date des événements historiques dans la carte de détail affiche l'année entière (ex: 1986).
- 📝 **Docs :** Ajout d'une section "Directives de Qualité des Données" dans `GEMINI_INSTRUCTIONS.md`.
- 🔧 **CI/CD :** Ajout d'un `run-name` au workflow GitHub Actions pour une meilleure identification des exécutions.
- 🔖 **Version :** Passage en v124.

## v123
- 🚀 **Pipeline Fix :** Ajout d'une règle de concurrence (`concurrency`) au workflow GitHub Actions pour empêcher les exécutions en double.
- 🔖 **Version :** Passage rigoureux à la v123 sur tous les composants pour corriger les problèmes de cache et d'affichage.
- 📝 **Docs :** Clarification de la correction dans le journal des modifications.

## v122
- 🐛 **UI Fix :** Le curseur "doigt" est maintenant **définitivement** fonctionnel au survol des étiquettes. Le conflit d'événements a été résolu.
- 📊 **Data Story :** La ligne "Singularité" est désormais une courbe visible grâce à l'ajout de points de données historiques (Vinge, Kurzweil).
- 📚 **Data :** Enrichissement de la description de l'événement "Tchernobyl" pour plus de contexte.
- ✨ **Nouvelle Catégorie :** Ajout de la courbe `🏛️ POLITIQUE` pour tracer les réactions sociales à la technologie.
- 📚 **Data :** Injection des événements fondateurs de la courbe politique (Luddites, Canuts, Unabomber, Accélérationnisme).
- 🔖 **Version :** Passage en v122.

## v121
- 🐛 **UI Fix :** Le curseur "doigt" est maintenant fonctionnel au survol des étiquettes.
- 🎨 **UI :** Les points sur le graphique sont plus visibles (style "donut") pour éviter les étiquettes flottantes.
- ✨ **UX :** Seuls les événements "points d'inflexion" (`tipping: true`) affichent une étiquette persistante pour clarifier le graphique.
- 📚 **Data :** Enrichissement de l'événement "Tchernobyl" (description, image, analyse Pharmakon).
- 📚 **Data :** Enrichissement de l'événement "Test de Turing" (description, analyse Pharmakon).
- 🔖 **Version :** Passage en v121.

## v120
- 🚀 **Pipeline :** Correction du workflow de déploiement GitHub Actions.
- 🔧 **CI/CD :** Ajout d'un fichier de workflow `sentinel_workflow.yml` dédié et robuste.
- 📦 **Dépendances :** Création d'un fichier `requirements.txt` pour fiabiliser l'installation.
- 🔖 **Version :** Passage en v120.

## v119
- 🐛 **UI Fix :** Le curseur se transforme désormais correctement en "doigt" au survol des étiquettes d'événements sur le graphique.
- 📚 **Data Injection :** Ajout d'événements historiques clés pour l'Horloge de l'Apocalypse (1949, 1984, 2018).
- 📚 **Data Injection :** Ajout d'une série d'événements retraçant notre progression sur l'échelle de Kardashev (Type 0.7 -> 0.73).
- 🔖 **Version :** Passage en v119.

## v117
- 🧠 **Nouvelles Directives d'Analyse & Évolution du Scope**
- **Horloge de l'Apocalypse (Doomsday Clock)** : La ligne "Risque" intègrera désormais toutes les mises à jour de l'horloge, avec les justifications de chaque changement. Niveau actuel : 90 secondes avant minuit (Mise à jour de Janvier 2024).
- **Références Culturelles** : Ajout de nouvelles œuvres de science-fiction et de culture populaire pour enrichir les parallèles (ex: *Pluribus*, *The Expanse*, *The Simpsons*).
- **Noosphère** : Une nouvelle ligne est créée pour suivre l'évolution du concept de noosphère, depuis sa conceptualisation par Pierre Teilhard de Chardin jusqu'à ses interprétations modernes.
- **Changement d'Horizons de Surveillance** : Le projet se concentre maintenant sur deux horizons de convergence :
    1.  **Civilisation de Type 1** : Suivi de notre progression sur l'échelle de Kardashev.
    2.  **Singularités Technologiques** : Détection des signaux faibles avec une évaluation du stade d'avancement (stade actuel estimé entre 0,7 et 0,8).
- **Analyse "Pharmakon"** : Chaque événement sera analysé comme un *pharmakon* (remède/poison), avec une attribution d'un pourcentage pour chaque potentiel.
- **Nouveau Prompt d'Analyse** : Adoption d'un nouveau modèle pour l'évaluation des événements, basé sur les directives suivantes :
    1.  **Signal & Contexte** : Résumé bref.
    2.  **Courbe en S** : Positionnement sur la courbe de la singularité (phase 1-5).
    3.  **Analyse Pharmakon** : Potentiel médicamenteux vs. toxique (%).
    4.  **Convergences & Grand Filtre** : Analyse des risques et bénéfices croisés.
    5.  **Note Finale** : Touche d'humour noir et désabusé.

## v116
- 🐛 Fix : Augmentation de la zone de survol (`hitRadius`) des points pour une détection plus fiable du curseur et de l'infobulle, même en survolant le texte du label.
- 🐛 Debug : Version v116 affichée au démarrage.

## v115
- 🐛 Debug : Affichage explicite de la version dans l'écran de chargement ("Init v115...").
- 🔖 Version : Passage en v115 pour forcer le rafraîchissement du cache.

## v114
- 🐛 Fix : Les labels sont maintenant coupés ("clippés") quand ils sortent de la zone du graphique.
- 🐛 Fix : Le "fil" de l'infobulle est maintenant correctement ancré au point de donnée survolé.
- 🐛 Fix : Le curseur "doigt" est maintenant correctement appliqué au survol des points.

## v113
- 🖱️ UX : "Focus Mode" sur la légende (clic = mise en avant de la ligne, transparence des autres).
- 🎨 UI : Correction du fil d'ariane des bulles (coordonnées natives).
- 🐛 Fix : Curseur "doigt" forcé sur le canvas au survol.

## v112
- 🎨 UI : Ajout d'un "fil" visuel reliant l'infobulle au point sur le graphique.
- ⏱️ Timer : Formatage strict `hh:mm` (ex: 01:05).
- 🐛 Fix : Amélioration de la détection du survol pour le curseur "doigt".

## v111
- 🐛 Fix : Correction du numéro de version affiché dans la sidebar (était resté bloqué sur v109).

## v110
- 🐛 UI Fix : Le bouton "Retour vers le Futur" est enfin correctement centré (correction du JS qui écrasait les classes CSS).
- 🖱️ UX : Amélioration des curseurs sur la légende et les éléments interactifs.

## v109
- 🤖 Agent : Sentinel peut maintenant scanner Google News (mode `RSS_NEWS`).
- 🤖 Agent : Ajout d'un classificateur de news par mots-clés.
- 🔧 Pipeline : Le workflow Sentinel sur GitHub utilise maintenant le mode `RSS_NEWS`.
- 🐛 UI Fix : Comportement du curseur (flèche/doigt) corrigé sur le graphique.

## v107
- 🖱️ UX : Curseur "pointer" (main) au survol des événements du graphique.
- 🚀 Pipeline : Push de déclenchement pour GitHub Actions.

## v106
- 🔧 Pipeline : Configuration de la source de déploiement sur "GitHub Actions".
- 🐛 Fix : Correction de la balise meta viewport pour une meilleure compatibilité mobile.

## v105
- 🎨 UI : Bouton "Retour vers le Futur" stylisé et centré.
- 🔍 UX : Zoom adaptatif sur 1985 (Focus étiquette).
- ⏱️ Timer : "Mise à jour dans..." synchronisé sur l'heure pile.
- 📚 Data : Ajout Barjavel (Ravage, Nuit des temps) & Iain M. Banks (Culture).

## v104 (Actuel)
- 🔧 Pipeline : Ajout du workflow GitHub Actions explicite (`static.yml`).
- 📝 Doc : Création du CHANGELOG.

## v103
- 🎨 UI : Refonte "Retour vers le Futur" (Bouton, Dégradés).
- ⚡ Core : Suppression de l'injection manuelle (remplacée par `inject_data.py`).
- 📊 Data : Injection massive (87 événements) et nouvelles catégories.
- 🐛 Fix : Correction de l'ordre d'affichage (Singularité au premier plan).

## v102
- 🏗️ Architecture : Migration vers format JSON plat (Array).
- 🛠️ Debug : Ajout console de logs et écran de chargement.
- 🤖 Agent : Sentinel v1 (Daemon).