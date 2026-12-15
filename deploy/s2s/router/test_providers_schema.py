"""providers.complete : schéma JSON imposé (Ollama `format`, OpenAI `json_schema`) et
repli en simple mode JSON quand le fournisseur refuse le schéma."""

import asyncio
import json
import unittest
from types import SimpleNamespace
from unittest import mock

import httpx

import providers

SCHEMA = {"type": "object", "properties": {"items": {"type": "array"}}}


def run(kind: str, handler, **kwargs) -> tuple[str, list[dict]]:
    bodies: list[dict] = []

    def record(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(404)  # /model/info : pas un LiteLLM
        bodies.append(json.loads(request.content))
        return handler(request, len(bodies))

    providers.invalidate()
    provider = SimpleNamespace(type=kind, url="http://fournisseur", cut_reasoning=False)
    fake = httpx.AsyncClient(
        base_url="http://fournisseur", transport=httpx.MockTransport(record)
    )
    with (
        mock.patch.object(providers, "resolve", return_value=(provider, "m")),
        mock.patch.object(providers, "client", return_value=fake),
    ):
        text = asyncio.run(providers.complete("p/m", [], json_mode=True, **kwargs))
    return text, bodies


def openai_ok(_request, _n):
    return httpx.Response(200, json={"choices": [{"message": {"content": "{}"}}]})


class Schema(unittest.TestCase):
    def test_ollama_format_schema(self):
        def ollama(_request, _n):
            return httpx.Response(200, json={"message": {"content": "{}"}})

        _, bodies = run("ollama", ollama, schema=SCHEMA)
        self.assertEqual(bodies[0]["format"], SCHEMA)
        _, bodies = run("ollama", ollama)
        self.assertEqual(bodies[0]["format"], "json")

    def test_openai_json_schema(self):
        _, bodies = run("openai", openai_ok, schema=SCHEMA)
        self.assertEqual(len(bodies), 1)
        response_format = bodies[0]["response_format"]
        self.assertEqual(response_format["type"], "json_schema")
        self.assertEqual(response_format["json_schema"]["schema"], SCHEMA)
        _, bodies = run("openai", openai_ok)
        self.assertEqual(bodies[0]["response_format"], {"type": "json_object"})

    def test_schema_refuse_repli_json(self):
        def refuse_first(request, n):
            if n == 1:
                return httpx.Response(400, json={"error": "json_schema"})
            return openai_ok(request, n)

        text, bodies = run("openai", refuse_first, schema=SCHEMA)
        self.assertEqual(text, "{}")
        self.assertEqual(len(bodies), 2)
        self.assertEqual(bodies[1]["response_format"], {"type": "json_object"})


if __name__ == "__main__":
    unittest.main()
