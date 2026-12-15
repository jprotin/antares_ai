"""Routeur LLM d'antares : relaie le moteur s2s vers Ollama avec le modèle choisi dans l'interface.

- /v1/*          : relais OpenAI-compatible vers Ollama ; le champ `model` est réécrit
                   avec le modèle actif (le moteur s2s fixe le sien au démarrage).
- /api/models    : modèles de chat installés dans Ollama, avec la vitesse mesurée sur les
                   conversations relayées (la part VRAM rapportée par Ollama est fausse
                   pour les modèles à experts comme gemma4:26b).
                   S'y ajoutent les modèles Claude (`claude:*`) servis par le claude-bridge
                   d'ai-to-boost (cf. claude.py) : texte envoyé chez Anthropic.
- /api/settings  : réglages actifs {model, fallback, voice, project, agent, mode},
                   persistés dans SETTINGS_PATH. `fallback` : modèle de repli quand le
                   modèle choisi est indisponible (hors ligne, partage) ; aucun modèle
                   n'est figé dans la configuration de déploiement.
- /api/modes     : modes de conversation (cf. modes.py).
- /api/projects  : projets indexés dans le RAG d'ai-to-boost (cf. rag.py).
- /api/agents    : agents « consignes » (cf. agents.py) : liste, création, modification,
                   suppression ; /api/agents/meta : domaines et utilités proposés.
- /api/turn/last : agent, modèle, projets et sources de la dernière réponse.
- /api/chat      : conversation écrite hors appel (réponse texte en flux SSE, sans voix),
                   avec le même mode, agent et documentation que la voix.
- /api/documents : documents joints à la conversation (cf. documents.py) : envoi (corps
                   brut + en-tête X-Filename), liste, retrait.
- /api/net       : connexion Internet, recherche web en cours (cf. web.py) et partage
                   actif. Hors ligne ou pendant un partage, les modèles Claude sont
                   indisponibles.
- /api/rag/projects : projets et documents du RAG intégré (cf. ragstore.py) : dépôt
                   (corps brut + X-Filename), liste, retrait d'un document ou d'un projet.
- /api/rehearsals : répétitions de présentation (cf. rehearsal.py) : création, slides
                   (PDF), discours, questions-réponses, rapport noté, discussion du
                   rapport (note révisable), historique ;
                   /api/rehearsals/live : phase en cours (discours muet, questions du
                   public, lecture du rapport, discussion), appliquée au relais vocal.
- /api/knowledge : fiches de connaissance (cf. knowledge.py) : rédaction par le LLM,
                   fiches proches, indexation relue, obsolescence, suppression.
- /api/veille    : veilles et météo du service antares-tasks (cf. veille.py), lues en
                   lecture seule : /api/veille/latest (dernier passage, jours disponibles),
                   /api/veille?date=AAAA-MM-JJ (passages d'un jour) ; votes sur les
                   articles et idées (POST /api/veille/vote, base VOTES_DB) et prompt
                   d'une idée « Intéressé » (GET|POST /api/veille/idea/<id>/prompt,
                   cf. veille_prompt.py) ; sources ajoutées ou désactivées
                   ou privilégiées depuis l'interface (/api/veille/sources, cf.
                   veille_sources.py) ; articles non retenus du jour
                   (/api/veille/others?date=) ; passage manuel (GET|POST
                   /api/veille/run, cf. veille_runs.py) ; statistiques
                   (/api/veille/stats?days=7|30|365, cf. veille_stats.py) ;
                   traduction d'un article (GET|POST
                   /api/veille/article/<id>/translate, cf. veille_translate.py).
                   Pendant un partage : lecture pour tous, écriture pour le
                   propriétaire (SHARE_OWNER_EMAIL) et l'accès local seulement
                   (cf. veille_access.py, GET /api/veille/access).
                   L'avatar connaît la veille (questions sur l'actualité, les idées,
                   la météo) et présente le journal : /api/veille/journal (GET état,
                   PUT lancement, DELETE arrêt), phase appliquée au relais vocal
                   (cf. veille_journal.py).
- /api/presidentielle : base « Présidentielle 2027 » en lecture seule (fiches, thèmes,
                   journal), /meta (partage, appel en cours, modèle de l'assistant,
                   cible, erreurs de fichiers pour le propriétaire) et /quiz (axes,
                   propositions tirables, positions) ; extraction pour l'outil de saisie
                   (POST /api/presidentielle/extraire, accès local seulement) ;
                   cf. presidentielle_api.py.
- /healthz       : sonde de santé.
"""

import asyncio
import json
import logging
import os
import sqlite3
import sys
import time
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from pathlib import Path

import httpx
import uvicorn
from urllib.parse import unquote

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

import agents
import claude
import connections
import documents
import knowledge
import mcp
import modes
import presidentielle_api
import presidentielle_common
import presidentielle_index
import providers
import rag
import ragstore
import rehearsal
import veille
import veille_prompt
import veille_runs
import veille_stats
import veille_translate
import veille_access
import veille_journal
import veille_sources
import veille_votes
import visuals
import voice_switch
import voicecode
import voices
import web
import write_guard

SETTINGS_PATH = Path(os.environ.get("SETTINGS_PATH", "/data/settings.json"))
# Partage en cours (tunnel ngrok, cf. share.sh) : fichier posé le temps du partage.
# Claude (abonnement de l'utilisateur) et l'écriture dans le RAG sont alors bloqués.
SHARING_FLAG = SETTINGS_PATH.with_name("sharing")
# Vitesses mesurées par modèle : {"model": {"ttft": s, "speed": tokens/s}}
OBSERVED_PATH = SETTINGS_PATH.with_name("observed.json")
# Base des veilles, écrite par le service antares-tasks, lue ici seulement
VEILLE_DB = Path(os.environ.get("TASKS_DB", str(SETTINGS_PATH.with_name("tasks.db"))))
# Votes de la veille et prompts des idées : base du routeur (lue par antares-tasks)
VOTES_DB = Path(os.environ.get("VOTES_DB", str(SETTINGS_PATH.with_name("veille.db"))))
# Réglages des tâches (catégories, idea_prompt) et fonctionnalités, en lecture seule
TASKS_CONFIG = Path(os.environ.get("TASKS_CONFIG", "/tasks/tasks.yaml"))
FEATURES_PATH = Path(os.environ.get("FEATURES_PATH", "/features/FEATURES.md"))
# Dépôt monté en lecture seule (préfixes de la carte du projet) : les fichiers cités
# dans le prompt d'une idée doivent y exister
REPO_ROOT = Path(os.environ.get("REPO_ROOT", "/repo"))
# Code de collecte d'antares-tasks (lecture d'essai des sources ajoutées, cf.
# veille_sources.py) : mêmes contrôles d'adresse que la veille
TASKS_CODE = os.environ.get("TASKS_CODE", "/repo/deploy/s2s/tasks")
if TASKS_CODE not in sys.path:
    sys.path.append(TASKS_CODE)
SMOOTHING = 0.3
VOICES_CATALOG = Path(os.environ.get("VOICES_CATALOG", "/voices/voices.json"))
# Voix personnelles (hors git), cf. voices.py
VOICES_LOCAL = Path(
    os.environ.get("VOICES_LOCAL", str(VOICES_CATALOG.parent / "perso" / "voices.json"))
)
PORT = int(os.environ.get("PORT", "11434"))

logging.basicConfig(
    level=logging.INFO, format="%(asctime)s - router - %(levelname)s - %(message)s"
)
logger = logging.getLogger("router")

app = FastAPI(title="antares llm-router", docs_url=None, redoc_url=None)
# Écritures sur /api/ : origine locale ou du partage, en-tête X-Antares (cf. write_guard.py)
app.add_middleware(write_guard.WriteGuard)


class Settings(BaseModel):
    # Modèle choisi ("" : modèle de repli)
    model: str = ""
    voice: str
    # Modèle de repli, hors Claude ("" : premier modèle disponible, local d'abord)
    fallback: str = ""
    # Projet dont la documentation est ajoutée à chaque question ("" : aucun)
    project: str = ""
    # Agent appliqué à tout l'appel ("" : aucun, sauf agent cité dans la question)
    agent: str = ""
    # Manière de répondre (ton, structure) ; cf. modes.py
    mode: str = modes.DEFAULT
    # Documents joints à la conversation en cours (identifiants, cf. documents.py)
    documents: list[str] = []


class SettingsUpdate(BaseModel):
    model: str | None = None
    fallback: str | None = None
    voice: str | None = None
    project: str | None = None
    agent: str | None = None
    mode: str | None = None


def voice_catalog() -> dict:
    return voices.load(VOICES_CATALOG, VOICES_LOCAL)


def load_settings() -> Settings:
    defaults = Settings(voice=voice_catalog()["default"])
    if not SETTINGS_PATH.exists():
        return defaults
    stored = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
    settings = defaults.model_copy(
        update={k: v for k, v in stored.items() if k in Settings.model_fields}
    )
    # Réglages antérieurs aux fournisseurs : « gemma4:e4b » -> « ollama/gemma4:e4b »
    settings.model = providers.normalize(settings.model)
    settings.fallback = providers.normalize(settings.fallback)
    return settings


def save_settings(settings: Settings) -> None:
    SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS_PATH.with_suffix(".tmp")
    tmp.write_text(settings.model_dump_json(indent=2), encoding="utf-8")
    tmp.replace(SETTINGS_PATH)


def load_observed() -> dict:
    if not OBSERVED_PATH.exists():
        return {}
    stored = json.loads(OBSERVED_PATH.read_text())
    return {providers.normalize(name): value for name, value in stored.items()}


def record_observed(model: str, ttft: float, speed: float | None) -> None:
    """Moyenne glissante : suit les changements (modèle voisin chargé, VRAM libérée…).

    `speed` vaut None pour Claude : le bridge renvoie la réponse d'un bloc.
    """
    observed = load_observed()
    previous = observed.get(model)
    if previous:
        ttft = previous["ttft"] + SMOOTHING * (ttft - previous["ttft"])
        if speed is not None and previous.get("speed") is not None:
            speed = previous["speed"] + SMOOTHING * (speed - previous["speed"])
    observed[model] = {
        "ttft": round(ttft, 2),
        "speed": round(speed, 1) if speed is not None else None,
    }
    OBSERVED_PATH.parent.mkdir(parents=True, exist_ok=True)
    OBSERVED_PATH.write_text(json.dumps(observed, indent=2))


async def measure(
    model: str, start: float, chunks: AsyncIterator[bytes]
) -> AsyncIterator[bytes]:
    """Relaie le flux SSE tel quel en chronométrant premier mot et débit (1 delta ≈ 1 token).

    `start` est pris avant l'envoi : Ollama ne répond qu'une fois le prompt traité.
    """
    first = None
    deltas = 0
    pending = b""
    async for chunk in chunks:
        yield chunk
        pending += chunk
        *lines, pending = pending.split(b"\n")
        for line in lines:
            if not line.startswith(b"data: {"):
                continue
            for choice in json.loads(line[6:]).get("choices", []):
                if choice.get("delta", {}).get("content"):
                    first = first or time.monotonic()
                    deltas += 1
    end = time.monotonic()
    if first and deltas > 5 and end > first:
        record_observed(model, first - start, deltas / (end - first))


def sharing() -> bool:
    return SHARING_FLAG.exists()


def external_allowed() -> bool:
    """Services hors local (Claude, API externes) : connectés et hors partage."""
    return web.online() and not sharing()


def claude_available() -> bool:
    return external_allowed()


async def model_available(name: str) -> bool:
    if claude.is_claude(name):
        return claude_available()
    return any(m["name"] == name and m["available"] for m in await chat_models())


async def fallback_model(settings: Settings) -> str:
    """Modèle de repli réglé s'il est disponible, sinon premier modèle disponible hors
    Claude (local d'abord) ; "" si aucun fournisseur ne répond."""
    candidates = [
        m
        for m in await chat_models()
        if m["available"]
        and not claude.is_claude(m["name"])
        and not providers.serves_claude(m["name"])
    ]
    names = [m["name"] for m in candidates]
    if settings.fallback in names:
        return settings.fallback
    local = [m["name"] for m in candidates if m.get("local")]
    return (local or names or [""])[0]


async def usable_model(model: str, settings: Settings, local_only: bool = False) -> str:
    """`model` s'il est disponible (et non Claude si `local_only`), sinon le repli."""
    claude_model = claude.is_claude(model) or providers.serves_claude(model)
    if model and not (local_only and claude_model):
        if await model_available(model):
            return model
    fallback = await fallback_model(settings)
    if not fallback:
        raise HTTPException(
            503, "Aucun modèle disponible : configurer un fournisseur dans Connexions"
        )
    return fallback


def refuse_while_sharing() -> None:
    if sharing():
        raise HTTPException(403, "Désactivé pendant un partage (tunnel ngrok ouvert)")


async def chat_models(force: bool = False) -> list[dict]:
    """Modèles de tous les fournisseurs (cf. providers.py), puis Claude (bridge)."""
    observed = load_observed()
    models = [
        {**m, "observed": observed.get(m["name"])}
        for m in await providers.list_models(external_allowed(), force)
    ]
    bridged = await claude.available_models()
    if bridged:
        # Service Claude actif : les modèles Claude d'un fournisseur (proxy LiteLLM du
        # même pont) feraient doublon dans la liste
        models = [m for m in models if not providers.serves_claude(m["model"])]
    for model in bridged:
        models.append(
            {
                **model,
                "local": False,
                "loaded": True,
                "observed": observed.get(model["name"]),
                # Claude passe par Internet (indisponible hors ligne) et utilise
                # l'abonnement de l'utilisateur (indisponible pendant un partage)
                "available": claude_available(),
            }
        )
    return models


@app.on_event("startup")
async def start_watch() -> None:
    app.state.web_watch = asyncio.create_task(web.watch())


@app.get("/healthz")
async def healthz() -> dict:
    return {"status": "ok"}


@app.get("/api/net")
async def net_state() -> dict:
    voice = await voice_switch.state()
    return {**web.state, "sharing": sharing(), "voice": voice["state"]}


# Voix à la demande (ADR 0018) : état voulu écrit ici, appliqué par un service de l'hôte
@app.get("/api/voice")
async def voice_state() -> dict:
    return await voice_switch.state()


class VoiceBody(BaseModel):
    on: bool


@app.put("/api/voice")
async def voice_set(body: VoiceBody, request: Request) -> dict:
    refuse_guest_write(request)
    if not body.on:
        idle = veille_prompt.load_settings(TASKS_CONFIG).call.idle_seconds
        at = float(last_voice.get("at") or 0.0)
        if at and time.time() - at < idle:
            raise HTTPException(
                409, "Appel vocal en cours : raccrochez avant de couper la voix"
            )
    voice_switch.set_wanted("on" if body.on else "off")
    logger.info("Voix %s demandée", "relance" if body.on else "coupure")
    return await voice_switch.state()


class TagsRequest(BaseModel):
    question: str = Field(max_length=4000)
    answer: str = Field(max_length=20000)


@app.post("/api/web/tags")
async def web_tags(request: TagsRequest) -> dict:
    """Mots-clés d'une réponse issue d'une recherche web (modèle local, après coup)."""
    settings = load_settings()
    model = await usable_model(settings.model, settings, local_only=True)
    try:
        answer = await providers.complete(
            model,
            [
                {"role": "system", "content": web.TAGS_PROMPT},
                {
                    "role": "user",
                    "content": f"Question : {request.question}\n\n"
                    f"Réponse : {request.answer[:6000]}",
                },
            ],
            json_mode=True,
            max_tokens=80,
            temperature=0.2,
            timeout=30,
        )
        return {"tags": web.parse_tags(answer)}
    except (httpx.HTTPError, KeyError, ValueError, LookupError) as exc:
        logger.warning("Mots-clés indisponibles : %s", exc)
        return {"tags": []}


@app.get("/api/models")
async def list_models(refresh: bool = False) -> list[dict]:
    return await chat_models(force=refresh)


# --- Connexions (fournisseurs de modèles) -----------------------------------------------


class ProviderDraft(connections.Provider):
    # Clé vide à l'enregistrement : la clé déjà enregistrée est conservée
    keep_key: bool = True


@app.get("/api/connections")
async def get_connections() -> dict:
    await chat_models()  # état des fournisseurs à jour (cache court)
    return {
        "providers": [connections.public(p) for p in connections.providers()],
        "status": providers.status(),
        "services": connections.public_services(),
        "fallbackModel": load_settings().fallback,
        "types": list(connections.PROVIDER_TYPES),
    }


@app.put("/api/connections/providers/{provider_id}")
async def save_provider(provider_id: str, draft: ProviderDraft) -> dict:
    refuse_while_sharing()
    if draft.id != provider_id:
        raise HTTPException(422, "identifiant incohérent")
    saved = connections.upsert(
        connections.Provider(**draft.model_dump(exclude={"keep_key"})), draft.keep_key
    )
    providers.invalidate()
    return connections.public(saved)


@app.delete("/api/connections/providers/{provider_id}", status_code=204)
async def delete_provider(provider_id: str) -> Response:
    refuse_while_sharing()
    fallback = load_settings().fallback
    if fallback and providers.split(fallback)[0] == provider_id:
        raise HTTPException(
            422, f"Fournisseur du modèle de repli ({fallback}) : non supprimable"
        )
    try:
        connections.remove(provider_id)
    except KeyError as exc:
        raise HTTPException(404, "fournisseur inconnu") from exc
    providers.invalidate()
    return Response(status_code=204)


# --- Connexions (services : RAG, recherche web, Claude, MCP) ---------------------------

SERVICES = ("rag", "search", "claude")


def _with_stored_secret(name: str, values: dict) -> dict:
    """Test d'une section non enregistrée : jeton vide = jeton enregistré."""
    secret = connections.SECRETS.get(name)
    if secret and not values.get(secret):
        values = {**values, secret: connections.load()[name].get(secret, "")}
    return values


@app.put("/api/connections/services/{name}")
async def save_service(name: str, values: dict) -> dict:
    refuse_while_sharing()
    if name not in SERVICES:
        raise HTTPException(404, "service inconnu")
    try:
        connections.update_service(name, dict(values))
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    rag.invalidate_projects()
    providers.invalidate()
    asyncio.create_task(web.probe())
    return connections.public_services()[name]


@app.post("/api/connections/services/{name}/test")
async def test_service(name: str, values: dict) -> dict:
    refuse_while_sharing()
    if name not in SERVICES:
        raise HTTPException(404, "service inconnu")
    values = _with_stored_secret(name, dict(values))
    start = time.monotonic()
    http = httpx.AsyncClient(timeout=httpx.Timeout(8))
    try:
        if name == "rag":
            config = connections.resolved(connections.Rag(**values))
            if config.mode == "none":
                return {"ok": True, "detail": "pas de RAG"}
            health = (await http.get(f"{config.url}/health")).json()
            collections = (
                (await http.get(f"{config.qdrant_url}/collections")).json()["result"][
                    "collections"
                ]
                if config.qdrant_url
                else []
            )
            projects = [c["name"] for c in collections if c["name"].startswith("proj-")]
            detail = f"service {health.get('status', '?')} · {len(projects)} projet(s)"
            if config.write_token:
                # Vérifie le jeton sans rien écrire : suppression d'un document absent
                check = await http.request(
                    "DELETE",
                    f"{config.url}/documents",
                    json={
                        "collection": "knowledge",
                        "doc_id": "antares:test-connexion",
                    },
                    headers={"Authorization": f"Bearer {config.write_token}"},
                )
                detail += (
                    " · écriture autorisée"
                    if check.status_code == 200
                    else f" · écriture refusée (HTTP {check.status_code})"
                )
            else:
                detail += " · sans jeton d'écriture (fiches désactivées)"
        elif name == "search":
            config_s = connections.Search(**values)
            found = (
                await http.get(
                    f"{config_s.url}/search",
                    params={"q": "antares", "format": "json"},
                )
            ).json()
            detail = f"{len(found.get('results', []))} résultat(s) pour « antares »"
        else:
            config_c = connections.Claude(**values)
            (await http.get(f"{config_c.url}/health")).raise_for_status()
            detail = "bridge joignable" + (
                "" if config_c.token else " · sans jeton (Claude masqué)"
            )
    except (httpx.HTTPError, KeyError, ValueError) as exc:
        reason = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
        if name == "rag" and values.get("mode") == "integrated":
            reason += (
                " — RAG intégré non démarré : COMPOSE_PROFILES=rag-integre dans .env, "
                "puis docker compose up -d"
            )
        return {"ok": False, "error": reason[:300]}
    finally:
        await http.aclose()
    return {"ok": True, "detail": detail, "seconds": round(time.monotonic() - start, 2)}


class McpDraft(connections.McpServer):
    keep_token: bool = True


def _mcp_with_token(draft: McpDraft) -> connections.McpServer:
    server = connections.McpServer(**draft.model_dump(exclude={"keep_token"}))
    if draft.keep_token and not server.token:
        stored = {m.id: m for m in connections.mcp_servers()}.get(server.id)
        server.token = stored.token if stored else ""
    return server


@app.put("/api/connections/mcp/{server_id}")
async def save_mcp(server_id: str, draft: McpDraft) -> list[dict]:
    refuse_while_sharing()
    if draft.id != server_id:
        raise HTTPException(422, "identifiant incohérent")
    connections.upsert_mcp(_mcp_with_token(draft))
    return connections.public_services()["mcp"]


@app.delete("/api/connections/mcp/{server_id}", status_code=204)
async def delete_mcp(server_id: str) -> Response:
    refuse_while_sharing()
    try:
        connections.remove_mcp(server_id)
    except KeyError as exc:
        raise HTTPException(404, "serveur MCP inconnu") from exc
    return Response(status_code=204)


@app.post("/api/connections/mcp/test")
async def test_mcp(draft: McpDraft) -> dict:
    refuse_while_sharing()
    return await mcp.list_tools(_mcp_with_token(draft))


@app.post("/api/connections/test")
async def test_provider(draft: ProviderDraft) -> dict:
    """Teste un fournisseur (enregistré ou non) : modèles trouvés, durée, erreur."""
    refuse_while_sharing()
    provider = connections.Provider(**draft.model_dump(exclude={"keep_key"}))
    if draft.keep_key and not provider.api_key:
        stored = {p.id: p for p in connections.providers()}.get(provider.id)
        provider.api_key = stored.api_key if stored else ""
    models, error, seconds = await providers.probe(provider)
    # Premier mot sur le premier modèle (chargement compris) : révèle un raisonnement
    # silencieux ou un modèle trop gros pour la VRAM
    first = (
        await providers.first_token(provider, models[0]["model"])
        if models and not error
        else None
    )
    return {
        "ok": error is None,
        "error": error,
        "seconds": round(seconds, 2),
        "count": len(models),
        "models": [m["model"] for m in models][:12],
        "firstToken": first,
        "firstModel": models[0]["model"] if models else None,
    }


@app.get("/api/voices")
async def get_voices() -> JSONResponse:
    # Servi aussi sous /voices/voices.json (nginx) : catalogue versionné + voix locales
    return JSONResponse(voice_catalog(), headers={"Cache-Control": "no-store"})


@app.get("/api/settings")
async def get_settings() -> Settings:
    return load_settings()


@app.put("/api/settings")
async def update_settings(update: SettingsUpdate) -> Settings:
    settings = load_settings()
    if update.model is not None:
        update.model = providers.normalize(update.model)
    if update.model is not None and update.model != settings.model:
        known = {m["name"]: m for m in await chat_models()}
        if update.model not in known:
            raise HTTPException(422, f"Modèle inconnu : {update.model}")
        if not known[update.model]["available"] and not claude.is_claude(update.model):
            raise HTTPException(
                422, "Modèle externe indisponible (hors ligne ou partage en cours)"
            )
        if claude.is_claude(update.model) and not claude_available():
            raise HTTPException(
                422,
                "Modèles Claude indisponibles (hors ligne ou partage en cours)",
            )
        settings.model = update.model
        if not claude.is_claude(update.model):
            asyncio.create_task(providers.preload(update.model))
    if update.fallback is not None:
        update.fallback = providers.normalize(update.fallback)
        if update.fallback and update.fallback != settings.fallback:
            if claude.is_claude(update.fallback):
                raise HTTPException(422, "Le modèle de repli ne peut pas être Claude")
            if update.fallback not in {m["name"] for m in await chat_models()}:
                raise HTTPException(422, f"Modèle inconnu : {update.fallback}")
        settings.fallback = update.fallback
    if update.voice is not None:
        if update.voice not in {v["id"] for v in voice_catalog()["voices"]}:
            raise HTTPException(422, f"Voix inconnue : {update.voice}")
        settings.voice = update.voice
    if update.project is not None:
        if update.project and update.project not in {
            p["id"] for p in await rag.projects()
        }:
            raise HTTPException(422, f"Projet inconnu : {update.project}")
        settings.project = update.project
    if update.agent is not None:
        if update.agent and agents.find(update.agent) is None:
            raise HTTPException(422, f"Agent inconnu : {update.agent}")
        settings.agent = update.agent
    if update.mode is not None:
        if modes.find(update.mode) is None:
            raise HTTPException(422, f"Mode inconnu : {update.mode}")
        settings.mode = update.mode
    save_settings(settings)
    logger.info(
        "Réglages : modèle=%s repli=%s voix=%s projet=%s agent=%s mode=%s",
        settings.model or "repli",
        settings.fallback or "auto",
        settings.voice,
        settings.project or "aucun",
        settings.agent or "aucun",
        settings.mode,
    )
    return settings


@app.get("/api/projects")
async def list_projects() -> list[dict]:
    return await rag.projects()


# --- RAG intégré : projets et documents (cf. ragstore.py) ---------------------------


@app.get("/api/rag/projects/{project}/documents")
async def rag_documents(project: str) -> list[dict]:
    try:
        return await ragstore.list_documents(project)
    except (ragstore.StoreError, httpx.HTTPError) as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/rag/projects/{project}/documents", status_code=201)
async def rag_add_document(project: str, request: Request) -> dict:
    """Corps brut du fichier ; nom dans l'en-tête X-Filename (encodé URL)."""
    refuse_while_sharing()
    name = unquote(request.headers.get("x-filename", "")).strip() or "document"
    name = name.replace("/", "_").replace("\\", "_")[:120]
    start = time.monotonic()
    try:
        doc = await ragstore.add_document(project, name, await request.body())
    except ragstore.StoreError as exc:
        raise HTTPException(422, str(exc)) from exc
    logger.info(
        "RAG intégré : %s indexé dans %s (%d extraits, %.1f s)",
        name,
        project,
        doc["chunks"],
        time.monotonic() - start,
    )
    return doc


@app.delete("/api/rag/projects/{project}/documents/{doc_id:path}", status_code=204)
async def rag_remove_document(project: str, doc_id: str) -> Response:
    refuse_while_sharing()
    try:
        await ragstore.remove_document(project, doc_id)
    except ragstore.StoreError as exc:
        raise HTTPException(422, str(exc)) from exc
    return Response(status_code=204)


@app.delete("/api/rag/projects/{project}", status_code=204)
async def rag_remove_project(project: str) -> Response:
    refuse_while_sharing()
    try:
        await ragstore.remove_project(project)
    except (ragstore.StoreError, httpx.HTTPError) as exc:
        raise HTTPException(422, str(exc)) from exc
    settings = load_settings()
    if settings.project == project:
        settings.project = ""
        save_settings(settings)
    return Response(status_code=204)


@app.get("/api/turn/last")
async def turn_last() -> dict:
    # voice_at : dernier tour vocal seulement (appel en cours), lu par antares-tasks
    return {**last_turn, "voice_at": last_voice["at"]}


def veille_votes_db() -> veille_votes.VotesDB:
    return veille_votes.VotesDB(VOTES_DB)


# Propriétaire d'antares pendant un partage (cf. veille_access.py) : accès complet à la
# veille par le tunnel ; les autres invités la lisent seulement
SHARE_OWNER_EMAIL = os.environ.get("SHARE_OWNER_EMAIL", "")


def veille_read_only(request: Request) -> bool:
    return sharing() and veille_access.is_guest(request.headers, SHARE_OWNER_EMAIL)


def refuse_guest_write(request: Request) -> None:
    if veille_read_only(request):
        raise HTTPException(403, "Lecture seule pour les invités du partage")


@app.get("/api/veille/access")
def veille_access_info(request: Request) -> dict:
    """Droits de l'interface sur la veille : lecture seule pour un invité du partage."""
    return {"read_only": veille_read_only(request), "sharing": sharing()}


# Routes de la veille en `def` (SQLite synchrone, busy_timeout 5 s) : FastAPI les passe
# dans son pool de fils, la boucle d'événements (et le flux vocal) n'attend pas
@app.get("/api/veille/latest")
def veille_latest() -> dict:
    settings = veille_prompt.load_settings(TASKS_CONFIG)
    return veille.latest(
        VEILLE_DB,
        votes=veille_votes_db(),
        categories=veille_prompt.categories(settings),
    )


def veille_snapshot() -> dict:
    """Dernier passage avec des articles (un passage en échec est sauté), votes
    compris : contexte de l'avatar et sujets du journal."""
    settings = veille_prompt.load_settings(TASKS_CONFIG)
    categories = veille_prompt.categories(settings)
    votes = veille_votes_db()
    snapshot = veille.latest(VEILLE_DB, votes=votes, categories=categories)
    if (snapshot.get("run") or {}).get("items"):
        return snapshot
    for day in snapshot.get("days") or []:
        found = veille.day(VEILLE_DB, day, votes=votes, categories=categories)
        runs = [r for r in found.get("runs") or [] if r.get("items")]
        if runs:
            return {**snapshot, "run": runs[-1], "weather": found.get("weather")}
    return snapshot


@app.get("/api/veille/journal")
def veille_journal_state() -> dict:
    return veille_journal.state()


@app.put("/api/veille/journal")
def veille_journal_start() -> dict:
    """Prépare le journal ; l'interface lance ensuite l'appel (marqueur du journal)."""
    try:
        started = veille_journal.start(veille_snapshot())
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    logger.info("Journal de la veille : %d sujets", started["total"])
    return started


@app.delete("/api/veille/journal", status_code=204)
def veille_journal_stop() -> Response:
    veille_journal.stop()
    return Response(status_code=204)


@app.get("/api/veille")
def veille_day(date: str) -> dict:
    if not veille.valid_date(date):
        raise HTTPException(422, "date attendue au format AAAA-MM-JJ")
    settings = veille_prompt.load_settings(TASKS_CONFIG)
    return veille.day(
        VEILLE_DB,
        date,
        votes=veille_votes_db(),
        categories=veille_prompt.categories(settings),
    )


@app.get("/api/veille/others")
def veille_others(date: str) -> dict:
    """Articles non retenus du jour (onglet « Tous les articles »)."""
    if not veille.valid_date(date):
        raise HTTPException(422, "date attendue au format AAAA-MM-JJ")
    return veille.others(VEILLE_DB, date, votes=veille_votes_db())


@app.get("/api/veille/stats")
def veille_statistics(days: int = 30) -> dict:
    """Goûts (votes) et choix de l'IA (résumés quotidiens) sur 7, 30 ou 365 jours."""
    if days not in veille_stats.PERIODS:
        raise HTTPException(422, "days attendu : 7, 30 ou 365")
    settings = veille_prompt.load_settings(TASKS_CONFIG)
    return veille_stats.stats(
        VEILLE_DB,
        veille_votes_db(),
        days,
        datetime.now(timezone.utc),
        veille_prompt.categories(settings),
    )


@app.get("/api/veille/run")
def veille_run_status() -> dict:
    return veille_runs.status(VEILLE_DB, veille_votes_db(), datetime.now(timezone.utc))


@app.post("/api/veille/run", status_code=202)
def veille_run_request(request: Request) -> dict:
    """Demande un passage manuel, pris par antares-tasks en 10 s au plus."""
    refuse_guest_write(request)
    votes = veille_votes_db()
    now = datetime.now(timezone.utc)
    idle = veille_prompt.load_settings(TASKS_CONFIG).call.idle_seconds
    # Appel vocal seulement : une conversation écrite ne bloque pas la veille
    at = float(last_voice.get("at") or 0.0)
    try:
        veille_runs.check(
            veille_runs.status(VEILLE_DB, votes, now),
            call_active=bool(at) and time.time() - at < idle,
        )
    except veille_runs.RunRefused as exc:
        raise HTTPException(exc.status, str(exc)) from None
    votes.add_run_request(now)
    return veille_runs.status(VEILLE_DB, votes, now)


class VeilleVoteBody(BaseModel):
    kind: str
    id: str
    value: str


@app.post("/api/veille/vote")
def veille_vote(body: VeilleVoteBody, request: Request) -> dict:
    """Enregistre, remplace ou retire (`none`) un vote ; champs copiés depuis tasks.db."""
    refuse_guest_write(request)
    if body.kind not in veille_votes.KINDS:
        raise HTTPException(422, "kind attendu : article ou idea")
    if body.value not in ("like", "dislike", "none"):
        raise HTTPException(422, "value attendue : like, dislike ou none")
    if not veille.valid_id(body.id):
        raise HTTPException(422, "identifiant attendu : 16 caractères hexadécimaux")
    found = veille.find(VEILLE_DB, body.kind, body.id)
    if found is None:
        raise HTTPException(404, "Article ou idée introuvable dans les veilles")
    voted_at = veille_votes_db().set_vote(
        body.kind,
        body.id,
        body.value,
        veille.vote_fields(body.kind, found),
        datetime.now(timezone.utc),
    )
    return {"kind": body.kind, "id": body.id, "value": body.value, "voted_at": voted_at}


# --- Sources de la veille ---------------------------------------------------------------


def _source_slugs() -> list[str]:
    return [
        c["slug"]
        for c in veille_prompt.categories(veille_prompt.load_settings(TASKS_CONFIG))
    ]


@app.get("/api/veille/sources")
def veille_sources_list() -> dict:
    """Sources fournies (tasks.yaml, avec leur état) et sources ajoutées."""
    votes = veille_votes_db()
    disabled = votes.disabled()
    favorites = votes.favorites()
    settings = veille_prompt.load_settings(TASKS_CONFIG)
    return {
        "builtin": [
            {
                **s,
                "enabled": s["name"] not in disabled,
                "favorite": s["name"] in favorites,
            }
            for s in veille_sources.builtin(TASKS_CONFIG)
        ],
        "custom": [{**s, "favorite": s["name"] in favorites} for s in votes.sources()],
        "categories": veille_prompt.categories(settings),
        "max_custom": veille_sources.MAX_CUSTOM,
        "max_favorites": veille_sources.MAX_FAVORITES,
    }


@app.get("/api/veille/sources/favorites")
def veille_sources_favorites() -> dict:
    """Noms des sources privilégiées (étoile de la fiche d'un article)."""
    return {
        "names": sorted(veille_votes_db().favorites()),
        "max_favorites": veille_sources.MAX_FAVORITES,
    }


class FavoriteToggle(BaseModel):
    name: str
    favorite: bool


@app.post("/api/veille/sources/favorite")
def veille_sources_favorite(body: FavoriteToggle, request: Request) -> dict:
    """Privilégie (étoile) ou non une source, fournie ou ajoutée, par son nom."""
    refuse_guest_write(request)
    votes = veille_votes_db()
    known = {s["name"] for s in veille_sources.builtin(TASKS_CONFIG)} | {
        s["name"] for s in votes.sources()
    }
    if body.name not in known:
        raise HTTPException(404, "Source introuvable")
    favorites = votes.favorites()
    if (
        body.favorite
        and body.name not in favorites
        and len(favorites & known) >= veille_sources.MAX_FAVORITES
    ):
        raise HTTPException(
            409, f"{veille_sources.MAX_FAVORITES} sources privilégiées au plus"
        )
    votes.set_favorite(body.name, body.favorite, datetime.now(timezone.utc))
    return {"name": body.name, "favorite": body.favorite}


async def _probe_source(body: veille_sources.SourceIn) -> tuple[str, dict]:
    try:
        url = veille_sources.address(body)
        found = await veille_sources.probe(url, body.lang, datetime.now(timezone.utc))
    except veille_sources.SourceError as exc:
        raise HTTPException(422, str(exc)) from None
    return veille_sources.default_name(body, found["url"]), found


@app.post("/api/veille/sources/test")
async def veille_sources_test(body: veille_sources.SourceIn, request: Request) -> dict:
    """Lecture d'essai, sans rien enregistrer."""
    refuse_guest_write(request)
    name, found = await _probe_source(body)
    return {**found, "name": name}


@app.post("/api/veille/sources", status_code=201)
async def veille_sources_add(body: veille_sources.SourceIn, request: Request) -> dict:
    """Ajoute une source après une lecture réussie (adresse du flux trouvé gardée)."""
    refuse_guest_write(request)
    votes = veille_votes_db()
    try:
        veille_sources.check_category(
            body.category, await asyncio.to_thread(_source_slugs)
        )
        if body.name:
            veille_sources.check_name(body.name)
    except veille_sources.SourceError as exc:
        raise HTTPException(422, str(exc)) from None
    custom = await asyncio.to_thread(votes.sources)
    if len(custom) >= veille_sources.MAX_CUSTOM:
        raise HTTPException(409, f"{veille_sources.MAX_CUSTOM} sources au plus")
    name, found = await _probe_source(body)
    taken = {s["name"] for s in veille_sources.builtin(TASKS_CONFIG)} | {
        s["name"] for s in custom
    }
    urls = {s["url"] for s in veille_sources.builtin(TASKS_CONFIG)} | {
        s["url"] for s in custom
    }
    if name in taken:
        raise HTTPException(409, f"Une source s'appelle déjà « {name} »")
    if found["url"] in urls:
        raise HTTPException(409, "Cette source est déjà dans la liste")
    source = {
        "kind": body.kind,
        "name": name,
        "url": found["url"],
        "query": body.query if body.kind == "search" else "",
        "lang": body.lang,
        "category": body.category,
        "filter_keywords": body.filter_keywords,
    }
    try:
        saved = await asyncio.to_thread(
            votes.add_source, source, datetime.now(timezone.utc)
        )
    except sqlite3.IntegrityError:
        raise HTTPException(409, "Cette source est déjà dans la liste") from None
    return {**saved, "probe": found}


@app.patch("/api/veille/sources/{source_id}")
def veille_sources_update(
    source_id: int, body: veille_sources.SourceUpdate, request: Request
) -> dict:
    refuse_guest_write(request)
    changes = body.model_dump(exclude_none=True)
    try:
        if "name" in changes:
            changes["name"] = veille_sources.check_name(
                " ".join(changes["name"].split())
            )
            if changes["name"] in {
                s["name"] for s in veille_sources.builtin(TASKS_CONFIG)
            }:
                raise veille_sources.SourceError(
                    f"Une source s'appelle déjà « {changes['name']} »"
                )
        if "category" in changes:
            veille_sources.check_category(changes["category"], _source_slugs())
    except veille_sources.SourceError as exc:
        raise HTTPException(422, str(exc)) from None
    try:
        updated = veille_votes_db().update_source(source_id, changes)
    except sqlite3.IntegrityError:
        raise HTTPException(409, "Une source porte déjà ce nom") from None
    if updated is None:
        raise HTTPException(404, "Source introuvable")
    return updated


@app.delete("/api/veille/sources/{source_id}", status_code=204)
def veille_sources_delete(source_id: int, request: Request) -> Response:
    refuse_guest_write(request)
    if not veille_votes_db().delete_source(source_id):
        raise HTTPException(404, "Source introuvable")
    return Response(status_code=204)


class BuiltinToggle(BaseModel):
    name: str
    enabled: bool


@app.post("/api/veille/sources/builtin")
def veille_sources_toggle(body: BuiltinToggle, request: Request) -> dict:
    """Active ou désactive une source fournie (par son nom dans tasks.yaml)."""
    refuse_guest_write(request)
    if body.name not in {s["name"] for s in veille_sources.builtin(TASKS_CONFIG)}:
        raise HTTPException(404, "Source fournie introuvable")
    veille_votes_db().set_enabled(body.name, body.enabled, datetime.now(timezone.utc))
    return {"name": body.name, "enabled": body.enabled}


# Une fabrication de prompt à la fois par idée : le second clic attend puis lit le cache
_idea_locks: dict[str, asyncio.Lock] = {}


def _idea_or_404(idea_id: str) -> dict:
    if not veille.valid_id(idea_id):
        raise HTTPException(422, "identifiant attendu : 16 caractères hexadécimaux")
    found = veille.find(VEILLE_DB, "idea", idea_id)
    if found is None:
        raise HTTPException(404, "Idée introuvable dans les veilles")
    return found


@app.get("/api/veille/idea/{idea_id}/prompt")
def veille_idea_prompt(idea_id: str) -> dict:
    _idea_or_404(idea_id)
    cached = veille_votes_db().prompt(idea_id)
    if cached is None:
        raise HTTPException(404, "Prompt pas encore préparé pour cette idée")
    return {**cached, "cached": True}


async def idea_prompt_model(configured: str, run_model: str) -> str:
    """`idea_prompt.model`, sinon le modèle du passage de l'idée, sinon le modèle actif
    des Réglages ou son repli ; jamais Claude."""
    for name in (configured, run_model):
        name = providers.normalize(name.strip()) if name.strip() else ""
        if name and not claude.is_claude(name) and await model_available(name):
            return name
    settings = load_settings()
    return await usable_model(settings.model, settings, local_only=True)


@app.post("/api/veille/idea/{idea_id}/prompt")
async def veille_make_idea_prompt(idea_id: str, request: Request) -> dict:
    """Prompt prêt à coller dans Claude Code, fabriqué une fois puis rendu du cache
    (invité du partage : cache seulement)."""
    found = await asyncio.to_thread(_idea_or_404, idea_id)
    votes = veille_votes_db()
    if veille_read_only(request):
        cached = await asyncio.to_thread(votes.prompt, idea_id)
        if cached is None:
            raise HTTPException(403, "Lecture seule pour les invités du partage")
        return {**cached, "cached": True}
    if await asyncio.to_thread(votes.vote, "idea", idea_id) != "like":
        raise HTTPException(409, "Idée non marquée « Intéressé »")
    lock = _idea_locks.setdefault(idea_id, asyncio.Lock())
    try:
        async with lock:
            return await _make_idea_prompt(idea_id, found, votes)
    finally:
        # Retiré aussi après un 502/503 : pas d'entrée orpheline
        _idea_locks.pop(idea_id, None)


async def _make_idea_prompt(
    idea_id: str, found: dict, votes: veille_votes.VotesDB
) -> dict:
    cached = await asyncio.to_thread(votes.prompt, idea_id)
    if cached is not None:
        return {**cached, "cached": True}
    settings = veille_prompt.load_settings(TASKS_CONFIG).idea_prompt
    model = await idea_prompt_model(settings.model, found["model"])
    features = veille_prompt.read_features(FEATURES_PATH, settings.features_chars)
    files, existing = await asyncio.to_thread(
        veille_prompt.repo_index, REPO_ROOT, settings.project_map
    )
    messages = veille_prompt.build_messages(found["item"], features, settings, files)
    try:
        text = await providers.complete(
            model,
            messages,
            json_mode=True,
            max_tokens=settings.max_tokens,
            temperature=veille_prompt.TEMPERATURE,
            timeout=settings.timeout_s,
        )
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        logger.warning("Prompt d'idée : réponse de %s illisible (%s)", model, exc)
        raise HTTPException(502, "Réponse du modèle illisible") from None
    except LookupError:
        raise HTTPException(503, f"Modèle introuvable : {model}") from None
    except httpx.HTTPError as exc:
        logger.warning("Prompt d'idée : %s injoignable (%s)", model, exc)
        raise HTTPException(503, f"Modèle injoignable : {model}") from None
    try:
        answer = veille_prompt.parse_answer(text)
    except ValueError:
        logger.warning("Prompt d'idée : réponse de %s illisible", model)
        raise HTTPException(502, "Réponse du modèle illisible") from None
    prompt = veille_prompt.build_prompt(
        found["item"], answer, features, settings, existing if files else None
    )
    saved = await asyncio.to_thread(
        votes.save_prompt, idea_id, prompt, model, datetime.now(timezone.utc)
    )
    return {**saved, "cached": False}


# --- Traduction d'un article (fiche, bouton « Traduire en français ») ---------------------

_translate_locks: dict[str, asyncio.Lock] = {}


def _article_or_404(article_id: str) -> dict:
    if not veille.valid_id(article_id):
        raise HTTPException(422, "identifiant attendu : 16 caractères hexadécimaux")
    found = veille.find(VEILLE_DB, "article", article_id)
    if found is None:
        raise HTTPException(404, "Article introuvable dans les veilles")
    return found


@app.get("/api/veille/article/{article_id}/translate")
def veille_translation(article_id: str) -> dict:
    _article_or_404(article_id)
    cached = veille_votes_db().translation(article_id)
    if cached is None:
        raise HTTPException(404, "Article pas encore traduit")
    return {**cached, "cached": True}


@app.post("/api/veille/article/{article_id}/translate")
async def veille_translate_article(article_id: str, request: Request) -> dict:
    """Titre et extrait en français, traduits une fois puis rendus du cache (invité du
    partage : cache seulement)."""
    found = await asyncio.to_thread(_article_or_404, article_id)
    if veille_read_only(request):
        cached = await asyncio.to_thread(veille_votes_db().translation, article_id)
        if cached is None:
            raise HTTPException(403, "Lecture seule pour les invités du partage")
        return {**cached, "cached": True}
    lock = _translate_locks.setdefault(article_id, asyncio.Lock())
    try:
        async with lock:
            return await _translate(article_id, found)
    finally:
        _translate_locks.pop(article_id, None)


async def _translate(article_id: str, found: dict) -> dict:
    votes = veille_votes_db()
    cached = await asyncio.to_thread(votes.translation, article_id)
    if cached is not None:
        return {**cached, "cached": True}
    item = found["item"]
    title = str(item.get("title") or "")
    summary = str(item.get("summary") or "")
    settings = veille_prompt.load_settings(TASKS_CONFIG).idea_prompt
    model = await idea_prompt_model(settings.model, found["model"])
    try:
        text = await providers.complete(
            model,
            veille_translate.build_messages(title, summary),
            json_mode=True,
            max_tokens=settings.max_tokens,
            temperature=veille_translate.TEMPERATURE,
            timeout=settings.timeout_s,
        )
        answer = veille_translate.parse_answer(text, bool(summary.strip()))
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        logger.warning("Traduction : réponse de %s illisible (%s)", model, exc)
        raise HTTPException(502, "Réponse du modèle illisible") from None
    except LookupError:
        raise HTTPException(503, f"Modèle introuvable : {model}") from None
    except httpx.HTTPError as exc:
        logger.warning("Traduction : %s injoignable (%s)", model, exc)
        raise HTTPException(503, f"Modèle injoignable : {model}") from None
    saved = await asyncio.to_thread(
        votes.save_translation,
        article_id,
        answer.title,
        answer.summary,
        model,
        datetime.now(timezone.utc),
    )
    return {**saved, "cached": False}


async def check_agent(draft: agents.AgentDraft) -> None:
    if draft.project and draft.project not in {p["id"] for p in await rag.projects()}:
        raise HTTPException(422, f"Projet inconnu : {draft.project}")
    if draft.model:
        draft.model = providers.normalize(draft.model)
    if draft.model and draft.model not in {m["name"] for m in await chat_models()}:
        raise HTTPException(422, f"Modèle inconnu : {draft.model}")


@app.get("/api/modes")
async def list_modes() -> list[modes.Mode]:
    return modes.MODES


@app.get("/api/agents")
async def list_agents() -> list[agents.Agent]:
    # Modèle propre à l'agent : nom complet <fournisseur>/<modèle> (anciens noms inclus)
    return [
        a.model_copy(update={"model": providers.normalize(a.model)})
        for a in agents.load()
    ]


@app.get("/api/agents/meta")
async def agents_meta() -> dict:
    return {"domains": agents.DOMAINS, "usages": agents.USAGES}


@app.post("/api/agents", status_code=201)
async def create_agent(draft: agents.AgentDraft) -> agents.Agent:
    await check_agent(draft)
    known = agents.load()
    agent_id = agents.slug(draft.name)
    if not agent_id or any(a.id == agent_id for a in known):
        raise HTTPException(409, f"Un agent porte déjà ce nom : {draft.name}")
    agent = agents.Agent(id=agent_id, **draft.model_dump())
    agents.save([*known, agent])
    logger.info("Agent créé : %s", agent.name)
    return agent


@app.put("/api/agents/{agent_id}")
async def update_agent(agent_id: str, draft: agents.AgentDraft) -> agents.Agent:
    await check_agent(draft)
    known = agents.load()
    if not any(a.id == agent_id for a in known):
        raise HTTPException(404, f"Agent inconnu : {agent_id}")
    # L'identifiant reste stable même si le nom change (réglage `agent` conservé)
    agent = agents.Agent(id=agent_id, **draft.model_dump())
    agents.save([agent if a.id == agent_id else a for a in known])
    return agent


@app.delete("/api/agents/{agent_id}", status_code=204)
async def delete_agent(agent_id: str) -> None:
    known = agents.load()
    if not any(a.id == agent_id for a in known):
        raise HTTPException(404, f"Agent inconnu : {agent_id}")
    agents.save([a for a in known if a.id != agent_id])
    settings = load_settings()
    if settings.agent == agent_id:
        settings.agent = ""
        save_settings(settings)


# Agent, modèle et documentation de la dernière réponse, affichés sous celle-ci
last_turn: dict = {
    "at": 0.0,
    "agent": None,
    "model": None,
    "projects": [],
    "sources": [],
    # Blocs de code retirés de la voix, affichés sous la réponse (cf. voicecode)
    "code": [],
    # Réponse vocale telle qu'écrite par le modèle (Markdown, sans les blocs de code) :
    # le moteur vocal retire le Markdown de la transcription, l'interface affiche celle-ci.
    # `said` : partie envoyée à la voix, comparée à la transcription (réponse coupée ?)
    "text": "",
    "said": "",
    # Documents joints lus ou écartés (trop longs pour la voix, image avec Claude)
    "documents": [],
    "skipped": [],
    # Recherche web : {"query", "sources"}, {"offline": True} ou None ; mots-clés
    "web": None,
    # Réponse appuyée sur la veille du jour (cf. veille_journal.py)
    "veille": False,
    # Remarque affichée sous la réponse (ex. Claude remplacé hors ligne)
    "notice": None,
}


# Heure du dernier tour vocal (relais /v1/chat/completions : voix, Répétition, journal) ;
# un tour écrit (/api/chat) ne la pose pas. Lue par la présidentielle et la veille (appel
# en cours).
last_voice: dict = {"at": 0.0}


def keep_code(blocks: list[dict], text: str = "", said: str = "") -> None:
    last_turn["code"] = blocks
    last_turn["text"] = text
    last_turn["said"] = said


async def prepare(
    messages: list[dict], settings: Settings, spoken: bool = True
) -> tuple[list[dict], str, dict]:
    """Assemble la consigne : documents joints, mode, agent (choisi ou cité), RAG.

    Les documents passent en premier (préfixe stable d'une question à l'autre, cache
    d'Ollama), la documentation RAG en dernier (elle change à chaque question).
    Renvoie les messages, le modèle (celui de l'agent s'il en a un) et l'usage des
    documents.
    """
    agent = agents.cited(rag.question(messages))
    if agent is None and settings.agent:
        agent = agents.find(settings.agent)
    model = providers.normalize(
        (agent.model if agent and agent.model else "") or settings.model
    )
    notice = None
    chosen, model = model, await usable_model(model, settings)
    if chosen and model != chosen:
        reason = (
            "partage en cours"
            if sharing()
            else "hors ligne"
            if not web.online()
            else "modèle indisponible"
        )
        notice = f"{reason} : {chosen} remplacé par le modèle de repli {model}"

    attached = [d for d in map(documents.load, settings.documents) if d]
    refused = []
    if claude.is_claude(model):
        # Le bridge Claude ne transmet que du texte
        refused = [
            f"{d['name']} (image, non lisible par Claude)"
            for d in attached
            if d["kind"] == "image"
        ]
        attached = [d for d in attached if d["kind"] != "image"]
    messages, usage = documents.inject(messages, attached, spoken)

    mode = modes.find(settings.mode)
    if mode and mode.instructions:
        messages = rag.add_system(messages, mode.instructions)
    if agent:
        messages = rag.add_system(messages, agents.instructions(agent))
    project = (agent.project if agent and agent.project else "") or settings.project
    messages = await rag.augment(messages, project, spoken)
    found, prefix = None, ""
    asked = rag.question(messages)
    # La veille du jour répond aux questions d'actualité, sauf recherche demandée
    from_veille = False
    if asked:
        snapshot = await asyncio.to_thread(veille_snapshot)
        if veille_journal.wanted(asked, snapshot):
            messages = rag.add_system(messages, veille_journal.context(snapshot, asked))
            from_veille = True
    if (
        asked
        and web.wanted(asked)
        and not (from_veille and not web.EXPLICIT.search(web.normalize(asked)))
    ):
        if web.online():
            found = await web.search(asked)
            if found:
                messages = rag.add_system(messages, web.context(found, spoken))
            else:
                notice = "recherche web sans résultat : réponse sur les connaissances du modèle"
        else:
            messages = rag.add_system(messages, web.OFFLINE_RULES)
            prefix = web.OFFLINE_NOTICE
    # Schéma demandé : format ```schema dessiné par l'interface (ADR 0017)
    if asked and visuals.wanted(asked):
        messages = rag.add_system(messages, visuals.rules(spoken))
    usage["prefix"] = prefix
    last_turn.update(
        web=(
            {"query": found["query"], "sources": web.public_sources(found)}
            if found
            else {"offline": True}
            if prefix
            else None
        ),
        notice=notice,
        text="",
        said="",
        at=time.time(),
        veille=from_veille,
        agent=agent.name if agent else None,
        model=model,
        projects=rag.last_usage["projects"],
        sources=rag.last_usage["sources"],
        code=[],
        documents=usage["used"],
        skipped=usage["skipped"] + refused,
    )
    if agent:
        logger.info("Agent %s (modèle %s)", agent.name, model)
    return messages, model, usage


# --- Documents joints ----------------------------------------------------------------


@app.post("/api/documents", status_code=201)
async def upload_document(request: Request) -> dict:
    """Corps brut du fichier ; nom dans l'en-tête X-Filename (encodé URL)."""
    name = unquote(request.headers.get("x-filename", "")).strip() or "document"
    name = name.replace("/", "_").replace("\\", "_")[:120]
    try:
        extracted = documents.extract(name, await request.body())
    except documents.DocumentError as exc:
        raise HTTPException(422, f"{name} : {exc}") from exc
    doc = documents.save(name, extracted)
    settings = load_settings()
    settings.documents = [*settings.documents, doc["id"]]
    save_settings(settings)
    logger.info(
        "Document joint : %s (%s, ~%d tokens)", name, doc["kind"], doc["tokens"]
    )
    return documents.summary(doc)


@app.get("/api/documents")
async def list_documents() -> list[dict]:
    return [
        documents.summary(d)
        for d in map(documents.load, load_settings().documents)
        if d
    ]


@app.delete("/api/documents/{doc_id}", status_code=204)
async def remove_document(doc_id: str) -> Response:
    settings = load_settings()
    settings.documents = [d for d in settings.documents if d != doc_id]
    save_settings(settings)
    documents.delete(doc_id)
    return Response(status_code=204)


@app.delete("/api/documents", status_code=204)
async def clear_documents() -> Response:
    """Nouvelle conversation : les documents joints sont retirés et supprimés."""
    settings = load_settings()
    for doc_id in settings.documents:
        documents.delete(doc_id)
    settings.documents = []
    save_settings(settings)
    return Response(status_code=204)


# --- Fiches de connaissance ------------------------------------------------------


class DraftRequest(BaseModel):
    messages: list[dict] | None = None
    document_id: str | None = None
    project: str = ""


async def ask_llm(system: str, user: str) -> str:
    """Réponse complète (non diffusée) du modèle actif, pour une tâche de rédaction."""
    settings = load_settings()
    model = await usable_model(settings.model, settings)
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]
    if claude.is_claude(model):
        return await claude.ask(model, messages, spoken=False)
    return await providers.complete(model, messages, json_mode=True)


@app.post("/api/knowledge/draft")
async def knowledge_draft(request: DraftRequest) -> dict:
    refuse_while_sharing()
    document = documents.load(request.document_id) if request.document_id else None
    if request.document_id and not document:
        raise HTTPException(404, "document inconnu")
    if document and document["kind"] == "image":
        raise HTTPException(422, "une image ne peut pas être résumée en fiche")
    try:
        text, label, cut = knowledge.source_text(request.messages, document)
        answer = await ask_llm(knowledge.DRAFT_RULES, f"Source ({label}) :\n\n{text}")
        draft = knowledge.parse_draft(answer)
    except knowledge.KnowledgeError as exc:
        raise HTTPException(422, str(exc)) from exc
    draft = {
        "title": str(draft.get("title") or ""),
        "body": str(draft.get("body") or ""),
        "tags": draft.get("tags") or [],
        "valid_until": draft.get("valid_until") or None,
        "project": request.project,
        "source": {"kind": "document" if document else "conversation", "name": label},
    }
    return {"draft": draft, "cut": cut, "similar": await knowledge.similar(draft)}


@app.post("/api/knowledge/similar")
async def knowledge_similar(draft: dict) -> list[dict]:
    return await knowledge.similar(draft)


@app.get("/api/knowledge")
async def knowledge_list() -> dict:
    return {"enabled": knowledge.enabled(), "cards": knowledge.cards()}


class SaveRequest(BaseModel):
    card: dict
    replaces: list[str] = []


@app.post("/api/knowledge")
async def knowledge_save(request: SaveRequest) -> dict:
    refuse_while_sharing()
    try:
        return await knowledge.save(request.card, request.replaces)
    except knowledge.KnowledgeError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/knowledge/{card_id}/obsolete")
async def knowledge_obsolete(card_id: str) -> dict:
    refuse_while_sharing()
    try:
        return await knowledge.obsolete(card_id)
    except knowledge.KnowledgeError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.delete("/api/knowledge/{card_id}", status_code=204)
async def knowledge_delete(card_id: str) -> Response:
    refuse_while_sharing()
    try:
        await knowledge.delete(card_id)
    except knowledge.KnowledgeError as exc:
        raise HTTPException(422, str(exc)) from exc
    return Response(status_code=204)


# --- Répétitions de présentation ------------------------------------------------------


def rehearsal_or_404(rehearsal_id: str) -> dict:
    try:
        return rehearsal.load(rehearsal_id)
    except rehearsal.RehearsalError as exc:
        raise HTTPException(404, str(exc)) from exc


@app.get("/api/rehearsals")
async def rehearsals_list() -> dict:
    return {
        "audiences": [
            {"id": key, "name": value["name"]}
            for key, value in rehearsal.AUDIENCES.items()
        ],
        "history": rehearsal.history(),
    }


@app.post("/api/rehearsals", status_code=201)
async def rehearsal_create(draft: rehearsal.RehearsalDraft) -> dict:
    agent = agents.find(draft.agent) if draft.agent else None
    if draft.agent and not agent:
        raise HTTPException(422, f"Agent inconnu : {draft.agent}")
    try:
        return rehearsal.create(draft, agent.name if agent else None)
    except rehearsal.RehearsalError as exc:
        raise HTTPException(422, str(exc)) from exc


class LivePhase(BaseModel):
    id: str
    phase: str


@app.put("/api/rehearsals/live")
async def rehearsal_live(request: LivePhase) -> dict:
    """Phase appliquée au relais vocal jusqu'à la suivante ou à DELETE."""
    current = rehearsal_or_404(request.id)
    agent = agents.find(current["agent"]) if current["agent"] else None
    persona = (
        "Tu joues le public, avec le rôle et l'expertise de l'agent "
        f"« {agent.name} » :\n{agent.instructions}"
        if agent
        else ""
    )
    try:
        rehearsal.start(request.id, request.phase, persona)
    except rehearsal.RehearsalError as exc:
        raise HTTPException(422, str(exc)) from exc
    logger.info("Répétition %s : phase %s", request.id, request.phase)
    return {"id": request.id, "phase": request.phase}


@app.delete("/api/rehearsals/live", status_code=204)
async def rehearsal_live_stop() -> Response:
    rehearsal.stop()
    return Response(status_code=204)


@app.get("/api/rehearsals/{rehearsal_id}")
async def rehearsal_get(rehearsal_id: str) -> dict:
    return rehearsal_or_404(rehearsal_id)


@app.delete("/api/rehearsals/{rehearsal_id}", status_code=204)
async def rehearsal_delete(rehearsal_id: str) -> Response:
    rehearsal_or_404(rehearsal_id)
    rehearsal.delete(rehearsal_id)
    return Response(status_code=204)


@app.post("/api/rehearsals/{rehearsal_id}/slides")
async def rehearsal_slides(rehearsal_id: str, request: Request) -> dict:
    """Corps brut du PDF."""
    rehearsal_or_404(rehearsal_id)
    try:
        return rehearsal.add_slides(rehearsal_id, await request.body())
    except rehearsal.RehearsalError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/api/rehearsals/{rehearsal_id}/slides/{number}")
async def rehearsal_slide(rehearsal_id: str, number: int) -> FileResponse:
    try:
        path = rehearsal.slide_path(rehearsal_id, number)
    except rehearsal.RehearsalError as exc:
        raise HTTPException(404, str(exc)) from exc
    return FileResponse(path, media_type="image/jpeg")


@app.put("/api/rehearsals/{rehearsal_id}/talk")
async def rehearsal_talk(rehearsal_id: str, talk: rehearsal.Talk) -> dict:
    rehearsal_or_404(rehearsal_id)
    return rehearsal.save_talk(rehearsal_id, talk)


@app.put("/api/rehearsals/{rehearsal_id}/qa")
async def rehearsal_qa(rehearsal_id: str, qa: rehearsal.QuestionsAndAnswers) -> dict:
    rehearsal_or_404(rehearsal_id)
    return rehearsal.save_qa(rehearsal_id, qa)


@app.post("/api/rehearsals/{rehearsal_id}/report")
async def rehearsal_report(rehearsal_id: str) -> dict:
    """Rapport rédigé par le modèle actif (Claude si choisi), noté et mesuré."""
    current = rehearsal_or_404(rehearsal_id)
    if not (current.get("talk") or {}).get("segments"):
        raise HTTPException(422, "aucun discours enregistré pour cette répétition")
    start = time.monotonic()
    try:
        prompt = rehearsal.report_prompt(current)
        answer = await ask_llm(rehearsal.REPORT_RULES, prompt)
        current["report"] = rehearsal.build_report(current, answer)
    except rehearsal.RehearsalError as exc:
        raise HTTPException(422, str(exc)) from exc
    logger.info(
        "Rapport de répétition %s : %s/%s en %.1f s",
        rehearsal_id,
        current["report"]["score"],
        current["report"]["out_of"],
        time.monotonic() - start,
    )
    return rehearsal.save(current)


async def discuss_report(rehearsal_id: str, text: str, via: str) -> dict:
    """Message de l'orateur sur le rapport -> réponse du coach, notes révisées."""
    current = rehearsal_or_404(rehearsal_id)
    if not current.get("report"):
        raise rehearsal.RehearsalError("le rapport n'est pas encore rédigé")
    answer = await ask_llm(
        rehearsal.DISCUSSION_RULES, rehearsal.discussion_prompt(current, text)
    )
    entry = rehearsal.discuss(current, text, answer, via)
    rehearsal.save(current)
    logger.info(
        "Discussion du rapport %s : %d révision(s), note %s",
        rehearsal_id,
        len(entry["revisions"]),
        current["report"]["score"],
    )
    return {"reply": entry, "rehearsal": current}


@app.post("/api/rehearsals/{rehearsal_id}/discussion")
async def rehearsal_discussion(
    rehearsal_id: str, message: rehearsal.DiscussionMessage
) -> dict:
    try:
        return await discuss_report(rehearsal_id, message.text, "text")
    except rehearsal.RehearsalError as exc:
        raise HTTPException(422, str(exc)) from exc


async def spoken_discussion(messages: list[dict]) -> str:
    """Discussion du rapport à la voix : réponse lue par l'avatar."""
    said = rehearsal.last_said(messages)
    if not said:
        return ""
    try:
        done = await discuss_report(rehearsal.live["id"], said, "voice")
    except (rehearsal.RehearsalError, HTTPException) as exc:
        logger.warning("Discussion du rapport impossible : %s", exc)
        return "Je n'ai pas pu traiter votre remarque. Pouvez-vous la reformuler ?"
    return done["reply"]["text"]


def to_native(messages: list[dict]) -> list[dict]:
    """Messages OpenAI -> API native d'Ollama (images à part, en base64)."""
    native = []
    for message in messages:
        content = message.get("content")
        if isinstance(content, list):
            text = " ".join(
                p.get("text", "") for p in content if p.get("type") == "text"
            )
            images = [
                p["image_url"]["url"].split(",", 1)[1]
                for p in content
                if p.get("type") == "image_url"
            ]
            native.append({"role": message["role"], "content": text, "images": images})
        else:
            native.append({"role": message["role"], "content": content or ""})
    return native


async def with_prefix(
    model: str, prefix: str, chunks: AsyncIterator[bytes]
) -> AsyncIterator[bytes]:
    """Phrase imposée en tête de réponse (ex. connexion perdue), puis le flux du LLM."""
    if prefix:
        yield claude._chunk(model, prefix)
    async for chunk in chunks:
        yield chunk


class ChatRequest(BaseModel):
    messages: list[dict]


@app.post("/api/chat")
async def written_chat(request: ChatRequest) -> StreamingResponse:
    """Réponse écrite : même préparation que la voix, flux `chat.completion.chunk`."""
    start = time.monotonic()
    settings = load_settings()
    messages, model, usage = await prepare(request.messages, settings, spoken=False)
    if claude.is_claude(model):
        return StreamingResponse(
            claude.stream_reply(
                model,
                messages,
                on_done=lambda seconds: record_observed(model, seconds, None),
                spoken=False,
            ),
            media_type="text/event-stream",
        )
    long_context = usage["tokens"] > documents.LONG_CONTEXT_FROM
    provider, _ = providers.resolve(model)
    native = long_context and provider.type == "ollama"
    if native:
        # Contexte long : l'API /v1 d'Ollama ne transmet pas num_ctx, l'API native oui
        logger.info("Contexte long : ~%d tokens de documents", usage["tokens"])
    upstream = await providers.open_stream(
        model,
        {"messages": to_native(messages) if native else messages},
        native_ctx=documents.LONG_CONTEXT if native else None,
    )
    chunks = (
        providers.native_stream(model, upstream) if native else upstream.aiter_raw()
    )
    return StreamingResponse(
        with_prefix(model, usage["prefix"], measure(model, start, chunks)),
        status_code=upstream.status_code,
        media_type="text/event-stream",
        background=BackgroundTask(upstream.aclose),
    )


@app.api_route("/v1/{path:path}", methods=["GET", "POST"])
async def relay(path: str, request: Request) -> StreamingResponse:
    start = time.monotonic()
    if path == "chat/completions" and request.method == "POST":
        last_voice["at"] = time.time()
    body = await request.body()
    settings = load_settings()
    model = settings.model
    chat = path == "chat/completions" and request.method == "POST"
    payload: dict = {}
    prefix = ""
    if chat or (
        body and request.headers.get("content-type", "").startswith("application/json")
    ):
        payload = json.loads(body)
    rehearsing = chat and "messages" in payload and rehearsal.phase()
    if rehearsing in ("speech", "report"):
        # Discours : l'IA se tait ; rapport : l'avatar lit la partie demandée
        text = (
            "" if rehearsing == "speech" else rehearsal.report_part(payload["messages"])
        )
        return StreamingResponse(
            rehearsal.scripted(model, text), media_type="text/event-stream"
        )
    if rehearsing == "discussion":
        return StreamingResponse(
            rehearsal.scripted(model, await spoken_discussion(payload["messages"])),
            media_type="text/event-stream",
        )
    if rehearsing == "qa":
        payload["messages"] = rehearsal.qa_messages(payload["messages"])
        model = await usable_model(settings.model, settings)
    elif chat and "messages" in payload:
        # Voix : l'historique du moteur ne contient que le texte prononcé
        messages = voicecode.restore(payload["messages"])
        said = veille_journal.last_said(messages)
        if not veille_journal.active() and veille_journal.journal_asked(said):
            try:
                veille_journal.start(await asyncio.to_thread(veille_snapshot))
            except ValueError as exc:
                logger.info("Journal de la veille impossible : %s", exc)
        if veille_journal.active():
            # Journal : étape du conducteur, personnage du moteur, fin de l'échange
            payload["messages"] = veille_journal.messages_for(messages)
            model = await usable_model(settings.model, settings)
            veille_journal.finish_if_done()
        else:
            payload["messages"], model, usage = await prepare(messages, settings)
            prefix = usage["prefix"]
    if claude.is_claude(model):
        if not chat:
            raise HTTPException(501, f"/v1/{path} non disponible avec {model}")
        return StreamingResponse(
            claude.stream_reply(
                model,
                payload["messages"],
                on_done=lambda seconds: record_observed(model, seconds, None),
                on_blocks=keep_code,
            ),
            media_type="text/event-stream",
        )
    if path == "models":
        model = model or await fallback_model(settings)
        return JSONResponse({"object": "list", "data": [{"id": model}]})
    if not chat:
        raise HTTPException(404, f"/v1/{path} non relayé")
    upstream = await providers.open_stream(model, payload)
    chunks = voicecode.filter_sse(upstream.aiter_raw(), keep_code)
    return StreamingResponse(
        with_prefix(model, prefix, measure(model, start, chunks)),
        status_code=upstream.status_code,
        media_type="text/event-stream",
        background=BackgroundTask(upstream.aclose),
    )


# Présidentielle 2027 : dépendances lues à chaque requête (les tests les remplacent)
app.include_router(
    presidentielle_api.construire(
        presidentielle_api.Dependances(
            sharing=lambda: sharing(),
            owner=lambda: SHARE_OWNER_EMAIL,
            load_settings=lambda: load_settings(),
            model_available=lambda name: model_available(name),
            last_voice_at=lambda: last_voice["at"],
            idle_seconds=lambda: presidentielle_common.delai_appel(TASKS_CONFIG),
            complete=lambda *args, **kwargs: providers.complete(*args, **kwargs),
            tasks_db=lambda: VEILLE_DB,
            index=presidentielle_index.Index(
                SETTINGS_PATH.with_name("presidentielle-index.json"),
                lambda: connections.rag(),
                ragstore.http,
            ),
        )
    )
)


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="warning")
