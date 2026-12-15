# Journal des modifications

Format inspiré de [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/).

## [Non publié]

### Ajouté

- Voix à la demande (ADR 0018) : Réglages → Voix coupe le moteur vocal pour libérer
  environ 6 Go de mémoire vive et 6 Go de mémoire graphique, et le relance ; appel
  désactivé tant que la voix est coupée, écrit toujours disponible. Le routeur écrit
  l'état voulu dans `state/voice`, un service systemd de l'hôte l'applique
  (`sudo ./voix-service.sh install`) : aucun conteneur n'accède à Docker.
- Schémas des réponses (ADR 0017) : quand la question demande un schéma, le modèle le
  décrit en JSON (bloc ```schema : étapes, décisions, données, acteurs, systèmes,
  groupes) et l'interface le dessine avec Cytoscape.js 3.33.1 et la disposition ELK,
  aux couleurs du thème ; plein écran avec zoom, export PNG, données à la demande ;
  JSON réparé sans modèle quand c'est sûr, sinon montré tel quel. Bibliothèques
  chargées seulement à l'affichage d'un schéma ; CSP inchangée.
- Présidentielle 2027 (ADR 0016) : page à quatre sous-pages (Candidats, Assistant, Quiz,
  Méthode) ; fiches relues et publiées dans un dépôt de données séparé
  (`PRESIDENTIELLE_DATA`, jeu fictif par défaut) par l'outil `presidentielle.sh` ;
  assistant qui ne montre que des citations relues, sur `gemma4:e4b` seulement, en
  attente pendant un appel vocal ; quiz dynamique et rapport calculés dans le
  navigateur (règle 9 de l'ADR 0016 : banque de propositions générales, 40 tirées au
  sort à chaque nouveau tirage, 4 par thème présentées thème par thème avec un bandeau
  et des transitions animées, explication et exemples concrets sous chaque proposition,
  échelle d'accord, propositions tirables
  seulement si au moins 2 candidats sont « pour » et 1 « contre », aucun nom ni chiffre,
  relecture « devinette » par le modèle local, gel de la banque ; pourcentage de
  proximité à partir de 5 propositions, « position connue sur N propositions » en
  dessous ; rapport en trois niveaux : classement global, blocs par thème, détail en
  accordéon ; « 10 propositions de plus » prolonge le tirage) ; votes
  réels à l'Assemblée et surveillance quotidienne des sites des candidats ;
  entre-deux-tours réduit aux deux qualifiés et archive automatique le 3 mai 2027
  (corrections journalisées seulement) ; onglet « Évolution » de chaque fiche (versions
  figées dans `historique/`, lignée des programmes par `source ajouter --remplace`,
  comparaison mot pour mot des textes versionnés dans `textes/`) ; mesures visibles
  avant la publication de la banque du quiz (thèmes déduits des mesures) ; thèmes des
  fiches hors quiz « Culture, sport et vie associative » et « Famille et solidarités »
  (fiche, assistant, évolution ; jamais dans le quiz) ; débit limité
  par compte du partage. Guide : `docs/runbooks/presidentielle-exploitation.md`.
- Ossature à menu et pages (ADR 0015) : menu accordéon à gauche (shadcn Sidebar,
  repliable, tiroir sur mobile) avec Accueil, Conversation, Répétition, Actualités et
  Réglages en pied ; une adresse par page (`#/reglages/agents`) ; tableau de bord
  d'accueil (météo, assistant, top 5 du jour et de la semaine, idées, dernière
  répétition) ; l'appel continue d'une page à l'autre. Les icônes de la barre du haut
  (Répétition, Veille, Réglages) sont remplacées par le menu.
- Veille IA et météo (ADR 0013) : service `antares-tasks` qui lit des flux RSS et Atom à
  8 h, 13 h et 18 h, fait résumer les nouveautés et proposer des idées par le modèle des
  Réglages, relève la météo à chaque passage ; bouton avec pastille et fenêtre plein
  écran dans l'interface web (coupée pendant un partage).
- Refonte de la veille : 46 flux tech, IA, cloud et informatique (FR et
  EN), une vingtaine d'articles filtrables par catégorie, source et langue, votes
  « J'aime / Je n'aime pas » qui orientent les passages suivants, six idées pour Antares
  avec « Intéressé / Pas intéressé », prompt pour Claude Code en fenêtre avec copie en un
  clic, grande météo illustrée (SVG embarqués). Votes et prompts dans `veille.db` du
  routeur ; volume `antares-tasks-data` externe, créé par `install.sh`.
- Veille, suite : 65 flux dont les brèves de Korben, sources ajoutées, désactivées ou
  privilégiées depuis l'interface, une trentaine d'articles à la une avec une part
  garantie par catégorie, onglet « Tous les articles » (non retenus, votables), fiche
  d'article avec traduction en français et lien vers l'original, navigation entre
  passages ou toute la journée, bouton « Nouveau passage », fenêtre
  « Statistiques » (goûts, choix de l'IA, taux d'accord, articles ratés). Pendant un
  partage ngrok : veille lisible par les invités, modifiable par le propriétaire
  (`SHARE_OWNER_EMAIL`).
- Journal de la veille (ADR 0014) : l'avatar parle de la veille du jour quand on l'interroge
  (sans lire les articles : il raconte, donne son avis et demande le vôtre) et présente
  un journal à la voix depuis une mini-fenêtre en haut à gauche de la Veille, ou sur
  « fais-moi le journal » : météo, 5 sujets avec échange, idées, conclusion ; sujet en
  cours marqué « À l'antenne ».
- `FEATURES.md` (fonctionnalités et backlog d'Antares) et `deploy/s2s/.env.example`.

### Modifié

- Interface web réécrite en Vite + React + shadcn/ui + TypeScript (`web/`), servie sur
  127.0.0.1:8765 à l'identique de l'ancienne ; retour arrière par
  `deploy/s2s/ui.sh legacy` (ADR 0012).

### Retiré

- Présidentielle 2027 : quiz à grille fixe (20 questions à options, `quiz/grille.yaml`
  et `quiz/rattachements.yaml`, commande `rattacher`), remplacé à la demande de
  l'utilisateur par le quiz dynamique (`quiz/banque.yaml`, `quiz/positions.yaml`,
  commandes `position` et `banque`). Les anciens fichiers ne sont plus lus : seuls, ils
  sont signalés « grille ancien format, remplacée par la banque » ; les réponses
  gardées dans les navigateurs à l'ancien format sont écartées.
- Ancienne interface `frontend/` et son retour arrière (`ui.sh legacy`,
  `compose.legacy-ui.yaml`, image nginx de repli tirée par `install.sh`) ; elle reste dans
  l'historique git. Les tests ne visent plus que `web/` (plus d'`ANTARES_UI`) ; les
  vecteurs dorés relevés sur l'ancienne interface restent la référence des tests
  unitaires. Code mort retiré de `web/` : composants shadcn inutilisés, icônes et règles
  CSS de l'ancienne barre du haut.

### Sécurité

- La page ne peut plus être intégrée dans un site tiers (`frame-ancestors 'none'`,
  `X-Frame-Options DENY`) ; CSP complétée (`base-uri`, `object-src`, `form-action`).

### Corrigé

- Conversation pendant un appel, en vrai : le correctif précédent ne suffisait pas, le
  moteur vocal retire le Markdown et les retours à la ligne de la transcription avant
  de l'envoyer. Le routeur garde désormais le texte écrit par le modèle (sans les blocs
  de code) dans `/api/turn/last`, et l'interface l'affiche à la place de la
  transcription quand la réponse a été dite en entier ; coupée par l'utilisateur, la
  réponse garde sa transcription (rien d'affiché qui n'ait été dit).
- Routeur : les bascules d'un LiteLLM sont coupées (`disable_fallbacks`) ; le hub
  avv-local-hub redirigeait un modèle local en échec vers Claude sans qu'antares le voie.
- Interface : DOMPurify 3.4.16 -> 3.5.1 (avis de sécurité, options non utilisées ici).
- Conversation pendant un appel : les réponses s'affichaient en texte brut (`**`, `#`,
  tableaux) quand le modèle écrit du Markdown malgré la consigne orale (Qwen4). Elles
  passent désormais par le même rendu que l'écrit ; la voix, elle, ne lit toujours pas
  les symboles. Références des sources toujours réservées à l'écrit.
- Veille : une conversation écrite était prise pour un appel vocal ; le passage manuel
  était refusé (« Appel vocal en cours ») et le passage programmé reporté jusqu'à 15 min.
  Seuls les tours vocaux comptent désormais (`voice_at` de `/api/turn/last`).
- Veille avec un petit modèle (Luciole) : le passage échouait (« réponse du modèle
  illisible ») parce que le modèle recopiait le schéma JSON du prompt. Le prompt montre
  désormais un exemple de réponse ; le schéma des idées est imposé à la génération
  quand le fournisseur le permet (repli en simple JSON sinon) ; une réponse rejetée est
  gardée au journal ; débris de JSON retirés des phrases.
- Liste des modèles : les modèles Claude d'un fournisseur LiteLLM (proxy du pont
  Claude) n'apparaissent plus en double quand le service Claude est actif, ne sont
  jamais « locaux » (indisponibles pendant un partage, jamais choisis comme repli ni
  pour un usage local seulement) ; les modèles qui ne conversent pas (embeddings comme
  `bge-m3`) sont écartés d'après le `mode` de LiteLLM, ou au nom à défaut.
- Flash du thème clair au chargement ; contextes WebGL non libérés au changement
  d'avatar ; erreurs d'API non affichées dans les fenêtres de gestion.
