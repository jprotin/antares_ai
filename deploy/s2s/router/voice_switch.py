"""Voix à la demande (ADR 0018) : couper le moteur vocal (s2s) pour libérer la mémoire,
puis le relancer, depuis les Réglages.

Le routeur n'a aucun accès à Docker : il écrit seulement l'état voulu (« on » ou « off »)
dans `STATE_DIR/voice`, un dossier de l'hôte monté ici. Sur l'hôte, un service systemd
(voix-service.sh install) surveille ce fichier, arrête ou démarre le conteneur
antares-s2s, puis écrit `STATE_DIR/voice.applied`. L'état réel vient d'une sonde HTTP du
moteur : il répond dès que ses modèles sont chargés.

États exposés : on (voix prête), starting (relance demandée, modèles en chargement),
stopping (arrêt demandé, pas encore fait), off (coupée). `service` : faux si l'hôte n'a
jamais appliqué d'état (service systemd non installé).
"""

import os
import time
from pathlib import Path

import httpx

STATE_DIR = Path(os.environ.get("VOICE_STATE_DIR", "/state"))
S2S_URL = os.environ.get("S2S_URL", "http://s2s:8765")
WANTED = ("on", "off")
# Sonde gardée quelques secondes : /api/net est relevé par chaque onglet ouvert
PROBE_TTL_S = 3.0
PROBE_TIMEOUT_S = 1.5

_probe: dict = {"at": 0.0, "running": False}


def wanted_path() -> Path:
    return STATE_DIR / "voice"


def applied_path() -> Path:
    return STATE_DIR / "voice.applied"


def wanted() -> str:
    """État voulu ; « on » par défaut (fichier absent ou illisible)."""
    try:
        value = wanted_path().read_text(encoding="utf-8").strip()
    except OSError:
        return "on"
    return value if value in WANTED else "on"


def set_wanted(value: str) -> None:
    if value not in WANTED:
        raise ValueError(f"état de la voix inconnu : {value!r}")
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    # Écriture atomique : le service de l'hôte ne lit jamais un fichier à moitié écrit
    tmp = STATE_DIR / ".voice.tmp"
    tmp.write_text(f"{value}\n", encoding="utf-8")
    tmp.replace(wanted_path())
    _probe["at"] = 0.0


def service_installed() -> bool:
    return applied_path().exists()


async def running(client: httpx.AsyncClient | None = None) -> bool:
    """Le moteur vocal répond-il ? Toute réponse HTTP compte (même 404)."""
    now = time.monotonic()
    if now - _probe["at"] < PROBE_TTL_S:
        return bool(_probe["running"])
    try:
        if client is None:
            async with httpx.AsyncClient() as own:
                await own.get(S2S_URL, timeout=PROBE_TIMEOUT_S)
        else:
            await client.get(S2S_URL, timeout=PROBE_TIMEOUT_S)
        alive = True
    except httpx.HTTPError:
        alive = False
    _probe.update(at=now, running=alive)
    return alive


def combine(want: str, alive: bool) -> str:
    if want == "on":
        return "on" if alive else "starting"
    return "stopping" if alive else "off"


async def state(client: httpx.AsyncClient | None = None) -> dict:
    want = wanted()
    return {
        "state": combine(want, await running(client)),
        "wanted": want,
        "service": service_installed(),
    }
