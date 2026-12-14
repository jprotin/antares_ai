#!/usr/bin/env bash
# Installation one-shot du moteur speech-to-speech local d'antares_ai.
#
#   ./install.sh            (seule étape nécessitant Internet : image + modèles)
#
# Étapes : prérequis (stack ai-to-boost) -> build -> préchargement des modèles (voix et
# RAG intégré) -> démarrage hors ligne -> vérification de l'isolation réseau.
# Idempotent : relançable sans effet de bord.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly SCRIPT_DIR
readonly AI_TO_BOOST_ENV="${AI_TO_BOOST_ENV:-/datadisk/ai-projects/ai-to-boost/.env}"
readonly ENV_FILE="${SCRIPT_DIR}/.env"
readonly READY_TIMEOUT_S=1800

cd "${SCRIPT_DIR}"

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() {
  printf '\033[1;31mERREUR :\033[0m %s\n' "$*" >&2
  exit 1
}

check_prerequisites() {
  log "Vérification des prérequis"
  command -v docker >/dev/null || die "docker introuvable"
  docker compose version >/dev/null 2>&1 || die "plugin docker compose introuvable"
  command -v curl >/dev/null || die "curl introuvable"
  docker info 2>/dev/null | grep -q nvidia || die "runtime NVIDIA absent de Docker (nvidia-container-toolkit)"
  docker network inspect ai-assistant-net >/dev/null 2>&1 ||
    die "réseau ai-assistant-net absent : démarrer la stack ai-to-boost d'abord"
  [[ "$(docker inspect -f '{{.State.Running}}' ollama 2>/dev/null)" == "true" ]] ||
    die "conteneur ollama arrêté : démarrer la stack ai-to-boost d'abord"
}

# Jetons recopiés depuis ai-to-boost, tous optionnels :
#   BRIDGE_TOKEN    -> CLAUDE_BRIDGE_TOKEN : modèles Claude dans l'interface
#   RAG_WRITE_TOKEN -> RAG_WRITE_TOKEN     : indexation des fiches de connaissance
ensure_tokens() {
  local source target token lines=""
  for pair in BRIDGE_TOKEN:CLAUDE_BRIDGE_TOKEN RAG_WRITE_TOKEN:RAG_WRITE_TOKEN; do
    source="${pair%%:*}"
    target="${pair##*:}"
    token="$(grep -E "^${source}=" "${AI_TO_BOOST_ENV}" 2>/dev/null | cut -d= -f2- || true)"
    if [[ -z "${token}" ]]; then
      log "${source} absent d'ai-to-boost : fonction correspondante désactivée"
      continue
    fi
    lines+="${target}=${token}"$'\n'
    log "${source} recopié dans .env"
  done
  # Jeton ngrok (partage, cf. share.sh) : saisi par l'utilisateur, conservé tel quel
  token="$(grep -E "^NGROK_AUTHTOKEN=" "${ENV_FILE}" 2>/dev/null | cut -d= -f2- || true)"
  [[ -n "${token}" ]] && lines+="NGROK_AUTHTOKEN=${token}"$'\n'
  # Secret de SearXNG (recherche web) : conservé d'une installation à l'autre
  token="$(grep -E "^SEARXNG_SECRET=" "${ENV_FILE}" 2>/dev/null | cut -d= -f2- || true)"
  if [[ -z "${token}" ]]; then
    token="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    log "SEARXNG_SECRET généré"
  fi
  lines+="SEARXNG_SECRET=${token}"$'\n'
  # Jeton d'écriture du RAG intégré : conservé d'une installation à l'autre
  token="$(grep -E "^RAG_INTEGRATED_TOKEN=" "${ENV_FILE}" 2>/dev/null | cut -d= -f2- || true)"
  if [[ -z "${token}" ]]; then
    token="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    log "RAG_INTEGRATED_TOKEN généré"
  fi
  lines+="RAG_INTEGRATED_TOKEN=${token}"$'\n'
  # RAG intégré démarré avec la pile si le RAG d'ai-to-boost est absent ; un choix déjà
  # posé dans .env est conservé
  token="$(grep -E "^COMPOSE_PROFILES=" "${ENV_FILE}" 2>/dev/null | cut -d= -f2- || true)"
  if [[ -z "${token}" ]] &&
    [[ "$(docker inspect -f '{{.State.Running}}' rag 2>/dev/null)" != "true" ]]; then
    token=rag-integre
    log "RAG d'ai-to-boost absent : RAG intégré activé (COMPOSE_PROFILES=rag-integre)"
  fi
  [[ -n "${token}" ]] && lines+="COMPOSE_PROFILES=${token}"$'\n'
  # Interface choisie par ./ui.sh (retour à l'ancienne) : conservée telle quelle
  token="$(grep -E "^COMPOSE_FILE=" "${ENV_FILE}" 2>/dev/null | cut -d= -f2- || true)"
  if [[ -n "${token}" ]]; then
    lines+="COMPOSE_FILE=${token}"$'\n'
    log "Interface choisie par ui.sh conservée (COMPOSE_FILE=${token})"
  fi
  (
    umask 077
    printf '%s' "${lines}" >"${ENV_FILE}"
  )
}

# Base des veilles (antares-tasks) : volume externe à Compose, créé ici s'il manque
# (jamais supprimé par « docker compose down -v »)
ensure_volumes() {
  docker volume inspect antares-tasks-data >/dev/null 2>&1 || {
    docker volume create antares-tasks-data >/dev/null
    log "Volume antares-tasks-data créé"
  }
}

wait_healthy() {
  local container="$1" elapsed=0 state
  while ((elapsed < READY_TIMEOUT_S)); do
    state="$(docker inspect -f '{{.State.Health.Status}}' "${container}" 2>/dev/null || echo absent)"
    case "${state}" in
      healthy) return 0 ;;
      unhealthy)
        docker logs --tail 50 "${container}" >&2
        die "${container} en échec"
        ;;
    esac
    sleep 10
    elapsed=$((elapsed + 10))
  done
  docker logs --tail 50 "${container}" >&2
  die "${container} pas prêt après ${READY_TIMEOUT_S} s"
}

warmup_models() {
  log "Préchargement des modèles (premier lancement : plusieurs minutes)"
  # Libère la VRAM : le moteur en place et le préchargement ne tiennent pas ensemble
  docker compose stop s2s >/dev/null 2>&1 || true
  docker compose --profile warmup rm -sf warmup >/dev/null
  docker compose --profile warmup up -d warmup
  local container
  container="$(docker compose --profile warmup ps -q warmup)"
  wait_healthy "${container}"
  docker compose --profile warmup rm -sf warmup >/dev/null
}

# Modèle d'embeddings du RAG intégré (~520 Mo), préchargé même si le profil n'est pas
# actif : passer au RAG intégré ne demande ensuite plus Internet
warmup_rag() {
  log "Préchargement du modèle d'embeddings (RAG intégré)"
  docker compose --profile rag-warmup run --rm rag-warmup >/dev/null
}

main() {
  check_prerequisites
  ensure_tokens
  ensure_volumes
  log "Construction des images (dont l'interface : npm, en ligne)"
  # Empreinte de web/ : ./ui.sh new reconnaît une image à jour
  ANTARES_WEB_REV="$(git -C "${SCRIPT_DIR}" rev-parse HEAD:web 2>/dev/null || echo inconnu)"
  ANTARES_COMMIT="$(git -C "${SCRIPT_DIR}" rev-parse --short HEAD 2>/dev/null || echo dev)"
  export ANTARES_WEB_REV ANTARES_COMMIT
  docker compose --profile rag-integre build ||
    die "construction impossible (registre npm ou Docker Hub injoignable ?) : relancer ./install.sh une fois en ligne"
  warmup_models
  warmup_rag
  # Dossier de la voix à la demande (ADR 0018) : créé ici, sinon Docker le crée en root
  mkdir -p "${SCRIPT_DIR}/state"
  log "Démarrage hors ligne"
  docker compose up -d --remove-orphans
  wait_healthy antares-s2s
  "${SCRIPT_DIR}/check-local.sh"
  log "Prêt : ouvrir http://127.0.0.1:8765"
  systemctl is-active --quiet antares-voix.path 2>/dev/null ||
    log "Pour couper la voix depuis les Réglages : sudo ./voix-service.sh install (une fois)"
}

main "$@"
