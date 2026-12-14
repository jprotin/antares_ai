# 0018 — Voix à la demande : couper le moteur vocal depuis les Réglages

- **Status** : accepted
- **Date** : 2026-12-15
- **Auteur(s)** : jprotin
- **Tags** : voix, mémoire, sécurité, hôte

> **En bref** — Les Réglages coupent ou relancent la voix (conteneur `antares-s2s`)
> pour libérer environ 6 Go de mémoire vive et 6 Go de mémoire graphique quand on ne
> travaille qu'à l'écrit. Le routeur écrit seulement l'état voulu dans un fichier ; un
> service systemd de l'hôte l'applique. Aucun conteneur n'a accès à Docker.

## Contexte

Le moteur vocal (Parakeet TDT en bf16, Qwen3-TTS 1.7B Q8_0) occupe 5,7 Go de mémoire
graphique et 6,3 Go de mémoire vive sur un poste de 12 Go de mémoire graphique, partagé
avec Ollama et d'autres modèles (Qwen4-35B). L'utilisateur veut pouvoir ne travailler
qu'à l'écrit, sans voix, et la relancer quand il veut, depuis l'interface. Les pistes
d'optimisation de la voix elle-même gagnent peu (Parakeet déjà en bf16 ; Qwen3-TTS en
Q4_K_M : environ 1 Go, avec un risque sur la qualité de la voix).

Arrêter et démarrer un conteneur depuis un autre conteneur demande normalement le socket
Docker, c'est-à-dire les droits d'administration de l'hôte : contraire à l'audit de
sécurité de novembre 2026.

## Options envisagées

| Option                         | En une phrase                                         | Avantage                     | Inconvénient                                       |
| ------------------------------ | ----------------------------------------------------- | ---------------------------- | -------------------------------------------------- |
| 1. Fichier d'état + systemd    | Le routeur écrit « on/off », un service hôte applique | Aucun accès Docker en dedans | Installation d'un service sur l'hôte (sudo)        |
| 2. Socket Docker au routeur    | Le routeur pilote Docker lui-même                     | Rien à installer sur l'hôte  | Routeur = administrateur de l'hôte                 |
| 3. Proxy du socket filtré      | docker-socket-proxy limité à start/stop               | Moins exposé que l'option 2  | Filtre par conteneur difficile, un service de plus |
| 4. Décharger les modèles à vif | Le moteur libère ses modèles sans s'arrêter           | Pas de conteneur à arrêter   | Non prévu par speech-to-speech 1.0.0               |

## Décision

**Option 1.**

- Routeur (`router/voice_switch.py`) : `PUT /api/voice {on}` écrit `on` ou `off` dans
  `deploy/s2s/state/voice` (monté en `/state`, écriture atomique) ; `GET /api/voice` et
  le champ `voice` de `/api/net` donnent l'état : `on`, `starting` (relance demandée,
  modèles en chargement), `stopping`, `off`. L'état réel vient d'une sonde HTTP du
  moteur (toute réponse compte ; gardée 3 s). Refus pendant un appel vocal (409) et pour
  un invité du partage (403), comme les autres écritures.
- Hôte (`voix-service.sh`) : `sudo ./voix-service.sh install` pose `antares-voix.path`
  (surveille le fichier) et `antares-voix.service` (oneshot, aussi au démarrage du
  poste), exécutés sous le compte qui l'installe (groupe docker) :
  `docker compose stop s2s` ou `docker compose up -d --no-deps s2s`, puis
  `state/voice.applied`. Le fichier ne peut contenir que `on` ou `off` : toute autre
  valeur vaut `on`, rien n'est exécuté à partir de son contenu.
- Interface : section « Voix » des Réglages (appliquée tout de suite, état relevé toutes
  les 2 s pendant un changement) ; voix coupée ou en démarrage, le bouton Appeler est
  désactivé et le moteur d'appel refuse de démarrer (journal de la veille et répétition
  compris), avec un message ; l'écrit reste disponible. Service non installé : signalé
  dans les Réglages.

## Conséquences

### Positives

- Environ 6 Go de mémoire vive et 6 Go de mémoire graphique rendus à la demande.
- Aucun conteneur ne reçoit le socket Docker ; le routeur ne fait qu'écrire un mot.

### Négatives / Coûts

- Une installation avec sudo, une fois par poste (ajoutée à `install.sh` en indication).
- Relance de la voix en environ une minute (chargement des modèles).
- `docker compose up -d` (sans `--no-deps`) relance la voix même coupée ; le service
  la recoupe seulement au prochain changement ou au redémarrage du poste.

### Neutres

- Le service s'exécute sous le compte de l'utilisateur, déjà membre du groupe docker :
  pas de droit nouveau.

## Plan de mise en œuvre

1. Routeur, tests (`test_voice_switch.py`).
2. Service de l'hôte (`voix-service.sh`), README.
3. Interface (Réglages, boutons Appeler, garde du moteur), tests Playwright
   (`voix.spec.ts`).
