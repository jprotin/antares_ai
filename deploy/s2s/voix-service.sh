#!/usr/bin/env bash
# Voix à la demande (ADR 0018) : couper le moteur vocal (antares-s2s) pour libérer la
# mémoire (environ 6 Go de mémoire vive et 6 Go de mémoire graphique), puis le relancer.
#
#   sudo ./voix-service.sh install     service systemd de l'hôte (une fois)
#   sudo ./voix-service.sh uninstall   le retirer
#   ./voix-service.sh off | on         couper ou relancer la voix (comme les Réglages)
#   ./voix-service.sh status           état voulu, état appliqué, conteneur
#   ./voix-service.sh sync             appliquer l'état voulu (appelé par systemd)
#
# Les Réglages de l'interface écrivent l'état voulu (« on » ou « off ») dans
# state/voice, via le routeur, qui n'a aucun accès à Docker. Le service systemd
# (antares-voix.path) surveille ce fichier et lance `sync`, sous l'utilisateur qui l'a
# installé (membre du groupe docker) : docker compose stop ou up -d --no-deps s2s. Le
# même `sync` s'exécute au démarrage du poste.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly SCRIPT_DIR
readonly STATE_DIR="${SCRIPT_DIR}/state"
readonly WANTED_FILE="${STATE_DIR}/voice"
readonly APPLIED_FILE="${STATE_DIR}/voice.applied"
readonly UNIT_DIR=/etc/systemd/system
readonly UNIT=antares-voix
readonly CONTAINER=antares-s2s

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() {
  printf '\033[1;31mERREUR :\033[0m %s\n' "$*" >&2
  exit 1
}

# État voulu : « on » par défaut, toute autre valeur que « off » vaut « on »
wanted() {
  local value
  value="$(head -c 8 "${WANTED_FILE}" 2>/dev/null | tr -d '[:space:]' || true)"
  if [[ "${value}" == "off" ]]; then echo off; else echo on; fi
}

write_wanted() {
  mkdir -p "${STATE_DIR}"
  printf '%s\n' "$1" >"${STATE_DIR}/.voice.tmp"
  mv -f "${STATE_DIR}/.voice.tmp" "${WANTED_FILE}"
}

running() {
  [[ "$(docker inspect -f '{{.State.Running}}' "${CONTAINER}" 2>/dev/null || true)" == "true" ]]
}

sync_state() {
  local want
  want="$(wanted)"
  cd "${SCRIPT_DIR}"
  if [[ "${want}" == "off" ]]; then
    if running; then
      log "Voix coupée : arrêt de ${CONTAINER}"
      docker compose stop s2s
    fi
  elif ! running; then
    log "Voix relancée : démarrage de ${CONTAINER} (chargement des modèles)"
    docker compose up -d --no-deps s2s
  fi
  printf '%s %s\n' "${want}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"${APPLIED_FILE}"
}

install_units() {
  [[ "${EUID}" -eq 0 ]] || die "à lancer avec sudo : sudo $0 install"
  local user="${SUDO_USER:-}"
  [[ -n "${user}" && "${user}" != "root" ]] || die "lancer avec sudo depuis le compte qui utilise Docker"
  id -nG "${user}" | tr ' ' '\n' | grep -qx docker || die "${user} n'est pas dans le groupe docker"
  # Dossier créé par Docker en root si le routeur a démarré avant : rendu à l'utilisateur
  mkdir -p "${STATE_DIR}"
  chown "${user}:" "${STATE_DIR}"
  [[ ! -e "${APPLIED_FILE}" ]] || chown "${user}:" "${APPLIED_FILE}"
  [[ -f "${WANTED_FILE}" ]] || sudo -u "${user}" bash -c "printf 'on\n' >'${WANTED_FILE}'"

  cat >"${UNIT_DIR}/${UNIT}.service" <<EOF
[Unit]
Description=Antares : voix à la demande (applique ${WANTED_FILE})
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
User=${user}
WorkingDirectory=${SCRIPT_DIR}
ExecStart=${SCRIPT_DIR}/voix-service.sh sync

[Install]
WantedBy=multi-user.target
EOF
  cat >"${UNIT_DIR}/${UNIT}.path" <<EOF
[Unit]
Description=Antares : surveille l'état voulu de la voix

[Path]
PathChanged=${WANTED_FILE}
Unit=${UNIT}.service

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now "${UNIT}.path" >/dev/null
  systemctl enable "${UNIT}.service" >/dev/null
  systemctl start "${UNIT}.service"
  log "Installé : la voix se coupe et se relance depuis les Réglages"
}

uninstall_units() {
  [[ "${EUID}" -eq 0 ]] || die "à lancer avec sudo : sudo $0 uninstall"
  systemctl disable --now "${UNIT}.path" "${UNIT}.service" >/dev/null 2>&1 || true
  rm -f "${UNIT_DIR}/${UNIT}.path" "${UNIT_DIR}/${UNIT}.service"
  systemctl daemon-reload
  log "Service retiré (la voix reste dans son état actuel)"
}

status() {
  local container=arrêté
  running && container="en marche"
  printf 'Voulu    : %s\n' "$(wanted)"
  printf 'Appliqué : %s\n' "$(cat "${APPLIED_FILE}" 2>/dev/null || echo 'jamais (service non installé ?)')"
  printf 'Moteur   : %s\n' "${container}"
  printf 'Service  : %s\n' "$(systemctl is-active "${UNIT}.path" 2>/dev/null || true)"
}

case "${1:-}" in
  install) install_units ;;
  uninstall) uninstall_units ;;
  on | off)
    write_wanted "$1"
    log "Voix « $1 » demandée"
    systemctl is-active --quiet "${UNIT}.path" 2>/dev/null || sync_state
    ;;
  status) status ;;
  sync) sync_state ;;
  *) die "usage : $0 install | uninstall | on | off | status | sync" ;;
esac
