"""Réponse vocale : texte à afficher (Markdown d'origine sans les blocs de code) remis avec
les blocs, le moteur vocal retirant le Markdown de la transcription :
python -m unittest test_voicecode_text (dans router/, cf. README)."""

import asyncio
import json
import unittest
from unittest import mock

import claude
import voicecode

ANSWER = "## Bilan\n\n**Gras** et `ls` :\n\n```bash\nls -l\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |"
SHOWN = "## Bilan\n\n**Gras** et `ls` :\n\n\n\n| A | B |\n|---|---|\n| 1 | 2 |"


def sse(pieces: list[str]) -> list[bytes]:
    chunks = [
        b"data: "
        + json.dumps({"choices": [{"delta": {"content": p}}]}).encode()
        + b"\n\n"
        for p in pieces
    ]
    chunks.append(b'data: {"choices": [{"delta": {}, "finish_reason": "stop"}]}\n\n')
    chunks.append(b"data: [DONE]\n\n")
    return chunks


async def drain(chunks: list[bytes], on_blocks) -> str:
    async def source():
        for chunk in chunks:
            yield chunk

    spoken = ""
    async for out in voicecode.filter_sse(source(), on_blocks):
        for line in out.split(b"\n"):
            if line.startswith(b"data: {"):
                for choice in json.loads(line[6:])["choices"]:
                    spoken += choice.get("delta", {}).get("content") or ""
    return spoken


class ShownText(unittest.TestCase):
    def test_flux_texte_affiche_sans_les_blocs(self):
        received = []
        # Morceaux coupés au milieu des délimiteurs
        pieces = [ANSWER[i : i + 7] for i in range(0, len(ANSWER), 7)]
        spoken = asyncio.run(
            drain(sse(pieces), lambda b, t, _s: received.append((b, t)))
        )
        self.assertEqual(len(received), 1)
        blocks, shown = received[0]
        self.assertEqual(blocks, [{"lang": "bash", "code": "ls -l"}])
        self.assertEqual(shown, SHOWN)
        # La voix ne reçoit ni le code ni les accents graves
        self.assertNotIn("ls -l", spoken)
        self.assertNotIn("`", spoken)

    def test_claude_texte_affiche(self):
        received = []

        async def run():
            with mock.patch.object(claude, "ask", mock.AsyncMock(return_value=ANSWER)):
                async for _ in claude.stream_reply(
                    "claude:sonnet",
                    [],
                    on_done=lambda s: None,
                    on_blocks=lambda b, t, _s: received.append((b, t)),
                ):
                    pass

        asyncio.run(run())
        self.assertEqual(received, [([{"lang": "bash", "code": "ls -l"}], SHOWN)])

    def test_bloc_markdown_affiche_a_sa_place(self):
        answer = (
            "Voici le tableau.\n\n```markdown\n| A | B |\n|---|---|\n| 1 | 2 |\n```\n\n"
            "Puis du code :\n```bash\nls\n```\nFin."
        )
        received = []
        pieces = [answer[i : i + 5] for i in range(0, len(answer), 5)]
        spoken = asyncio.run(
            drain(sse(pieces), lambda b, t, s: received.append((b, t, s)))
        )
        blocks, shown, said = received[0]
        self.assertEqual(said, spoken)
        self.assertEqual(blocks, [{"lang": "bash", "code": "ls"}])
        self.assertIn("| A | B |\n|---|---|\n| 1 | 2 |", shown)
        self.assertNotIn("```", shown)
        # Ordre gardé : phrase, tableau, phrase, (code à part), fin
        self.assertLess(shown.index("Voici"), shown.index("| A |"))
        self.assertLess(shown.index("| A |"), shown.index("Puis du code"))
        self.assertTrue(shown.rstrip().endswith("Fin."))
        # Ni le tableau ni le code ne sont dits
        self.assertNotIn("|", spoken)
        self.assertNotIn("ls", spoken.replace("Fin.", ""))

    def test_reponse_sans_markdown_inchangee(self):
        received = []
        asyncio.run(
            drain(sse(["Bonjour. ", "Ça va ?"]), lambda b, t, _s: received.append(t))
        )
        self.assertEqual(received, ["Bonjour. Ça va ?"])


if __name__ == "__main__":
    unittest.main()
