"""Liste des modèles : modèles qui ne conversent pas écartés (mode LiteLLM ou nom),
Claude d'un fournisseur jamais « local », pas de doublon avec le service Claude :
python -m unittest test_providers_models (dans router/, cf. README)."""

import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import httpx

import providers


def routeur():
    """Le module router, importé une fois au moment des tests (cf.
    test_presidentielle_routes) : importé à la découverte, il garderait ces dossiers
    temporaires pour les autres fichiers de tests."""
    if "router" not in sys.modules:
        data = Path(tempfile.mkdtemp())
        os.environ["SETTINGS_PATH"] = str(data / "settings.json")
        os.environ["TASKS_CONFIG"] = str(data / "tasks.yaml")
        os.environ["FEATURES_PATH"] = str(data / "FEATURES.md")
        os.environ["VOICES_CATALOG"] = str(data / "voices.json")
        (data / "voices.json").write_text(
            '{"default": "sohee", "voices": []}', encoding="utf-8"
        )
        os.environ.pop("TASKS_DB", None)
        os.environ.pop("VOTES_DB", None)
    import router

    return router


IDS = ["OpenLLM-France/Luciole", "bge-m3", "claude-opus", "gemma4:e4b"]
INFO = {
    "data": [
        {"model_name": "claude-opus", "model_info": {"mode": "chat"}},
        {"model_name": "gemma4:e4b", "model_info": {"mode": "chat"}},
        {"model_name": "OpenLLM-France/Luciole", "model_info": {"mode": "chat"}},
        {"model_name": "bge-m3", "model_info": {"mode": "embedding"}},
    ]
}
HUB = SimpleNamespace(
    id="hub", type="openai", name="Hub", local=True, enabled=True, url="u", api_key=""
)


def fake_client(ids: list[str], info: dict | None) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/models":
            return httpx.Response(200, json={"data": [{"id": i} for i in ids]})
        if request.url.path == "/model/info" and info is not None:
            return httpx.Response(200, json=info)
        return httpx.Response(404)

    return httpx.AsyncClient(
        base_url="http://hub", transport=httpx.MockTransport(handler)
    )


def listed(ids: list[str], info: dict | None) -> list[dict]:
    providers.invalidate()
    with (
        mock.patch.object(providers.connections, "providers", return_value=[HUB]),
        mock.patch.object(providers, "client", return_value=fake_client(ids, info)),
    ):
        return asyncio.run(providers.list_models(allow_external=False, force=True))


class Discovery(unittest.TestCase):
    def test_mode_litellm(self):
        models = {m["model"]: m for m in listed(IDS, INFO)}
        self.assertNotIn("bge-m3", models)
        self.assertEqual(
            set(models), {"OpenLLM-France/Luciole", "claude-opus", "gemma4:e4b"}
        )

    def test_sans_model_info_ecarte_au_nom(self):
        ids = ["bge-m3", "gemma4:e4b", "nomic-embed-text", "mistral-small"]
        self.assertEqual(
            [m["model"] for m in listed(ids, None)], ["gemma4:e4b", "mistral-small"]
        )

    def test_claude_jamais_local(self):
        models = {m["model"]: m for m in listed(IDS, INFO)}
        self.assertFalse(models["claude-opus"]["local"])
        # Hors partage interdit aux services externes : indisponible
        self.assertFalse(models["claude-opus"]["available"])
        self.assertTrue(models["gemma4:e4b"]["local"])
        self.assertTrue(models["gemma4:e4b"]["available"])

    def test_serves_claude(self):
        for name in ("hub/claude-opus", "claude-sonnet", "litellm/anthropic/claude-3"):
            self.assertTrue(providers.serves_claude(name), name)
        for name in ("hub/gemma4:e4b", "", "ollama/qwen3:8b"):
            self.assertFalse(providers.serves_claude(name), name)


def hub_models() -> list[dict]:
    return [
        {"name": f"hub/{i}", "model": i, "local": not i.startswith("claude"),
         "available": True, "loaded": True}
        for i in ("claude-opus", "gemma4:e4b")
    ]  # fmt: skip


BRIDGE = [{"name": "claude:opus", "label": "Claude Opus", "provider": "claude"}]


class ChatModels(unittest.TestCase):
    def names(self, bridged: list[dict]) -> list[str]:
        with (
            mock.patch.object(providers, "list_models", mock.AsyncMock(return_value=hub_models())),
            mock.patch.object(routeur().claude, "available_models", mock.AsyncMock(return_value=bridged)),
        ):  # fmt: skip
            return [m["name"] for m in asyncio.run(routeur().chat_models())]

    def test_pas_de_doublon_avec_le_service_claude(self):
        self.assertEqual(self.names(BRIDGE), ["hub/gemma4:e4b", "claude:opus"])

    def test_service_claude_absent_claude_du_hub_garde(self):
        self.assertEqual(self.names([]), ["hub/claude-opus", "hub/gemma4:e4b"])

    def test_repli_jamais_sur_claude_du_hub(self):
        settings = routeur().Settings(voice="sohee", model="", fallback="")
        with (
            mock.patch.object(providers, "list_models", mock.AsyncMock(return_value=hub_models())),
            mock.patch.object(routeur().claude, "available_models", mock.AsyncMock(return_value=[])),
        ):  # fmt: skip
            self.assertEqual(
                asyncio.run(routeur().fallback_model(settings)), "hub/gemma4:e4b"
            )
            # Appel local seulement : le Claude du hub est refusé, repli local
            chosen = asyncio.run(
                routeur().usable_model("hub/claude-opus", settings, local_only=True)
            )
        self.assertEqual(chosen, "hub/gemma4:e4b")


if __name__ == "__main__":
    unittest.main()
