# 🤖 MaximeGPT4 — by Maxime

[![CI](https://github.com/maxim3kun/MaximeGPT4/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/maxim3kun/MaximeGPT4/actions/workflows/ci.yml)

Assistant Discord complet créé et développé par **Maxime** (Maxim3kun) : conversation IA avec mémoire, chat vocal, transports en temps réel, génération de musique et d'images, radio et YouTube, mini-jeux, casino virtuel, profils et quêtes.

🌐 Site officiel : https://www.maximegpt.com/

> Le préfixe par défaut des commandes est `!` (configurable par serveur). De nombreuses fonctions existent aussi en commandes slash (`/casino`, `/profile`, `/image`, `/pokemon`, `/quest`, …). La référence complète et à jour des commandes est dans Discord avec `!help`, qui s'adapte au préfixe et à la langue du serveur.

---

## ✨ Fonctionnalités

### 🧠 IA conversationnelle
- Chat en mention (`@MaximeGPT4 <message>`), en DM et en vocal, dans 11 langues, avec détection de la langue de la demande
- Mémoire personnelle **optionnelle, chiffrée et cloisonnée par serveur** (`!ai remember`, `!ai memory`, `!ai forget`, `!souvenir` / `!memory` pour ressortir une note au hasard en DM, `!persona top` pour le classement des personas partagés les plus adoptés, `!persona today` pour le persona du jour (rotation quotidienne de la galerie, adoption en un bouton), `!surprise` / `!hasard` pour découvrir une commande au hasard), mémoire collective de serveur pour les administrateurs, corrections explicites gérables en privé
- Consentement explicite avant l'activation de la mémoire ; les souvenirs privés d'un membre ne sont jamais révélés à un autre
- Recherche web avec sources affichées par bouton pour les questions d'actualité ou factuelles, graphiques depuis des données officielles, météo, Pokédex, dictionnaire
- Rappels, minuteurs et agenda privé en langage naturel, avec confirmations avant suppression ou déplacement
- Personas, débats IA entre deux bots (`!ai battle`, nécessite un second token), commandes personnalisées du propriétaire
- Modèle principal `openai/gpt-oss-120b` via Groq, avec pool de clés et gestion des limites ; routage Gemini optionnel et consenti pour les demandes mélangées

### 🎙️ Vocal
- `!join` / `!leave` : le bot rejoint un salon vocal, écoute les membres qui activent leur écoute (`!voice chat on`) et répond à la voix
- Transcription Groq Whisper, voix clonée ElevenLabs en français avec repli local, Google TTS pour les autres langues
- Interruptions prises en charge, mode sous-titres seuls (`!voice stop` / `!voice resume`, `!subtitles`), commandes vocales de minuteur, rappel et message

### 🚆 Transports en temps réel
- Horaires et perturbations en temps réel, notamment en France et au Québec, en Angleterre (TfL, rail) et à Singapour
- Itinéraires en transports en commun franciliens via le calculateur officiel Île-de-France Mobilités / PRIM, avec cartes interactives
- Demandes en langage naturel, en mention, en DM et en vocal ; jamais d'itinéraire inventé par l'IA en cas d'erreur du fournisseur

### 🎵 Musique, radio et vidéo
- Génération de chansons Suno AI : `!music generator <prompt>`, exemples avec `!music prompt`, crédits avec `!credits`
- Radios françaises en direct (`!radio list`, `!radio nrj`, …), audio YouTube en salon vocal avec file d'attente, karaoké, blindtest, soundboard

### 🎮 Jeux, casino, profils et quêtes
- Mini-jeux : démineur, GeoGuessr, trivia, devine le nombre, puissance 4, devine le logo, pendu…
- Casino virtuel (`/casino`) : portefeuille global en pièces virtuelles (jamais d'argent réel), roulette, blackjack, boutique de rôles cosmétiques, classement
- Profils joueurs avec XP, cosmétiques, boutique et inventaire (`!profile`, `/profile`)
- Quêtes personnelles créées et améliorées avec l'IA, toujours après confirmation (`!quest`, `/quest`)
- Commandes fun multilingues, anniversaires, messages de bienvenue et planifiés, QR codes, écho, tier lists

### 🖼️ Images
- Génération d'images FLUX via Cloudflare Workers AI, Hugging Face en secours (`!image`, `/image`)

---

## 🚀 Démarrage rapide

Prérequis : Node.js 24 et pnpm.

```bash
pnpm install
pnpm --filter @workspace/api-server run dev   # serveur Express + bot Discord (port 5000)
```

Dans le portail développeur Discord, activer les intents **Message Content**, **Server Members** et **Voice**, puis inviter le bot sur le serveur.

Vérifications :

```bash
pnpm --filter @workspace/api-server run typecheck
pnpm --filter @workspace/api-server run test:ai
pnpm --filter @workspace/api-server run test:commands
pnpm --filter @workspace/api-server run test:transport
pnpm --filter @workspace/api-server run test:casino
```

Il existe de nombreuses autres suites ciblées `test:*` dans `artifacts/api-server/package.json` (vocal, quêtes, images, météo, crypto simulée, etc.), ainsi que des contrôles `check:*:live` qui interrogent les fournisseurs de transport réels.

La CI GitHub Actions (`.github/workflows/ci.yml`) lance à chaque push sur `main` et chaque pull request vers `main` le typecheck d'api-server et les suites hors-ligne regroupées dans `pnpm --filter @workspace/api-server run test:ci`, sans aucun secret, y compris les suites transport, images, activité, rappels IA et `test:crypto-live-connection` (malgré son nom, entièrement sur faux fetcher) et `test:unit` (suites unitaires autrefois orphelines : triage d'intention, politique mémoire, multi-intention, anniversaires localisés, pool Groq, intention vocale, latence vocale). Restent exclues : `test:voices`, qui exige le worker vocal Piper installé localement (modèles + binaire), et les contrôles `check:*:live`, qui interrogent les fournisseurs réels (réseau, parfois clés).

---

## 🔑 Variables d'environnement

Seul `DISCORD_TOKEN` est obligatoire ; chaque fonction s'active avec ses propres clés. Ne jamais committer de vraies valeurs.

| Variable | Rôle |
|---|---|
| `DISCORD_TOKEN` | Token du bot principal (**obligatoire**) |
| `DISCORD_TOKEN_2` | Second bot pour `!ai battle` |
| `GROQ_API_KEY` | Chat IA, transcription Whisper, trivia, débats |
| `GROQ_API_KEY_2` … `GROQ_API_KEY_20` | Clés Groq supplémentaires : répartition de charge et relais après limite ou panne d'une clé |
| `GROQ_MAX_CONCURRENT_CALLS` / `GROQ_QUEUE_MAX` / `GROQ_RATE_LIMIT_WAIT_MS` | Appels Groq simultanés (défaut : 1 par clé, donc sérialisés avec une seule clé), file d'attente maximale (défaut 20) et attente maximale d'une limite Groq avant nouvel essai automatique (défaut 25 000 ms, `0` désactive l'attente) |
| `GEMINI_API_KEY` | Routage de secours consenti pour les demandes mélangées ; ne reçoit que le texte de la demande |
| `ELEVENLABS_API_KEY` + `ELEVENLABS_VOICE_ID` | Voix clonée ElevenLabs pour les réponses vocales |
| `VOICE_END_OF_SPEECH_MS` | Silence avant transcription d’un tour vocal (défaut 1000, borné 400–3000) ; plus bas = plus réactif, risque de couper les pauses |
| `VOICE_INTERRUPTION_PCM_BYTES` | Parole nécessaire pour interrompre le bot en parlant par-dessus (défaut 16000 ≈ 80 ms, borné 4000–64000) |
| `ACCOUNT_ID` + `TOKEN_API` | Génération d'images Cloudflare Workers AI (FLUX.1 schnell) |
| `HUGGINGFACE_TOKEN` | Fournisseur d'images de secours |
| `SUNO_API_KEY` | Génération musicale Suno (`!music generator`, `!credits`) |
| `LOGO_DEV_PUBLIC_KEY` | Jeu devine le logo |
| `DATABASE_URL` | MongoDB : stockage persistant (mémoire IA, portefeuilles, fuseaux horaires…) |
| `ENCRYPTION_KEY` | Clé hexadécimale de 64 caractères chiffrant souvenirs et réponses classées |
| `IDFM_PRIM_API_KEY` | Calculateur d'itinéraires Île-de-France Mobilités / PRIM |
| `PORT` | Port du serveur Express |
| `API_RATE_LIMIT_PER_MINUTE` / `API_RATE_LIMIT_SENSITIVE_PER_MINUTE` | Limites de requêtes API par IP et par minute (globale / endpoints sensibles : login, génération Suno) ; `0` désactive ; `/api/healthz` et le webhook Suno sont exemptés |
| `USAGE_ALERT_GROQ_CALLS` / `USAGE_ALERT_GEMINI_CALLS` / `USAGE_ALERT_ELEVENLABS_CHARS` / `USAGE_ALERT_SUNO_GENERATIONS` / `USAGE_ALERT_IMAGE_GENERATIONS` / `USAGE_ALERT_GOOGLE_TTS_CHARS` / `USAGE_ALERT_WEB_SEARCHES` / `USAGE_ALERT_YOUTUBE_RESOLUTIONS` / `USAGE_ALERT_WEATHER_CALLS` / `USAGE_ALERT_NOMINATIM_CALLS` / `USAGE_ALERT_DICTIONARY_CALLS` / `USAGE_ALERT_OPEN_FOOD_FACTS_CALLS` / `USAGE_ALERT_WIKIPEDIA_CALLS` | Seuils d'alerte d'usage par session affichés dans `!status` (propriétaire) et `/api/stats` ; compteurs seulement, rien n'est bloqué ; `0` désactive un seuil |
| `USAGE_HISTORY_MONTHS` | Nombre de mois d'historique d'usage des fournisseurs affichés dans `!status` et `/api/stats` (défaut : 6, borné entre 1 et 24 ; valeur invalide = défaut) ; surchargeable par requête avec `!status <mois>` ou `/api/stats?months=<mois>` |
| `USAGE_ALERT_MONTHLY_GROQ_CALLS` / `USAGE_ALERT_MONTHLY_GEMINI_CALLS` / `USAGE_ALERT_MONTHLY_ELEVENLABS_CHARS` / `USAGE_ALERT_MONTHLY_SUNO_GENERATIONS` / `USAGE_ALERT_MONTHLY_IMAGE_GENERATIONS` / `USAGE_ALERT_MONTHLY_GOOGLE_TTS_CHARS` / `USAGE_ALERT_MONTHLY_WEB_SEARCHES` / `USAGE_ALERT_MONTHLY_YOUTUBE_RESOLUTIONS` / `USAGE_ALERT_MONTHLY_WEATHER_CALLS` / `USAGE_ALERT_MONTHLY_NOMINATIM_CALLS` / `USAGE_ALERT_MONTHLY_DICTIONARY_CALLS` / `USAGE_ALERT_MONTHLY_OPEN_FOOD_FACTS_CALLS` / `USAGE_ALERT_MONTHLY_WIKIPEDIA_CALLS` | Seuils d'alerte d'usage du mois en cours (défauts : 50 000 appels Groq, 10 000 appels Gemini, 100 000 caractères ElevenLabs, 500 générations Suno, 2 000 images, 500 000 caractères Google TTS, 5 000 recherches web, 20 000 résolutions YouTube/yt-dlp, 5 000 appels météo MET Norway, 5 000 appels de géocodage Nominatim, 5 000 appels dictionnaire, 10 000 appels Open Food Facts, 5 000 appels Wikipédia) affichés dans `!status` et le champ `usageMonthlyAlerts` de `/api/stats` ; compteurs seulement, rien n'est bloqué ; `0` désactive un seuil |

---

## 🛠️ Stack

| Composant | Technologie |
|---|---|
| Runtime | Node.js 24, TypeScript 5.9, pnpm workspaces |
| Bot | discord.js v14, commandes préfixe et slash |
| API | Express 5, dans le même processus que le bot |
| IA texte | Groq (`openai/gpt-oss-120b`), Gemini en routage optionnel |
| Vocal | @discordjs/voice, Groq Whisper (STT), ElevenLabs / voix locale / Google TTS |
| Musique | Suno AI via sunoapi.org |
| Images | Cloudflare Workers AI FLUX.1 schnell, Hugging Face en secours |
| Données | MongoDB, chiffrement des souvenirs |
| Build | esbuild (bundle ESM), modules natifs externalisés |

Fiabilité : les appels HTTP externes des commandes (dictionnaire, Open Food
Facts, quiz, QR, TTS, OAuth Discord…) ont un timeout, les GET idempotents
vers les API publiques réessaient de façon bornée (erreur réseau ou
502/503/504, backoff), et les téléchargements
d'images/audio sont plafonnés en taille ; les champs sensibles (clés API,
tokens) sont censurés dans les logs, et les routes Suno renvoient un code
d'erreur générique (`suno_generate_failed`, etc.) avec un message clair,
le détail du fournisseur restant dans les logs. L'usage de session Groq, Gemini (question directe et routage mixte, compté
après chaque appel API réussi), ElevenLabs
(appels et caractères), Suno, images, Google TTS (fallback), recherche web,
YouTube/yt-dlp (résolutions réussies : infos, recherche hors cache,
début de lecture), météo MET Norway (appels fournisseur réussis, hits de
cache exclus) et géocodage Nominatim/OpenStreetMap (appels réussis météo et transport, hits de cache exclus) est compté et visible dans `!status`
(propriétaire) et `/api/stats`, avec seuils d'alerte configurables ; les
totaux du mois en cours sont en plus persistés dans MongoDB (collection
`provider_usage_monthly`, un document par mois, écritures regroupées) et
affichés dans `!status` et le champ `usageMonthly` de `/api/stats`
(`null` si MongoDB est absent, les compteurs de session restent alors seuls) ;
l'affichage `!status` de l'usage est compact (fournisseurs et mois à zéro masqués, alertes seulement si un seuil est atteint, une seule ligne si rien n'a été compté, compteurs de session sans champ dédié — Google TTS, recherche web, YouTube, météo, géocodage — regroupés en une ligne seulement s'ils sont non nuls, y compris sans MongoDB ; `/api/stats` garde les champs complets) ; l'historique des derniers mois (6 par défaut, mois courant inclus,
configurable via `USAGE_HISTORY_MONTHS`, `!status <mois>` ou
`/api/stats?months=<mois>`, borné entre 1 et 24) est aussi affiché dans
`!status` et dans le champ `usageMonthlyHistory` de `/api/stats`
(avec `usageMonthlyHistoryMonths` pour la longueur retenue). À l'arrêt propre
(SIGTERM/SIGINT, ex. redéploiement Railway), la fermeture est coordonnée :
le serveur HTTP cesse d'accepter de nouvelles connexions, les clients
Discord sont détruits, les compteurs en attente sont flushés vers MongoDB,
puis les requêtes HTTP en cours se terminent dans un délai borné avant
fermeture forcée (timeout global de 10 s, un second signal force la sortie
immédiate). Une promesse rejetée non gérée est loggée sans arrêter le bot ; une exception non rattrapée déclenche la même fermeture coordonnée avec un code de sortie 1 (redémarrage propre par Railway).
`GET /api/healthz` renvoie le statut,
l'uptime du processus et sa mémoire RSS.

---

## 📁 Structure du projet

```
artifacts/
  api-server/
    src/
      bot.ts                 — Point d'entrée du bot : création des clients et orchestration
      games.ts               — Façade mini-jeux (ré-exporte les modules games-*)
      games-shared.ts        — Helpers partagés des mini-jeux (normalisation, canal envoyable)
      games-minesweeper.ts   — Démineur en spoilers
      games-geoguessr.ts     — GeoGuessr : pays, indices et images de monuments
      games-trivia.ts        — Quiz IA à choix multiples
      games-guess-number.ts  — Nombre mystère
      games-connect4.ts      — Puissance 4 (joueur contre joueur ou bot)
      games-guess-logo.ts    — Devine le logo (pool de marques dynamique, bouton rejouer)
      app.ts / index.ts      — Serveur Express et démarrage
      bootstrap/             — Configuration et démarrage des fonctionnalités
      discord/               — Modules par domaine, dont :
        message-create-handler.ts  — Pipeline messageCreate : orchestration des sous-handlers
        message-handler-context.ts — Contexte partagé du pipeline messageCreate
        message-natural-routing.ts — Routage IA en langage naturel et raccourci image
        message-dm-chat.ts         — Chat IA en message privé
        message-mention-chat.ts    — Chat IA sur @mention en serveur
        message-ambient-listeners.ts — Echo, blindtest et ajout DJ en attente
        message-prefix-*.ts        — Commandes préfixées par domaine (dispatch, fun,
                                     musique, radio/YouTube, communauté, aide, inconnues…)
        interaction-handlers.ts    — Enregistrement des interactions (orchestration)
        interaction-context.ts     — Contexte partagé des handlers d'interactions
        interaction-autocomplete.ts — Autocomplete /bus et /youtube
        interaction-slash-*.ts     — Commandes slash par domaine (général, musique,
                                     communauté, crypto, fun) et pipeline d'exécution
        slash.ts                   — Façade commandes slash (ré-exporte les modules slash-commands-*)
        slash-commands.ts          — Agrégat des définitions de commandes slash (ordre d'enregistrement)
        slash-commands-*.ts        — Définitions slash par domaine (général, profil, musique,
                                     transport, vocal/radio, fun, quête, outils, crypto, admin, casino)
        slash-registration.ts      — Enregistrement global des commandes slash auprès de Discord
        interaction-chart-modal.ts — Modale de graphique de recherche
        interaction-buttons*.ts    — Boutons par domaine (IA, agenda/quêtes,
                                     consentement, jeux, lecture en cours…)
        ai-question-answerer.ts    — Pipeline de réponse IA et graphiques de recherche
        voice-chat-turn-handler.ts — Tour de conversation vocal de bout en bout
        ai-conversation-history.ts — Historique de conversation et relances
        ai-message-request.ts      — Classification des demandes IA entrantes
        ai-system-prompt.ts        — Identité et instructions du prompt système
        ai-reply-helpers.ts        — Livraison des réponses IA, graphiques, actualités
        ai-personas.ts             — Façade personas : dispatch des commandes ??persona
        ai-persona-core.ts         — Sessions, historique, résolution et contexte personas
        ai-persona-management.ts   — Façade gestion des personas (ré-exporte les modules ai-persona-management-*)
        ai-persona-management-maxime.ts   — Autorisation et activation du persona Maxime par serveur
        ai-persona-management-creation.ts — Création et édition des personas (parsing, génération du profil)
        ai-persona-management-visual.ts   — Référence visuelle stable des personas existants
        ai-persona-management-listing.ts  — Liste interactive et fiche d'un persona
        ai-persona-management-profile.ts  — Fiche publique du créateur, visibilité, avatar et suppression
        ai-persona-shared.ts       — Galerie de personas partagés entre serveurs (publish/gallery/adopt/report/takedown)
        ai-memory-view-policy.ts   — Affichage mémoire par catégories, export JSON, édition de notes
        ai-persona-shared-policy.ts — Logique pure partagée (adoption sans données privées, pagination, tons)
        ai-persona-avatar.ts       — Avatars des personas (génération, compression, cache)
        ai-persona-respond.ts      — Réponses incarnées par un persona et activation
        ai-persona-memory.ts       — Apprentissage et rappel de la mémoire des personas
        ai-persona-private-questions.ts — Questions privées au créateur (Maxime)
        ai-persona-natural.ts      — Routage naturel et création guidée des personas
        player-profile-card-data.ts — Données de la fiche profil
        player-profile-cosmetics.ts — Façade cosmétiques de profil (ré-exporte les modules player-profile-cosmetics-*)
        player-profile-cosmetics-style.ts — Style équipé, aperçu et bannière GIF du profil
        player-profile-cosmetics-shared.ts — Prix, textes FR/EN, catégories et erreurs de la boutique profil
        player-profile-cosmetics-shop.ts — Embed, menus/boutons et panier de la boutique profil
        player-profile-cosmetics-shop-collector.ts — Collector d'interactions de la boutique profil
        player-profile-cosmetics-inventory.ts — Embed d'inventaire des cosmétiques de profil
        player-profile-cosmetics-purchase.ts — Achat, équipement et messages des cosmétiques de profil
        player-profile-cosmetics-handlers.ts — Handlers préfixe et slash des cosmétiques de profil
        food.ts                    — Façade alimentation (ré-exporte les modules food-*)
        food-shared.ts             — Types, textes FR/EN et produit Open Food Facts
        food-off.ts                — Appels Open Food Facts (code-barres, recherche)
        food-embed.ts              — Embed produit (Nutri-Score, NOVA, valeurs)
        food-image.ts              — Photo : code-barres (zbar), OCR (tesseract)
        food-vision.ts             — Repli IA vision et bouton « Essayer avec l’IA »
        food-history.ts            — Historique alimentaire (!food history)
        food-handlers.ts           — Handlers !food et !food rate
        website-message.ts         — Message du site officiel
        voice.ts                   — Façade vocale (ré-exporte les modules voice-*)
        voice-synthesis.ts         — Synthèse vocale (Google TTS, ElevenLabs, Piper)
        voice-transcription.ts     — Transcription Groq Whisper et anti-hallucinations
        voice-state.ts             — État vocal par serveur et handler de tour de chat
        voice-playback.ts          — Lecture TTS, bouche Activity, chime et interruption
        voice-chat-access.ts       — Accès au chat vocal (consentement, réglages serveur)
        voice-receiver.ts          — Capture autorisée, transcription et dispatch des tours
        voice-chat.ts              — Activation/désactivation du chat vocal par membre
        voice-connection.ts        — Join/leave, coupure/reprise des réponses, sous-titres
        voice-speech.ts            — Réponses parlées (speakText, Activity/live, personas)
        radio.ts                   — Façade radio/YouTube (ré-exporte les modules radio-*)
        radio-stations.ts          — Catalogue des stations et résolution de station
        radio-state.ts             — État par serveur, callbacks, timers et volume
        radio-stream.ts            — Flux audio HTTP, recherche YouTube rapide et caches
        radio-embeds.ts            — Embeds et boutons « lecture en cours »
        radio-queue-playback.ts    — Lecture de la file d’attente YouTube
        radio-voice-connection.ts  — Connexion vocale et reprise de station
        radio-speech.ts            — Parole par-dessus la radio (mixage TTS)
        radio-station-playback.ts  — Démarrage/arrêt d’une station radio
        radio-youtube.ts           — Façade YouTube (ré-exporte les modules radio-youtube-*)
        radio-youtube-exec.ts      — Exécution immédiate d’une lecture YouTube
        radio-youtube-sound-effect.ts — Effets sonores du soundboard
        radio-youtube-play.ts      — Lecture demandée, file d’attente et recherche avec lecture automatique
        radio-youtube-search-pages.ts — Pagination des résultats de recherche YouTube
        radio-youtube-search-picker.ts — Choix parmi les résultats de recherche en attente
        radio-controls.ts          — Skip, pause, stop, vote-skip, file et live
        dj.ts                      — Façade console DJ (ré-exporte les modules dj-*)
        dj-state.ts                — État DJ partagé (mode, presets FX, boucle, ajout en attente)
        dj-embed.ts                — Embed console DJ, image d'état et barre de volume
        dj-buttons.ts              — Boutons console DJ (transport, deck, FX, synth)
        dj-console.ts              — Payload console DJ et ouverture de la console
        dj-handler.ts              — Handler des boutons DJ (lecture, file, FX, radio)
        karaoke.ts                 — Façade karaoke (ré-exporte les modules karaoke-*)
        karaoke-lyrics-search.ts   — Recherche de paroles synchronisées (lrclib, iTunes, Deezer)
        karaoke-plain-lyrics.ts    — Paroles non synchronisées (lrclib, lyrics.ovh) et lecture paginée
        karaoke-youtube.ts         — Recherche et flux audio YouTube (play-dl, yt-dlp)
        karaoke-state.ts           — Sessions, file, source audio, offset et messages de fin
        karaoke-embeds.ts          — Embeds d’attente, prêt et paroles en direct
        karaoke-picker.ts          — Sélecteur de chanson paginé par réactions
        karaoke-playback.ts        — Lancement, boucle de paroles, synchro et file d’attente
        karaoke-commands.ts        — Commandes karaoke (démarrage et arrêt)
        transport-*.ts             — Transports temps réel et itinéraires
        transport-browser.ts       — Façade navigateur transport (ré-exporte les modules transport-browser-*)
        transport-browser-types.ts — Types lignes/arrêts/départs et noms de modes
        transport-browser-catalog.ts — Ressources horaires publiques, régions déclarées, modes publiés
        transport-browser-stops.ts — Regroupement d'arrêts, points/distances, options départ/arrivée
        transport-browser-client-core.ts — Client transport : fournisseurs, trafic/alertes, villes
        transport-browser-client-regions.ts — Régions administratives et réseaux par ville
        transport-browser-client-lines.ts — Découverte et listage des lignes près d'une ville
        transport-browser-client-journey.ts — Index d'horaires et trajet retour (reverse)
        transport-browser-client-departures.ts — Prochains départs directs et avec correspondance
        public-transport.ts        — Façade transport public France (ré-exporte les modules public-transport-*)
        public-transport-types.ts  — Types catalogue PAN, arrêts, résultats et sources
        public-transport-http.ts   — Constantes API et URL sûres (allowlist d'hôtes)
        public-transport-matching.ts — Correspondance modes/lignes/arrêts et classification des ressources GTFS
        public-transport-replies.ts — Réponses temps réel/horaires théoriques et bouton source
        public-transport-client-core.ts — Client France : cache, téléchargements GTFS, catalogue, géocodage
        public-transport-client-bus.ts — Résolution d'arrêts et annuaires de lignes de bus
        public-transport-client.ts — Recherche de prochains passages (temps réel et repli horaires)
        public-transport-handlers.ts — Handlers Discord transport public et commande bus
        national-gtfs-transport.ts — Façade GTFS national (ré-exporte les modules national-gtfs-*)
        national-gtfs-config.ts    — Territoires, sources, fuseaux et infos GTFS nationaux
        national-gtfs-cache.ts     — Cache trajet GTFS national, file géocodage, refresh métadonnées
        national-gtfs-boundary.ts  — Limites GeoJSON (comtés) et JSON borné
        national-gtfs-client-core.ts — Client GTFS national : HTTP, URLs sûres, lecture par plages
        national-gtfs-client-catalog.ts — Catalogues GTFS nationaux par pays
        national-gtfs-client-tables.ts — Géocodage, lignes/arrêts de référence, arrêts proches
        national-gtfs-client.ts    — Flux statique, index trajet, réseaux/régions, clients IE/LU/CH
        mobility-database-transport.ts — Façade Mobility Database (ré-exporte les modules mobility-database-*)
        mobility-database-config.ts — Constantes, clés de cache et types Mobility Database
        mobility-database-safety.ts — URL sûres (datasets hébergés, GTFS-RT), licences ouvertes, bornes
        mobility-database-client-core.ts — Client Mobility Database : HTTP borné, OAuth, JSON
        mobility-database-client-feeds.ts — Archives GTFS statiques et flux GTFS-Realtime liés
        mobility-database-client-catalog.ts — Catalogues de flux par lieu et par pays
        mobility-database-client-geocode.ts — File de géocodage et communes/adresses (Nominatim)
        mobility-database-client-regions.ts — Index régional administratif et lignes par région
        mobility-database-client-tables.ts — Arrêts proches, lignes/arrêts de référence, découverte
        mobility-database-client.ts — Annuaire des pays et couverture vérifiée par pays
        research-charts.ts         — Façade graphiques de recherche (ré-exporte les modules research-charts-*)
        research-charts-types.ts   — Types résultats, contexte de données et séries des graphiques
        research-charts-copy.ts    — Textes multilingues des graphiques et choix de mesure
        research-charts-parse.ts   — Analyse des tableaux sources, nombres/unités, double axe
        research-charts-render.ts  — Rendu SVG (barres, courbes, double axe) et export PNG
        research-charts-selection.ts — Sélections de mesure en attente (complétion, annulation)
        research-charts-build.ts   — Construction depuis tableaux vérifiés, lien ou données saisies
        casino*.ts                 — Casino virtuel et profils
        casino.ts                   — Façade casino (ré-exporte les modules casino-*)
        casino-shared.ts            — Validation de mise et création de partie de base
        casino-challenges.ts        — Défis de jeu (affichage et réclamation)
        casino-leaderboard.ts       — Classement casino du serveur
        casino-roulette.ts          — Roulette (pari et règlement)
        casino-blackjack.ts         — Blackjack (démarrage, boutons tirer/rester)
        casino-command.ts           — Dispatch commande /casino (solde, quotidien, tip, boutique…)
        casino-shell-recovery.ts    — Récupération d'une partie Shell Game orpheline
        casino-store.ts            — Façade store casino (ré-exporte les modules casino-store-*)
        casino-store-shared.ts     — Erreurs, types du portefeuille et contexte d'accès Mongo
        casino-store-cosmetics.ts  — Cosmétiques de profil et boosts de défi (achat, équipement)
        casino-store-wallet.ts     — Solde, mouvements, pourboires, bonus quotidien et verrou de partie
        casino-store-challenges.ts — Récompense de jeu quotidienne et défis de jeux
        casino-store-service.ts    — Assemblage du service portefeuille (casinoWallet)
        casino-store-games.ts      — Parties casino persistées (création, lecture, mise à jour, expirées)
        casino-store-settlement.ts — Règlement, remboursement, récupération et récompense quotidienne
        casino-store-stats.ts      — Classement et statistiques casino par utilisateur
        shellgame.ts               — Façade Shell Game (ré-exporte les modules shellgame-*)
        shellgame-shared.ts        — Types, constantes et store de sessions du Shell Game
        shellgame-stats.ts         — Statistiques Shell Game (persistance et affichage)
        shellgame-assets.ts        — Assets d'animation Shell Game et test admin
        shellgame-rewards.ts       — Récompenses Shell Game (table de gains, limite quotidienne)
        shellgame-embeds.ts        — Embeds et boutons de choix de gobelet du Shell Game
        shellgame-game.ts          — Déroulement du Shell Game (démarrage, résolution, boutons)
        civic-command.ts           — Façade commandes civiques (ré-exporte les modules civic-command-*)
        civic-command-text.ts      — Textes multilingues des commandes civiques (votes, fériés, loi, PISTE)
        civic-command-format.ts    — Nettoyage de texte, dates et pied de source des commandes civiques
        civic-command-votes.ts     — Commande votes de l'Assemblée nationale
        civic-command-holidays.ts  — Commande jours fériés par pays
        civic-command-law.ts       — Commande loi Légifrance et connexion PISTE
        civic-command-dispatch.ts  — Dispatch des commandes civiques (!votes, !feries, !loi)
        civic-data.ts              — Façade données civiques (ré-exporte les modules civic-data-*)
        civic-data-types.ts        — Types civiques, CivicSourceError et TimedValue
        civic-data-shared.ts       — fetchJson, normalisation de lieu et asText partagés
        civic-data-holidays.ts     — Jours fériés Nager.Date et GOV.UK (pays, calendriers)
        civic-data-assembly.ts     — Votes de l'Assemblée nationale (archive open data, recherche)
        civic-data-legifrance.ts   — Articles et recherche Légifrance via PISTE (OAuth, API)
        quests.ts                  — Façade quêtes (ré-exporte les modules quest-*)
        quest-core.ts              — Types, langue, niveaux/XP et normalisation des quêtes
        quest-store.ts             — Store en mémoire et persistance (MongoDB/JSON)
        quest-embeds.ts            — Embed de liste des quêtes
        quest-progress.ts          — Attribution d’XP et réactions de complétion
        quest-reminders.ts         — Rappels hebdomadaires et planification
        quest-proposals.ts         — Propositions de quêtes à confirmer (boutons)
        quest-commands.ts          — Commandes quêtes (liste, profil, stats, reset…)
        quest-coach.ts             — Création/édition de quêtes assistée par IA
        help-builders.ts           — Façade aide (ré-exporte les modules help-*)
        help-context.ts            — Types, catalogue des favoris et textes d'aide multilingues
        help-favorites.ts          — Navigation, favoris et lignes d'aide personas
        help-pages.ts              — Embed des pages d'aide principales
        help-paginator.ts          — Paginateur interactif de l'aide
        help-topics.ts             — Résolution et embeds d'aide par sujet
        help-guides.ts             — Guides d'installation et d'administration
        private-agenda.ts          — Façade agenda privé (ré-exporte les modules private-agenda-*)
        private-agenda-core.ts     — Constantes, dépendances, verrou par utilisateur et lecture agenda
        private-agenda-ui.ts       — Textes, liste, boutons snooze et messages de rappel
        private-agenda-parse.ts    — Parsing des options d'événement et récurrence suivante
        private-agenda-events.ts   — Ajout/édition/suppression d'événements, snooze et report
        private-agenda-conversation.ts — Rappels et événements créés en conversation
        private-agenda-deletion.ts — Confirmations de suppression (boutons, minuteurs)
        private-agenda-commands.ts — Commandes préfixées agenda et timer
        private-agenda-scheduler.ts — Planificateur d'envoi des rappels
        ai-conversation-reminders.ts — Façade rappels conversationnels (ré-exporte les modules ai-conversation-reminders-*)
        ai-conversation-reminders-context.ts — Constantes, motifs de détection, état d'attente et références récentes
        ai-conversation-reminders-parse.ts — Parsing des demandes de rappel, d'agenda et de gestion (annulation/report/snooze)
        ai-conversation-reminders-ui.ts — Boutons et textes de clarification des rappels et de l'agenda
        ai-conversation-reminders-agenda.ts — Gestion des événements d'agenda et clarifications d'ajout
        ai-conversation-reminders-management.ts — Annulation, déplacement et snooze des rappels existants
        ai-conversation-reminders-handlers.ts — Demandes explicites, clarifications et propositions de rappel
        owner-panel.ts — Façade panneau propriétaire DM (ré-exporte owner-panel-session)
        owner-panel-session.ts — Session du panneau propriétaire : accueil, collector et routage
        owner-panel-ui.ts — Helpers UI du panneau propriétaire (menus, boutons, confirmation, état)
        owner-panel-memory.ts — Panneau mémoire personnelle du propriétaire
        owner-panel-commands.ts — Panneau commandes personnalisées du propriétaire
        owner-panel-servers.ts — Panneau réglages serveur du propriétaire
        owner-panel-modals.ts — Modales du panneau propriétaire
        owner-knowledge-panel.ts — Panneau réponses classées du propriétaire
        owner-ai-settings-panel.ts — Panneau réglages IA du propriétaire
        owner-learning-panel.ts — Panneau questions d'amélioration du propriétaire
        crypto-paper-autopilot.ts — Façade paper trading auto (ré-exporte les modules crypto-paper-autopilot-*)
        crypto-paper-autopilot-types.ts — Constantes, types compte/trades/marché et dépendances
        crypto-paper-autopilot-assets.ts — Actifs éligibles, symboles EUR, swaps directs et libellés
        crypto-paper-autopilot-validation.ts — Validation des comptes/trades déchiffrés
        crypto-paper-autopilot-market.ts — Validation du marché, index de bougies et signaux tendance/momentum
        crypto-paper-autopilot-trading.ts — Ordres fictifs (achat/vente/swap), valorisation et limites de risque
        crypto-paper-autopilot-engine.ts — Avancement horaire du compte (advanceCryptoPaperAutopilot)
        crypto-paper-autopilot-service.ts — Service persistant chiffré (get/start/refresh/stop, planifié)
        crypto-paper-autopilot-scheduler.ts — Planificateur périodique du paper trading automatique
        crypto-paper-autopilot-embed.ts — Embed Discord de l'état du compte fictif
        ai-*.ts                    — Mémoire, consentement, routage, recherche…
      lib/                   — Clients et utilitaires (Suno, recherche web, logger…)
        web-search.ts          — Façade recherche web (ré-exporte les modules web-search-*)
        web-search-shared.ts   — Types, constantes et helpers partagés de la recherche web
        web-search-html.ts     — Parsing HTML (texte, descriptions, tableaux, dates)
        web-search-plan.ts     — Plan de recherche par sujet et requêtes ciblées
        web-search-quality.ts  — Score de qualité, doublons, conflits et confiance
        web-search-fetch.ts    — Appels DuckDuckGo, lecture des pages et erreurs fournisseur
        web-search-news.ts     — Actualités récentes vérifiées et flux RSS des éditeurs
        web-search-service.ts  — Orchestration de la recherche web (searchWeb)
        web-search-format.ts   — Contexte LLM, panneau des sources et réponse actualités
      routes/                — Routes Express
    tests/                   — Suites de tests ciblées (scripts test:*)
lib/
  db/                        — Schéma Drizzle
  api-spec/                  — Spécification OpenAPI
  api-zod/                   — Schémas Zod générés
```

La documentation détaillée du comportement du bot (règles de mémoire, vocal, transports, économie de jeu…) vit dans [`replit.md`](replit.md).

---

## 👨‍💻 Crédits

MaximeGPT4, fait avec ❤️ par **Maxime**.
