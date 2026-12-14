"""Consignes de schéma (visuals.py) : détection de la demande, format ```schema :
python -m unittest test_visuals (dans router/, cf. README)."""

import json
import re
import unittest

import visuals


class Wanted(unittest.TestCase):
    def test_demandes(self):
        for question in (
            "Fais-moi un schéma de l'architecture",
            "dessine le processus de recrutement",
            "Un organigramme de l'équipe ?",
            "carte mentale sur la sécurité",
            "peux-tu visualiser les étapes",
            "un diagramme des flux",
        ):
            self.assertTrue(visuals.wanted(question), question)

    def test_questions_ordinaires(self):
        for question in (
            "Quelle heure est-il ?",
            "Explique le schème narratif",
            "analyse ce texte",
            "un graphique des ventes",
        ):
            self.assertFalse(visuals.wanted(question), question)


class Rules(unittest.TestCase):
    def test_exemple_json_valide(self):
        # L'exemple du format doit être un JSON valide : le modèle le recopie
        match = re.search(r"objet JSON :\n(\{.*?\]\})\n", visuals.FORMAT, re.S)
        self.assertIsNotNone(match)
        data = json.loads(match.group(1))
        self.assertEqual(set(data), {"titre", "sens", "groupes", "noeuds", "liens"})
        ids = {n["id"] for n in data["noeuds"]}
        self.assertTrue(
            all({lien["de"], lien["vers"]} <= ids for lien in data["liens"])
        )

    def test_oral_et_ecrit(self):
        self.assertIn("Ne lis jamais le contenu du bloc", visuals.rules(spoken=True))
        self.assertNotIn("Ne lis jamais", visuals.rules(spoken=False))
        for spoken in (True, False):
            self.assertIn("```schema", visuals.rules(spoken))
            self.assertIn(f"{visuals.MAX_NODES} nœuds au plus", visuals.rules(spoken))


if __name__ == "__main__":
    unittest.main()
