"""Voix à la demande (voice_switch.py, routes /api/voice et /api/net)."""

import asyncio
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import httpx

import voice_switch

UI = {"x-antares": "1"}
GUEST = {"x-antares-user": "invite@gmail.com", "x-forwarded-for": "203.0.113.5"}


def routeur():
    """Le module router, importé à la demande (cf. test_presidentielle_routes)."""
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


def client_repondant(alive: bool) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        if not alive:
            raise httpx.ConnectError("Name or service not known", request=request)
        return httpx.Response(404)

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        patcher = mock.patch.object(voice_switch, "STATE_DIR", self.dir)
        patcher.start()
        self.addCleanup(patcher.stop)
        voice_switch._probe.update(at=0.0, running=False)


class EtatVoulu(Base):
    def test_par_defaut_active(self):
        self.assertEqual(voice_switch.wanted(), "on")

    def test_ecriture_puis_lecture(self):
        voice_switch.set_wanted("off")
        self.assertEqual((self.dir / "voice").read_text(), "off\n")
        self.assertEqual(voice_switch.wanted(), "off")
        self.assertFalse((self.dir / ".voice.tmp").exists())

    def test_valeur_inconnue(self):
        with self.assertRaises(ValueError):
            voice_switch.set_wanted("peut-être")
        (self.dir / "voice").write_text("n'importe quoi")
        self.assertEqual(voice_switch.wanted(), "on")

    def test_service_installe(self):
        self.assertFalse(voice_switch.service_installed())
        (self.dir / "voice.applied").write_text("on 2026-12-14T22:00:00Z\n")
        self.assertTrue(voice_switch.service_installed())


class EtatReel(Base):
    def run_state(self, alive: bool) -> dict:
        async def go():
            async with client_repondant(alive) as client:
                return await voice_switch.state(client)

        return asyncio.run(go())

    def test_combinaisons(self):
        self.assertEqual(voice_switch.combine("on", True), "on")
        self.assertEqual(voice_switch.combine("on", False), "starting")
        self.assertEqual(voice_switch.combine("off", True), "stopping")
        self.assertEqual(voice_switch.combine("off", False), "off")

    def test_moteur_arrete(self):
        voice_switch.set_wanted("off")
        state = self.run_state(alive=False)
        self.assertEqual(state, {"state": "off", "wanted": "off", "service": False})

    def test_toute_reponse_http_vaut_marche(self):
        self.assertEqual(self.run_state(alive=True)["state"], "on")

    def test_sonde_gardee_puis_oubliee_au_changement(self):
        self.assertEqual(self.run_state(alive=True)["state"], "on")
        # Sonde gardée : le moteur arrêté n'est pas vu tout de suite
        self.assertEqual(self.run_state(alive=False)["state"], "on")
        voice_switch.set_wanted("off")
        self.assertEqual(self.run_state(alive=False)["state"], "off")


class Routes(Base):
    @classmethod
    def setUpClass(cls):
        from fastapi.testclient import TestClient

        cls.router = routeur()
        cls.client = TestClient(cls.router.app, headers=UI)

    def setUp(self):
        super().setUp()
        self.addCleanup(
            self.router.last_voice.update, {"at": self.router.last_voice["at"]}
        )
        self.router.last_voice["at"] = 0.0
        probe = mock.patch.object(voice_switch, "running", self.fake_running)
        probe.start()
        self.addCleanup(probe.stop)
        self.alive = True

    async def fake_running(self, client=None):
        return self.alive

    def test_couper_puis_relancer(self):
        response = self.client.put("/api/voice", json={"on": False})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["state"], "stopping")
        self.alive = False
        self.assertEqual(self.client.get("/api/voice").json()["state"], "off")
        self.assertEqual(self.client.get("/api/net").json()["voice"], "off")
        response = self.client.put("/api/voice", json={"on": True})
        self.assertEqual(response.json()["state"], "starting")
        self.alive = True
        self.assertEqual(self.client.get("/api/net").json()["voice"], "on")

    def test_refus_pendant_un_appel(self):
        self.router.last_voice["at"] = time.time()
        response = self.client.put("/api/voice", json={"on": False})
        self.assertEqual(response.status_code, 409)
        self.assertIn("Appel", response.json()["detail"])
        self.assertEqual(voice_switch.wanted(), "on")

    def test_conversation_ecrite_ne_bloque_pas(self):
        self.router.last_turn["at"] = time.time()
        self.addCleanup(self.router.last_turn.update, {"at": 0.0})
        response = self.client.put("/api/voice", json={"on": False})
        self.assertEqual(response.status_code, 200)

    def test_invite_du_partage_refuse(self):
        partage = mock.patch.object(self.router, "sharing", lambda: True)
        partage.start()
        self.addCleanup(partage.stop)
        response = self.client.put(
            "/api/voice", json={"on": False}, headers={**UI, **GUEST}
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(voice_switch.wanted(), "on")

    def test_ecriture_hors_interface_refusee(self):
        from fastapi.testclient import TestClient

        bare = TestClient(self.router.app)
        response = bare.put("/api/voice", json={"on": False})
        self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
