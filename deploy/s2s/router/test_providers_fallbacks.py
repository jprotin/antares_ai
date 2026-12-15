"""Bascules d'un LiteLLM coupées : `disable_fallbacks` envoyé à un LiteLLM seulement
(un hub qui bascule un modèle local en échec vers Claude ferait sortir la conversation) :
python -m unittest test_providers_fallbacks (dans router/, cf. README)."""

import asyncio
import json
import unittest
from types import SimpleNamespace
from unittest import mock

import httpx

import providers

ANSWER = {"choices": [{"message": {"content": "OK"}}]}
STREAM = b'data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n'


def provider(kind: str = "openai") -> SimpleNamespace:
    return SimpleNamespace(
        id="hub", type=kind, name="Hub", local=True, enabled=True,
        url=f"http://{kind}", api_key="", cut_reasoning=False,
    )  # fmt: skip


class Upstream:
    """Fournisseur simulé : `/model/info` selon `info`, corps des appels notés."""

    def __init__(self, info: str):
        self.info = info  # "litellm", "absent" (404) ou "injoignable"
        self.bodies: list[dict] = []
        self.probes = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/model/info":
            self.probes += 1
            if self.info == "injoignable":
                raise httpx.ConnectError("refusé", request=request)
            if self.info == "absent":
                return httpx.Response(404)
            return httpx.Response(200, json={"data": []})
        body = json.loads(request.content)
        self.bodies.append(body)
        if request.url.path == "/api/chat":
            return httpx.Response(200, json={"message": {"content": "OK"}})
        if body.get("stream"):
            return httpx.Response(200, content=STREAM)
        return httpx.Response(200, json=ANSWER)

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url="http://hub", transport=httpx.MockTransport(self.handler)
        )


def run(upstream: Upstream, hub: SimpleNamespace, call) -> None:
    providers.invalidate()
    http = upstream.client()
    with (
        mock.patch.object(providers.connections, "providers", return_value=[hub]),
        mock.patch.object(providers, "client", return_value=http),
    ):
        asyncio.run(call())


async def complete() -> None:
    await providers.complete("hub/gemma4:e4b", [{"role": "user", "content": "?"}])


async def stream() -> None:
    response = await providers.open_stream(
        "hub/gemma4:e4b", {"messages": [{"role": "user", "content": "?"}]}
    )
    await response.aclose()


class DisableFallbacks(unittest.TestCase):
    def test_litellm_reponse_complete(self):
        upstream = Upstream("litellm")
        run(upstream, provider(), complete)
        self.assertIs(upstream.bodies[-1].get("disable_fallbacks"), True)

    def test_litellm_flux(self):
        upstream = Upstream("litellm")
        run(upstream, provider(), stream)
        self.assertIs(upstream.bodies[-1].get("disable_fallbacks"), True)

    def test_litellm_premier_mot(self):
        upstream = Upstream("litellm")
        run(
            upstream,
            provider(),
            lambda: providers.first_token(provider(), "gemma4:e4b"),
        )
        self.assertIs(upstream.bodies[-1].get("disable_fallbacks"), True)

    def test_litellm_reconnu_une_fois(self):
        upstream = Upstream("litellm")

        async def twice() -> None:
            await complete()
            await complete()

        run(upstream, provider(), twice)
        self.assertEqual(upstream.probes, 1)

    def test_autre_api_openai_rien(self):
        for call in (complete, stream):
            upstream = Upstream("absent")
            run(upstream, provider(), call)
            self.assertNotIn("disable_fallbacks", upstream.bodies[-1])

    def test_ollama_rien(self):
        upstream = Upstream("litellm")
        run(upstream, provider("ollama"), complete)
        self.assertNotIn("disable_fallbacks", upstream.bodies[-1])
        self.assertEqual(upstream.probes, 0)

    def test_injoignable_pas_retenu(self):
        upstream = Upstream("injoignable")

        async def twice() -> None:
            await complete()
            await complete()

        run(upstream, provider(), twice)
        self.assertNotIn("disable_fallbacks", upstream.bodies[-1])
        self.assertEqual(upstream.probes, 2)


if __name__ == "__main__":
    unittest.main()
