# Bot Discord

Bot Discord complet avec commandes fun, mini-jeux, IA, génération musicale Suno et chat vocal.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — lance le serveur + bot Discord (port 5000)
- `pnpm run typecheck` — vérification complète TypeScript
- `pnpm run build` — typecheck + build de tous les packages

## Variables d'environnement requises

- `DISCORD_TOKEN` — token du bot principal (obligatoire)
- `GROQ_API_KEY` — active le chat IA (@mention, DM, vocal, trivia, conspiracy)
- `GROQ_API_KEY_2` à `GROQ_API_KEY_20` — clés Groq facultatives pour répartir les appels successifs et simultanés selon la charge, puis prendre le relais après une panne. Après un HTTP 429 ou une erreur d’authentification, le bot met en pause ou désactive uniquement la clé concernée et peut essayer les autres clés disponibles, jusqu’à vingt au maximum. Les erreurs réseau et serveur gardent une seule tentative de secours pour éviter d’allonger une panne générale. Le diagnostic agrège les limites et pauses moyennes par clé, et détaille les dernières limites avec le modèle, le statut/code fournisseur et la source du délai; il ne journalise ni les clés, ni les messages, ni les erreurs ou en-têtes bruts. Groq peut appliquer des plafonds par clé, compte, organisation ou modèle; le pool ne garantit pas un quota multiplié.
- `GEMINI_API_KEY` — secours de routage pour séparer les demandes mélangées difficiles; Gemini ne reçoit que le texte de la demande, sans mémoire privée ni historique
- `ELEVENLABS_API_KEY` + `ELEVENLABS_VOICE_ID` — voix clonée ElevenLabs pour les réponses vocales en français; Gilles local prend le relais en cas d’échec. L’ID vocal est non secret. Pour Railway, configurer ces deux variables séparément.
- `DISCORD_TOKEN_2` — second bot pour `!ai battle`
- `ACCOUNT_ID` + `TOKEN_API` — génération d’images Cloudflare Workers AI (FLUX.1 schnell), pour `!image`, `/image` et les avatars/photos fictives des personas
- `HUGGINGFACE_TOKEN` — fournisseur d’images de secours facultatif
- `SUNO_API_KEY` — active `!music generator` et `!credits`
- `LOGO_DEV_PUBLIC_KEY` — active `!guessthelogo` (clé publique logo.dev)
- `DATABASE_URL` — adresse MongoDB ; active le stockage persistant de l’IA et des portefeuilles de jeu
- `ENCRYPTION_KEY` — clé hexadécimale de 64 caractères pour chiffrer les souvenirs et les réponses classées du propriétaire
- Le fuseau horaire utilisé pour les demandes d’heure est mémorisé dans MongoDB (`ai_timezones`) après que l’utilisateur a indiqué une ville ou un pays. Sans `DATABASE_URL`, ce réglage ne peut pas survivre à un redémarrage.

## Stack

Le site officiel du bot est https://www.maximegpt.com/ ; `!website` doit utiliser cette adresse.

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- Bot: discord.js v14
- Voice: @discordjs/voice + Groq Whisper STT + ElevenLabs French TTS with local fallback + Google TTS for other languages
- Music: Suno AI via sunoapi.org
- Build: esbuild (ESM bundle)

## Where things live

- Bot principal : `artifacts/api-server/src/bot.ts`
- Module vocal : `artifacts/api-server/src/discord/voice.ts`
- Client Suno : `artifacts/api-server/src/lib/suno-client.ts`
- Routes Suno : `artifacts/api-server/src/routes/suno.ts`
- Point d'entrée serveur : `artifacts/api-server/src/index.ts`

## Architecture decisions

- Le bot Discord tourne dans le même processus que le serveur Express — simple et sans surcoût.
- Préfixe des commandes : `!`
- Le module vocal (`voice.ts`) est séparé du bot principal pour la clarté.
- Les modules natifs (@discordjs/voice, prism-media, etc.) sont externalisés dans esbuild.

## Product

### Commandes fun (support `fr` / `es`)
- `!say <message>` — répète le message
- `!hello` / `!bonjour` / `!salut` — accueil chaleureux
- `!compliment [fr|es]` — compliment aléatoire
- `!joke [fr|es]` — blague aléatoire
- `!encouragement [fr|es]` — mot d'encouragement
- `!hug [fr|es]` — câlin virtuel
- `!8ball <question>` — boule magique
- `!dice [faces]` — lance un dé
- `!conspiracy [sujet]` — théorie du complot IA

### Mini-jeux
- `!minesweeper [easy|medium|hard]` — Démineur
- `!geo [easy|medium|hard]` — GeoGuessr
- `!trivia` — Quiz culture générale (IA)
- `!guessnumber` — Devine un nombre
- `!connect4` — Puissance 4
- `!guessthelogo [easy|medium|hard]` — Devine le logo (aussi `!guesslogo`, `!devinelelogo`) — nécessite `LOGO_DEV_TOKEN`
- `/casino solde` — consulter son solde de pièces virtuelles, en privé
- `/casino quotidien` — réclamer 200 pièces toutes les 24 heures
- `/casino tip montant:<1–5000>` — tip virtuel privé au bot; MaximeGPT garde le total des tips reçus pour remercier l’auteur si celui-ci en reparle, sans prétendre que cela améliore l’IA
- `/casino boutique liste|acheter role:<rôle>` — consulter ou acheter un rôle cosmétique avec le portefeuille global
- `/casino boutique ajouter role:<rôle> prix:<pièces>` / `retirer role:<rôle|role_id>` — configuration réservée à Gérer le serveur; seuls les rôles sans permission, sous le rôle du bot, sont vendables; l’ID permet de retirer un rôle supprimé
- `/casino surnom activer|desactiver` — activer ou désactiver, avec Gérer le serveur, l’achat d’un surnom du bot sur ce serveur
- `/casino surnom acheter surnom:<texte>` — aperçu privé à 20 000 pièces puis confirmation; un changement réussi est limité à un tous les 7 jours par serveur. Seul le surnom serveur du bot change, jamais son nom global; `@` et les mentions sont refusés. Un refus Discord déclenche un remboursement, avec reprise si le stockage est temporairement indisponible.
- `/casino roulette mise:<montant> pari:<rouge|noir|pair|impair|numéro>` — roulette européenne, mise plafonnée à 5 000 pièces
- `/casino blackjack mise:<montant>` — blackjack avec boutons Tirer/Rester et mise plafonnée à 5 000
- `/shellgame mise:<montant>` — Shell Game avec mise facultative; sans mise, la partie reste gratuite
- `/casino classement` — classement des résultats de jeux du serveur, sans afficher les soldes globaux
- `/profile shop|inventory|buy|equip|unequip` et `!profile shop|inventory|buy|equip|unequip` — acheter et gérer les cosmétiques de fiche avec le portefeuille global
- `!profile shop` ouvre une boutique interactive par rayons : chaque fiche affiche le prix et l’effet en peu de texte. Ajoute plusieurs articles au panier, retire-les ou valide le total en une fois; rien n’est débité avant la validation.
- Le catalogue propose des cosmétiques gratuits et payants : bannières GIF animées, thèmes, titres et badges. `/casino boutique` conserve la boutique de rôles décoratifs configurés par les admins.
- Le `Jeton défi ×2` peut doubler une récompense fixe quotidienne ou hebdomadaire choisie lors de la réclamation; il ne change ni les probabilités ni le résultat d’une partie et son stock est limité à trois.
- Le portefeuille est global entre les serveurs. Les pièces ne s’achètent pas en argent réel, ne se transfèrent pas et ne se convertissent pas en argent; elles permettent les jeux, les tips virtuels et les rôles cosmétiques. Une première partie terminée par jour UTC donne +50 pièces, même en cas de défaite; les mises et résultats restent distincts du classement. Une partie interrompue est régularisée ou remboursée.
- Les anciens compteurs « Coins Earned » du Shell Game restent des statistiques historiques; les soldes du nouveau portefeuille commencent à zéro.
- `pnpm --filter @workspace/api-server run test:casino` vérifie les soldes, les récompenses quotidiennes, les tips, la boutique, les règles de jeu, les commandes et les résultats visibles des animations.

### Profil joueur
- `!profile [@membre]` — fiche avec avatar Discord, progression XP et quêtes, statistiques de jeux limitées au serveur, langue et dates Discord
- `!profile shop|inventory|buy <nom|id>|equip <nom|id>|unequip <slot>` et `/profile shop|inventory|buy|equip|unequip` — boutique, inventaire et équipement de cosmétiques
- Le profil ne révèle ni le solde global ni les préférences privées de rappel; `!quest profile` reste la fiche détaillée des quêtes.

### Quêtes personnelles
- `!quest start` — l’IA crée les objectifs dans la langue de la réponse, avec une action et un critère vérifiable. La liste est seulement proposée; aucune quête n’est enregistrée avant confirmation.
- `!quest add <objectif(s)>` ou « @MaximeGPT crée-moi plusieurs quêtes pour … » — l’IA sépare les objectifs demandés, vérifie que chaque critère de réussite est mesurable, demande une précision si nécessaire et affiche toutes les propositions à confirmer ensemble. `/quest action:add goal:... details:...` propose le même parcours en privé.
- `!quest improve` ou « @MaximeGPT améliore mes quêtes » — propose en aperçu des formulations plus claires pour toutes les quêtes actives, dans la langue de la demande. Les objectifs et difficultés sont conservés; les quêtes terminées restent protégées. `/quest action:improve` est privé.
- `!quest edit <demande>` ou « @MaximeGPT modifie ma quête … » — propose un changement aux quêtes actives de l’auteur; `/quest action:edit request:... details:...` est privé. La confirmation appartient à l’auteur de la demande; l’IA ne modifie jamais les quêtes terminées ni l’XP déjà acquis, et ne peut pas valider une quête.

### Musique (Suno AI)
- `!music generator <prompt>` — génère une chanson
- `!music prompt` — exemples de prompts
- `!credits` — crédits Suno restants

### Vocal (Groq Whisper + ElevenLabs / Google TTS)
- `!join` — rejoint le salon vocal; le membre active ensuite son écoute avec `!voice chat on`
- `!leave` — quitte le salon vocal
- `!voice stop` — mode sous-titres uniquement
- `!voice resume` — mode vocal complet
- `!subtitles` — active/désactive la transcription
- Si `ELEVENLABS_API_KEY` et `ELEVENLABS_VOICE_ID` sont configurés et que le serveur choisit ElevenLabs, la voix clonée multilingue sert aux 11 langues du bot. En français, Gilles prend le relais en cas d’échec; dans les autres langues, Google TTS prend le relais. Avec Gilles choisi, les réponses françaises restent en voix masculine locale et les autres langues utilisent Google TTS. Les personas avec une voix explicite gardent leur réglage.
- Dans `!admin` → Réglages serveur → Voix principale du bot, le propriétaire choisit par serveur ElevenLabs, Gilles ou le réglage par défaut. Le panneau précise si la sélection ElevenLabs consomme des crédits et refuse de l’activer si la clé ou l’ID de voix manque.
- Le souffle de la voix clonée est atténué par un filtre FFmpeg local et doux; si le filtre n’est pas disponible, l’audio original est conservé. Aucun fond sonore continu n’est joué; le salon reste silencieux entre les réponses.
- Le chat vocal français propose dix salutations fixes différentes. Au premier bonjour avec ElevenLabs, le clip choisi est synthétisé pour répondre sans attendre le lot complet, puis les neuf autres clips sont préchargés en série et enregistrés dans `voice_greeting_audio_cache` dans MongoDB. Les prochains bonjours réutilisent les clips en cache; ils expirent après 180 jours et sont séparés par voix ElevenLabs. Seules ces phrases génériques sont conservées, jamais les transcriptions ni les réponses personnelles. Si MongoDB manque ou que le cache ne peut pas être enregistré, le bot n’enchaîne pas les neuf appels payants.
- Après `!voice chat on`, les questions d’un membre ayant activé son écoute peuvent recevoir une réponse même sans dire « MaximeGPT ». Dire « MaximeGPT » puis une demande reste pris en charge, y compris si Whisper ajoute la virgule ou le suffixe `4`; le préfixe « dis MaximeGPT » est accepté. Dans une question, le bot reconnaît aussi « Maxime », « Massime » ou « Massime Duquette » au début ou à la fin. Les phrases déclaratives ne déclenchent pas seules de réponse. Après un tour vocal, les suivis gardent le contexte pendant deux minutes. Une intervention coupe la lecture; sa transcription est traitée comme la suite de l’échange, sans exiger le mot d’appel. L’IA reçoit aussi la consigne d’accepter naturellement l’interruption, de répondre au nouveau propos et de tenir compte des corrections sans reprendre sa réponse coupée. Whisper reçoit « MaximeGPT » comme indice d’orthographe. Si un segment incertain contient autre chose que le mot d’appel seul, le bot demande de répéter au lieu de répondre à une phrase tronquée; il ne réécrit pas automatiquement le sens. La synthèse vocale suit la langue détectée pour la demande et les calculs simples utilisent un calculateur local. Les erreurs de transcription pourtant jugées fiables restent possibles. Le bot attend 1 seconde de silence et une transcription qui dépasse 20 secondes échoue sans bloquer l’écoute.
- La transcription française Whisper reçoit les graphies « MaximeGPT » et « Maxime Duquette » comme indices de noms propres; le texte reconnu, les chiffres et le sens ne sont pas corrigés automatiquement. Les mesures vocales gardent seulement la durée de capture, transcription, génération IA, synthèse, lecture et délai entre la fin de capture et le début audible. L’analyse locale du mouvement des lèvres ne retarde plus le début audio. Aucun enregistrement vocal ni texte de transcription n’est ajouté aux diagnostics.
- Les commandes vocales explicites de minuteur, rappel et message fonctionnent sans mot d’appel. Le bot conserve l’identité du locuteur et ses contrôles d’accès; les rappels et minuteurs restent privés. Il envoie un message dans le salon courant demandé ou, après aperçu et confirmation, dans le salon associé au vocal. Un MP à un autre membre exige un nom Discord exact, un aperçu privé et une confirmation; les mentions restent désactivées. Les sources d’une recherche web restent visibles par bouton, même avec les sous-titres désactivés.
- Les réponses IA ordinaires (mention, MP et vocal) n’imposent plus de plafond `max_completion_tokens` à Groq; les réponses restent invitées à être concises, mais le modèle peut développer si la demande le nécessite. Les fonctions spécialisées gardent leurs limites propres lorsqu’elles doivent produire un format ou une tâche bornés. ElevenLabs consomme séparément des crédits de synthèse vocale, pas le plafond de génération Groq. Les réponses IA préparent en parallèle mémoire, locuteur, recherche et fuseau horaire. Le modèle `openai/gpt-oss-120b` est conservé pour ne pas dégrader la compréhension.
- Le diagnostic IA mesure séparément l’envoi du premier message Discord, les messages suivants et la durée totale de livraison. Il enregistre les limites Groq par nom de variable de configuration, jamais les clés ni le texte des demandes.
- Une demande explicite pour clarifier ou reformuler un texte utilise ce même modèle avec un prompt court et un plafond de 180 tokens de réponse. Elle n’envoie que le message courant, sans anciens tours, mémoire, contexte du locuteur, recherche web ni outils de génération; elle ne déclenche pas non plus de résumé de mémoire. Aucun routeur Gemini secondaire n’est appelé, mais les vérifications de sécurité existantes restent en place. Les graphiques, recherches factuelles et demandes non explicites restent sur leurs parcours habituels.
- Si une demande de reformulation contient aussi des indices de recherche, le modèle `openai/gpt-oss-20b` classe seulement ces cas ambigus avec le message courant et un maximum de 48 tokens de sortie. Les catégories recherche et conversation rejoignent ensuite leurs parcours existants; une intention incertaine garde le routage local. Les demandes claires ne paient pas cet appel; les réponses principales gardent `openai/gpt-oss-120b`.
- Les graphiques français utilisent les séries officielles de la Banque mondiale pour PIB/population et de l’Insee pour mariages/PACS. Les graphiques dont la table est vérifiée sont rendus directement depuis les chiffres, sans réponse ni audit Groq superflu; si aucune table n’existe, MaximeGPT ne fabrique pas d’estimations et propose la saisie manuelle après l’échec de la recherche. Les demandes de graphique peuvent donc fonctionner sans clé IA.
- Après une recherche web générale sans contenu exploitable, ou une recherche de graphique sans tableau source, `openai/gpt-oss-20b` reçoit uniquement la requête, un diagnostic court et au plus deux titres/extraits. Il choisit `retry` avec une requête améliorée ou `stop`, avec un plafond de 24 tokens et une seule recherche supplémentaire. Les erreurs du fournisseur web (dont 429), les recherches spécialisées et les demandes de voyage n’ajoutent pas cet appel. Les extraits restent des données non fiables; aucun historique ni souvenir privé n’est transmis.
- En français, l’assistant traite « min », « mins » ou « m » après une durée comme une abréviation possible de minutes, en tenant compte du contexte et sans confondre avec « minimum ». Les demandes de table de multiplication (jusqu’à celle de 20) sont calculées localement; les équations sont reformulées en mots français avant la synthèse vocale pour éviter une lecture maladroite des symboles.

### IA & Bataille
- `@bot <message>` — chat IA (fonctionne aussi en DM)
- Les salutations collectives comme « Bonjour l’équipe » répondent au groupe. Une salutation qui mentionne plusieurs personnes reçoit une formule collective sans ping général; une salutation adressée au bot seul reste personnelle.
- Les demandes naturelles de Pokédex comme « donne-moi les infos du Pokémon Flambusard » utilisent directement PokéAPI et comprennent les alias français connus.
- Les demandes composées séparent les thèmes reconnus (heure, météo, football, transport et recherches web distinctes) ; chaque source est interrogée indépendamment. Un routeur Gemini à faible coût n’est appelé qu’en secours si le découpage local est incertain et après un accord séparé de la personne. Sans cet accord, le bot reste sur le découpage local et Groq; si Gemini ne sait pas séparer les sujets, le bot reprend son plan local ou laisse Groq répondre à la demande entière au lieu d’exiger une reformulation. `!ai gemini on|off|status|reset` gère le choix. Gemini ne reçoit que le texte de la demande actuelle, jamais les souvenirs privés ni l’historique. Groq reste le rédacteur final de ces demandes composées. La commande directe `!gemini <question>` envoie à Google Gemini un seul message utilisateur contenant la question, le nom affiché de l’auteur Discord et l’horodatage UTC; aucun souvenir, historique, ni repli Groq n’est utilisé. Pour les questions factuelles ou une recherche demandée, le bot cherche des sources web, les transmet à Gemini avec la question et affiche les liens récupérés; les questions personnelles sur l’historique ou la mémoire ne sont pas envoyées à la recherche web. Sans source exploitable, Gemini doit le signaler. `!gemini` reste textuel : il ne génère ni n’envoie d’image, car cette génération est payante. Une source en panne ne bloque pas les autres parties d’une demande composée, et les données non vérifiées restent signalées.
- Si un membre demande explicitement dans quel salon il a parlé d’un sujet, le bot cherche uniquement dans ses propres messages des salons auxquels lui et le membre ont accès, sur un maximum de 5 000 messages, sans envoyer ni conserver le contenu.
- Sur demande explicite, `@bot retrouve les 10 derniers messages` ou `@bot cherche mes messages sur « sujet »` peut afficher jusqu’à 10 textes récents ou correspondants dans le salon de la demande. La recherche couvre uniquement les salons accessibles à la personne et au bot, jusqu’à 5 000 messages. Pour un autre membre, le demandeur doit être modérateur et le membre doit approuver cette recherche publique précise en DM avant tout scan. Les résultats incluent la date et un lien; aucun texte n’est envoyé à une IA ni conservé.
- Les demandes d’information sur GTA VI, y compris ses notes, avis et critiques, d’actualité ou de recherche explicite consultent DuckDuckGo Lite, y compris en mention dans un serveur et en DM. Les notes doivent venir d’une source qui affiche explicitement un score, en distinguant critiques et joueurs. Le bouton 🔎 Sources affiche les pages vérifiées ou, si aucune ne valide la réponse, les pages consultées; la réponse ne présente pas ces dernières comme des preuves confirmées.
- Le consentement général IA tient dans un seul message paginé, avec navigation et boutons Oui/Non disponibles sur chaque page. La mémoire est expliquée dans ce consentement, mais ne s’active qu’après une commande explicite (`!ai remember`, `!ai memory auto on` ou activation admin de la mémoire collective); aucun second consentement mémoire n’est envoyé. Les autorisations Gemini restent séparées par usage.
- Les relances de recherche qui parlent explicitement « des deux », « them » ou d’un autre sujet déjà nommé reprennent la question précédente de l’utilisateur pour construire la requête; une nouvelle question indépendante ne reprend pas cet ancien sujet.
- `/image <description>` / `!image <description>` — génère une image (Cloudflare en priorité, Hugging Face en secours si configuré)
- `!ai battle <sujet>` — débat entre deux bots IA
- `!ai stop` — arrête le débat
- `!ai remember <information>` — mémoire personnelle facultative, chiffrée et cloisonnée par serveur
- `!ai memory` / `!ai forget <numéro|all>` — consulter en DM ou supprimer sa mémoire
- `!ai corrections [list|edit <numéro> <texte>|delete <numéro>]` — gérer uniquement ses corrections explicites, en privé
- En DM, les commandes personnelles et celles réservées au propriétaire sont utilisables; les commandes serveur ordinaires gardent leurs contrôles d’administration, tandis que la gestion globale du propriétaire passe uniquement par le panneau privé décrit ci-dessous. `!ai remember <information>` et « mémorise que … » ajoutent une note privée dans le contexte DM.
- Dans les conversations IA, une demande claire comme « rappelle-moi demain à 15h d’appeler le dentiste » enregistre un rappel privé; « mets dans mon agenda le 12/02/2027 à 15h rendez-vous avec Yomi » ajoute un événement privé avec un rappel la veille et un autre 10 minutes avant. Des alertes personnalisées explicites, comme « 2 heures avant et 15 minutes avant », remplacent les alertes par défaut; jusqu’à quatre alertes sont conservées et les horaires déjà passés sont signalés. Si la date manque, le bot demande seulement la date et conserve l’heure et les alertes déjà données. Si une date est passée, suggérer la prochaine occurrence sans la corriger automatiquement et demander confirmation; demander aussi l’heure manquante ou toute précision ambiguë avant d’enregistrer. Pour un engagement futur clairement daté, MaximeGPT peut proposer un rappel en privé; il n’est sauvegardé qu’après acceptation.
- En mentionnant le bot ou en DM, le propriétaire d’un rappel peut demander de l’annuler ou de le déplacer par titre, date ou en répondant juste après sa création (« décale-le à 16h »). Le bot ne modifie que son agenda privé, demande une précision si plusieurs rappels correspondent et envoie titres et dates uniquement en privé. Une confirmation privée est requise avant de supprimer un événement, de désactiver un rappel ou d’annuler un minuteur. Une confirmation de création propose deux boutons privés distincts : « Annuler l’ajout » supprime seulement un nouvel événement inchangé pendant deux minutes, tandis que « Désactiver le rappel » garde l’événement. Une notification déjà partie ou un événement modifié ne peut pas être supprimé par le bouton d’annulation. Déplacer le rappel d’un événement ne déplace pas l’événement lui-même.
- Un membre peut demander la suppression d’une réponse de MaximeGPT en y répondant, ou en mentionnant le bot pour sa dernière réponse dans le salon. Le bot vérifie que le message ciblé est sa propre réponse dans ce salon et qu’elle répond à une demande du même membre; il ne la supprime qu’après confirmation de cette personne par bouton dans les deux minutes. Il ne supprime jamais le message de l’utilisateur ni celui d’un autre membre.
- Une demande adressée au bot qui commence clairement par « mentionne » ou « ping » utilise un chemin local sans appel IA. Seuls les membres explicitement tagués dans cette demande peuvent être pingés (maximum cinq); le bot exclut l’auteur et lui-même et n’autorise jamais `@everyone`, `@here` ni les rôles.
- Tous les membres peuvent demander un seul MP à un membre de leur serveur avec `!dm @membre <message>` ou « @bot dis à @membre … ». Le bot envoie d’abord un aperçu privé au demandeur, attend son clic de confirmation, indique son nom dans le message envoyé et n’active aucune mention. Les demandes expirent après deux minutes; les MP fermés n’entraînent jamais de publication dans le serveur.
- Lorsqu’on lui demande ce qu’il pense du « bot Discord » ou de MaximeGPT, MaximeGPT comprend qu’on parle de lui sauf si un autre bot est clairement désigné; il répond brièvement, comme une opinion honnête, sans prétendre avoir des sentiments humains.
- Le propriétaire gère jusqu’à 50 commandes personnalisées chiffrées depuis le DM avec `!custom create <nom> | <réponse>`, `!custom create-action <nom> | <action>`, `!custom edit <nom> | <réponse>`, `!custom edit-action <nom> | <action>`, `!custom list`, `!custom enable|disable <nom>` et `!custom delete <nom>`, ou depuis le panneau privé. Les actions acceptées sont limitées à `minesweeper | easy|medium|hard`, `connect4`, `guessnumber` et `announce | <texte fixe>`; elles n’exécutent jamais de code libre. Le Démineur, Puissance 4 et Devine un nombre réutilisent les contrôles de permissions, consentements et fonctionnalités du bot. Une annonce est publiée dans le salon d’appel uniquement après confirmation par bouton; le bot et l’auteur doivent pouvoir y écrire, l’auteur doit avoir Gérer le serveur et les mentions restent désactivées. Toute création ou modification d’action affiche un aperçu et exige une confirmation privée du propriétaire avant l’enregistrement; les noms des commandes intégrées et des radios intégrées sont réservés. Désactiver empêche l’exécution et supprimer retire immédiatement la commande.
- En DM, le propriétaire configuré peut gérer l’accueil, les messages planifiés, la langue par défaut, le préfixe, les salons du sélecteur vocal et le salon d’alertes administratives sur tout serveur où le bot est présent, même s’il n’y est pas membre ou administrateur. `!server list` affiche les serveurs de la connexion Discord, en plusieurs messages si nécessaire; chaque action actualise le serveur choisi et vérifie la présence et les permissions du bot dans le salon ciblé. Les préférences personnelles des membres restent prioritaires sur la langue du serveur. Les commandes normales des autres utilisateurs gardent leurs contrôles d’administration. Les mentions automatiques restent désactivées dans les messages planifiés/personnalisés. Quelques demandes naturelles explicites restent limitées aux intentions prises en charge.
- `!admin` ou `!panel` en DM ouvre le panneau privé du propriétaire : mémoire personnelle, commandes personnalisées texte ou action, réglages IA, questions d’amélioration, réglages serveur (dont la mémoire collective par serveur) et réponses classées. Le panneau permet de créer, modifier, activer/désactiver, lister et supprimer les commandes personnalisées. La mémoire collective activée s’applique à tout le serveur sélectionné; elle ne relit pas l’historique passé et conserve des résumés chiffrés, pas les messages exacts. La file d’amélioration combine des questions générales préparées et des sujets d’incertitude généralisés; elle ne conserve ni le message original ni l’identité du membre. Le propriétaire peut sélectionner une question, y répondre, la catégoriser et choisir une diffusion publique ou privée. Cela ajoute une réponse classée approuvée, sans entraîner automatiquement le modèle ni consulter les souvenirs privés d’autrui. Les choix Gemini ne changent que le compte du propriétaire; Gemini n’est appelé qu’avec accord explicite, et Groq reste le rédacteur final. Les réponses privées restent en DM uniquement, sans repli public si le DM échoue. Les confirmations et consentements existants sont conservés.
- `!ai server remember <information>` — mémoire commune réservée aux administrateurs
- En mentionnant le bot, `mémorise que …` ajoute une note privée pour l’auteur dans ce serveur; `mémorise pour le serveur que …` ajoute une note commune réservée aux administrateurs. Un membre ne peut pas créer un souvenir privé au sujet d’un autre membre.
- Les administrateurs peuvent activer la mémoire collective avec `!ai server memory auto on`; ses résumés n’enregistrent pas les messages bruts ni les opinions attribuées. Cette même option autorise un marqueur chiffré par auteur et serveur après une insulte légère clairement dirigée contre le bot, sans garder la phrase originale. Une excuse ou une demande d’arrêter le supprime; une critique utile ne déclenche pas de rancune. Désactiver la mémoire collective ou utiliser `!ai server forget` efface aussi ces marqueurs. `!ai server memory` envoie l’état et les notes en MP.
- Une correction factuelle explicite peut recevoir un choix privé : la garder dans la mémoire déjà activée de son auteur, ne pas la garder, ou la partager si l’auteur est administrateur et la mémoire collective est active. Les corrections personnelles restent isolées; celles partagées conservent l’auteur et le lien source et restent marquées comme non vérifiées. Citations, hypothèses, préférences, critiques seules, mentions d’un autre membre et affirmations clairement attribuées à un tiers ne déclenchent pas l’enregistrement. `!ai corrections` permet de consulter, modifier ou supprimer ses corrections en privé; les administrateurs utilisent `!ai server corrections`. Les corrections sont exclues des résumés automatiques et le changement de révision de mémoire les rend inactives après désactivation.
- Le créateur peut activer les questions privées de MaximeGPT et du persona Maxime avec `!persona learn Maxime dm on`, ou les arrêter avec `!persona learn Maxime dm off`. Elles sont non sensibles, limitées à une tous les 7 jours et les réponses ne sont retenues que dans les mémoires activées.
- Pour une question explicite sur les membres ou leurs rôles, le bot peut consulter les noms et rôles visibles du serveur; cela ne permet pas de lire ou révéler les souvenirs privés d’un autre membre.
- Lorsqu’il est mentionné, le bot répond aux piques ordinaires avec son propre caractère : humour, sarcasme, agacement ou fausse indignation peuvent convenir; une répartie vise les paroles ou le comportement, pas l’identité. Les insultes et jurons courants peuvent faire partie d’une taquinerie; quand on lui demande explicitement un clash, y compris pour répondre une seule fois à une insulte rapportée, il doit être vraiment piquant et peut employer un juron naturel, plutôt que de remplacer la vanne par un jeu de mots trop propre. Les échanges de taquinerie sans danger reçoivent une vraie réponse plutôt qu’un refus automatique; les menaces réelles et l’acharnement restent cadrés. Éviter le tiret cadratin dans les réponses décontractées. Quand une insulte isolée est confirmée comme dirigée contre lui, il répond aussi de lui-même par une répartie forte. Une insulte sexualisée rapportée sur son corps ou sa désirabilité déclenche une seule réponse de furie théâtrale; il vise la remarque, sans répéter ni valider l’attaque corporelle. Si exactement une personne est explicitement mentionnée comme source présumée, il peut la pinguer une fois dans cette réponse pour lui demander ce qu’elle a réellement dit, sur un ton théâtral; si l’auteur révèle ensuite que c’était une blague ou inventé, le bot coupe immédiatement la furie, accepte le canular avec humour et n’accuse ni ne relance la personne visée. Il ne choisit pas de cible parmi plusieurs mentions. Il traite « venge-toi » ou « insulte-le à son tour » comme une demande de répartie comique, pas comme une vraie menace. Une seule répartie, sans insulte discriminatoire, menace crédible, attaque sur l’apparence ou acharnement; si aucun détail n’est donné, il n’invente pas de faits personnels. Il calme le ton si la personne à qui il répond le demande. Une demande de ton menaçant reçoit une réponse franche et non violente, jamais une vraie menace ni des excuses craintives. Après une pique isolée classée comme dirigée contre lui, il peut mentionner le créateur dans le serveur, au plus une fois toutes les 24 heures au total; il ne le ping pas pour les menaces graves, les piques visant quelqu’un d’autre, les citations ni en DM. Les menaces crédibles et abus répétés restent modérés; une insulte isolée contre le bot ne déclenche pas automatiquement le silence.
- Pour réduire le délai et les tokens, les échanges ordinaires ne déclenchent pas l’appel séparé au classificateur de modération. Les messages avec des indices d’insulte, de menace, de harcèlement ou de réparation restent analysés; garder ces indices multilingues et tester les mots d’arrêt et les excuses.
- Pour réduire la latence des réponses IA, les lectures de mémoire, contexte du locuteur, fuseau horaire et recherche sont préparées en parallèle. Le style de réponse demande la concision sans imposer un plafond de génération à Groq pour les conversations principales.
- Les demandes IA adressées (mentions, MP, commandes IA et tours vocaux) reçoivent un identifiant aléatoire et des durées par étape dans le digest privé du propriétaire. Les traces ne contiennent ni texte, transcription, prompt, identifiant de membre ni donnée de conversation; elles expirent après 30 jours. Une panne de télémétrie ne bloque pas une réponse.
- Si un membre renvoie exactement la même demande pendant son traitement, dans le même salon et le même contexte de persona, MaximeGPT confirme qu’il l’a déjà reçue sans lancer une seconde génération ou action; le statut est ensuite actualisé. Un nouvel envoi après la fin relance le traitement. Les membres, serveurs, salons, personas et types de demande restent isolés.

### Dictionnaire
- `/define <word>` / `!define <word>` / `!dict <word>` — définition d'un mot anglais (Free Dictionary API)
- Réponse localisée selon la langue Discord (fr/es/en)

### QR Code
- `/qr text:<texte>` / `!qr <texte>` — génère un QR code en image
- `/qr image:<image>` / `!qr` + image jointe — lit un QR code depuis une image

### Echo
- `/echo user:@mention` / `!echo @mention` — répète les messages d'un utilisateur (max 8)
- `/echo` (sans argument) / `!echo stop` — arrête l'echo
- S'arrête automatiquement après 8 messages

### Pokédex
- `/pokemon <nom>` / `!pokemon <nom>` / `!dex <nom>` — fiche Pokémon complète (PokéAPI)
- Stats, types, talents, taille, poids avec couleur selon le type

### Bienvenue dynamique
- `!welcome set #salon` / `/welcome set channel:#salon` — définir le salon de bienvenue
- `!welcome msg <texte>` / `/welcome message text:<texte>` — message personnalisé (variables : `{user}` `{server}` `{count}`)
- `!welcome clear` / `/welcome clear` — remettre le message par défaut
- `!welcome status` / `/welcome status` — voir la configuration
- Message automatique (embed) quand un membre rejoint, dans la langue du serveur

### Messages planifiés
- `!schedule set HH:MM #salon <message>` / `/schedule once time:HH:MM channel:#salon message:<msg>` — planifier une fois (UTC)
- `!schedule daily HH:MM #salon <message>` / `/schedule daily ...` — planifier chaque jour
- `!schedule list` / `/schedule list` — voir les messages planifiés
- `!schedule cancel <ID>` / `/schedule cancel id:<ID>` — annuler

### Anniversaires
- Un anniversaire est enregistré une fois par identifiant Discord. Il apparaît dans la liste et les annonces d’un serveur seulement si la personne en est membre ; une personne membre de plusieurs serveurs y apparaît dans chacun. Seule la personne concernée peut supprimer son anniversaire, ce qui le retire partout. Les anniversaires historiques sont récupérés depuis les données existantes, sans parcourir l’historique des messages.

### Aide
- `!help` / `!help fr` / `!help es` — aide paginée

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._
- MaximeGPT represents Maxime in casual replies and should reflect only preferences he has explicitly supplied; do not invent personal relationships or crushes.
- Keep romantic preferences low-key: do not turn unrelated hypothetical choices into dates or make every answer about flirting.
- Mention Maxime’s preference for women only when directly asked, and answer briefly without embellishing it or applying it to unrelated decisions.
- In social or resource-allocation dilemmas, do not substitute Maxime’s romantic preferences for evaluating outcomes and fairness; reconsider the answer when a relevant counterargument changes the analysis.
- Treat hypotheticals as hypothetical unless the user clearly admits the act; interpret acknowledgements in the context of the previous reply, without assuming a confession or praising honesty.
- When the configured bot owner says he is the creator, acknowledge him directly instead of repeating the generic creator description; verify this with the configured account identity, not a display name.

## Gotchas

- L'intent **Message Content** doit être activé dans le portail développeur Discord.
- L'intent **Server Members** et **Voice** doivent aussi être activés pour le chat vocal.
- Les modules natifs (@discordjs/voice, @discordjs/opus, prism-media) sont externalisés dans esbuild — ils doivent être installés sur le serveur de déploiement.

## Itinéraires dans les conversations Discord

- Les demandes de trajet dans les mentions, MP, `!ask`/`!ia` et personas passent par le calculateur officiel Île-de-France Mobilités/PRIM, avec `IDFM_PRIM_API_KEY` et l’autorisation d’accès au calculateur générique Navitia v2.
- Le calculateur d’itinéraires est limité ici aux transports en commun franciliens. Cela ne réduit pas la couverture France/Québec des commandes d’horaires existantes.
- Le départ, l’arrivée et l’éventuelle heure d’arrivée souhaitée sont gardés en mémoire temporaire pendant cinq minutes, séparément pour chaque serveur, salon, membre et persona. Aucun historique complet ni souvenir persistant n’est envoyé à PRIM.
- Une erreur, un quota ou une réponse incohérente ne déclenche jamais un itinéraire généré librement par l’IA. Le statut théorique/temps réel dépend de la réponse officielle.
- Les trajets conversationnels utilisent le style de carte de `!metro`, avec repli textuel si les cartes sont interdites. Actualiser et Fermer sont liés au demandeur, au message et à son trajet, jamais à une recherche plus récente; le lien Source est public et ne déclenche aucun calcul.
- Les contrôles expirent avec le contexte, au maximum après cinq minutes sans prolongation par un clic. Les trajets longs sont paginés sans masquer de correspondance et sans nouvel appel au fournisseur lors d’un changement de page.
- `pnpm --filter @workspace/api-server run test:itineraries` vérifie les dialogues et contrats du calculateur; `test:transport` inclut aussi les régressions d’horaires France/Québec.

## Actions naturelles : transports, musique et jeux
- Les demandes explicites sont reconnues localement et validées par une liste fermée d’actions typées. Aucun texte de commande généré par le modèle n’est exécuté; une demande composée doit être claire et chaque étape est validée avant la première exécution. Les actions indépendantes sont ensuite exécutées dans l’ordre, avec un résultat numéroté et une nouvelle vérification d’accès pour chaque étape. Une étape incomplète ou inconnue bloque toute exécution; après une précision, l’utilisateur renvoie la demande complète pour lancer les autres étapes. Les actions qui risquent de dépendre les unes des autres sont demandées séparément. Les demandes citées, descriptives ou hypothétiques ne déclenchent aucune action.
- Les demandes de transport claires restent locales. Un triage Groq `gpt-oss-20b` de 70 tokens maximum n’est utilisé que pour une demande explicite mais ambiguë; il ne renvoie qu’une intention de la liste autorisée et peut seulement demander une précision, jamais lancer un outil. Une session de trajet n’accepte que des lieux courts reconnus ou un choix de mode explicite.
- Le navigateur d’horaires reçoit une recherche structurée (France/Québec, bus/métro/tram/train, localité et ligne éventuelles). Les itinéraires et correspondances restent confiés au calculateur officiel.
- L’audio utilise les fonctions existantes : recherche YouTube, radios configurées, pause/reprise, suivant, arrêt, file et titre courant. Les recherches YouTube sont liées au demandeur et au message, et les droits sont revérifiés avant une sélection issue d’une demande IA. « Chargement » ne signifie pas que la lecture a commencé.
- Une demande de recherche YouTube affiche des résultats sans lecture automatique ni préchargement audio; sa sélection ultérieure nécessite un salon vocal et une nouvelle vérification d’accès.
- Les morceaux IA en attente gardent leur propre autorisation jusqu’au démarrage. Les changements d’ordre ou retraits doivent utiliser les helpers de `audio-queue-access.ts`, jamais modifier les positions de `state.queue` directement : deux URL identiques peuvent appartenir à des demandes différentes. Un refus détruit le flux et passe au morceau suivant, sans message de lecture réussie.
- Les jeux disponibles par demande naturelle sont démineur, Puissance 4 solo, GeoGuessr, trivia, devine le nombre et devine le logo. Les paramètres restent ceux des jeux existants. Les fonctions compatibles fonctionnent aussi en MP; l’audio nécessite un serveur et, pour le modifier, un salon vocal autorisé.
- Un paramètre manquant peut être donné en répondant au message de précision sous deux minutes. Ce contexte est temporaire et séparé par serveur, salon, membre et persona; une simple phrase dans le salon ne vaut pas réponse à la question.
- `pnpm --filter @workspace/api-server run test:ai-actions` vérifie les intentions, les traitements simulés et la révocation des droits dans les menus, sans lancer de son ou de partie sur Discord.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
