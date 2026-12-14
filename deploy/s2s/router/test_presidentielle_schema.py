"""Schéma de la base « Présidentielle 2027 » (presidentielle_schema.py) : un test par
règle, sur une copie du jeu fictif (fixtures/presidentielle/demo) dans un dossier
temporaire ; les cas en défaut de fixtures/presidentielle/cas/ sont rejoués un par un.

python -m unittest test_presidentielle_schema (dans router/, cf. README).
"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from pydantic import ValidationError

import yaml  # type: ignore[import-untyped]  # stubs absents de l'image et du hook

import presidentielle
import presidentielle_schema as schema

FIXTURES = Path(__file__).parent / "fixtures" / "presidentielle"
DEMO = FIXTURES / "demo"
CAS = FIXTURES / "cas"
ALINE = "candidats/aline-fictiva.yaml"
BRUNO = "candidats/bruno-demonstra.yaml"
BANQUE = "quiz/banque.yaml"
POSITIONS = "quiz/positions.yaml"


class Jeu(unittest.TestCase):
    """Copie jetable du jeu fictif, modifiée fichier par fichier."""

    def setUp(self):
        self.dossier = Path(tempfile.mkdtemp()) / "base"
        shutil.copytree(DEMO, self.dossier)
        self.addCleanup(shutil.rmtree, self.dossier.parent)

    def lire(self, rel: str):
        return yaml.safe_load((self.dossier / rel).read_text(encoding="utf-8"))

    def ecrire(self, rel: str, data) -> None:
        text = yaml.safe_dump(
            data, explicit_start=True, sort_keys=False, allow_unicode=True, width=120
        )
        (self.dossier / rel).write_text(text, encoding="utf-8")

    def modifier(self, rel: str, change) -> None:
        data = self.lire(rel)
        change(data)
        self.ecrire(rel, data)

    def banque_modifiee(self, change) -> None:
        """Modifie la banque et refait le gel (empreinte dans la banque et la ligne
        gel_banque du journal) : seul le défaut visé reste."""
        empreinte = {}

        def avec_gel(data):
            change(data)
            empreinte["valeur"] = data["gel"]["empreinte"] = schema.empreinte_banque(
                schema.Banque.model_validate(data)
            )

        def journal(data):
            for entree in data["entrees"]:
                if entree["objet"] == "gel_banque":
                    entree["empreinte"] = empreinte["valeur"]

        self.modifier(BANQUE, avec_gel)
        self.modifier("journal.yaml", journal)

    def erreurs(self) -> list[schema.Erreur]:
        return presidentielle.controle_ensemble(self.dossier)

    def assertRefus(self, attendu: str, fichier: str | None = None) -> None:
        erreurs = self.erreurs()
        self.assertTrue(erreurs, f"aucune erreur, « {attendu} » attendu")
        for erreur in erreurs:
            self.assertIn(attendu, erreur.message, erreurs)
            if fichier:
                self.assertEqual(erreur.fichier, fichier)

    def assertValide(self) -> None:
        self.assertEqual(self.erreurs(), [])


class Fiches(Jeu):
    def test_jeu_demo_valide(self):
        self.assertValide()
        etat = presidentielle.charger(self.dossier)
        self.assertEqual(len(etat.fiches), 4)
        self.assertEqual(etat.base.jeu, "demonstration")
        for source in etat.sources.values():
            self.assertTrue(schema.domaine_fictif(source.url), source.url)

    def test_fiche_six_lignes_phares_refusee(self):
        lignes = [{"texte": f"Ligne {i}", "source_id": "aline-site"} for i in range(6)]
        self.modifier(ALINE, lambda d: d.update(lignes_phares=lignes[:5]))
        self.assertValide()
        self.modifier(ALINE, lambda d: d.update(lignes_phares=lignes))
        self.assertRefus("lignes_phares", ALINE)

    def test_description_301_caracteres_refusee(self):
        # 300 caractères dont un émoji (4 octets) : accepté ; 301 : refusé
        self.modifier(BRUNO, lambda d: d["description"].update(texte="é" * 299 + "😀"))
        self.assertValide()
        self.modifier(BRUNO, lambda d: d["description"].update(texte="é" * 300 + "😀"))
        self.assertRefus("description.texte", BRUNO)

    def test_description_nature_imposee(self):
        self.modifier(BRUNO, lambda d: d["description"].update(nature="candidat"))
        self.assertRefus("description.nature", BRUNO)

    def test_candidat_sans_declaration_refuse(self):
        self.modifier(BRUNO, lambda d: d.pop("declaration"))
        self.assertRefus("declaration", BRUNO)

    def test_statut_inconnu_refuse(self):
        self.modifier(BRUNO, lambda d: d.update(statut="pressenti"))
        self.assertRefus("statut", BRUNO)
        for statut in ("declare", "officiel", "retire", "non_qualifie"):
            self.modifier(BRUNO, lambda d: d.update(statut=statut))
            self.assertValide()

    def test_mesure_source_vote_reel_refusee(self):
        self.modifier(ALINE, lambda d: d["mesures"][0].update(source_id="aline-votes"))
        self.assertRefus("« vote_reel » interdit", ALINE)

    def test_vote_source_candidat_refuse(self):
        self.modifier(
            ALINE, lambda d: d["votes"][0].update(source_id="aline-programme")
        )
        self.assertRefus("« candidat » interdit", ALINE)

    def test_mesure_source_autre_candidat_refusee(self):
        self.modifier(
            ALINE, lambda d: d["mesures"][0].update(source_id="bruno-programme")
        )
        self.assertRefus("d'un autre candidat", ALINE)

    def test_reference_inconnue_refusee(self):
        self.modifier(ALINE, lambda d: d["mesures"][0].update(source_id="src-absente"))
        self.assertRefus("src-absente", ALINE)

    def test_reference_mesure_inconnue_refusee(self):
        self.modifier(
            POSITIONS,
            lambda d: d["positions"][0].update(mesure="mesure-absente"),
        )
        self.assertRefus("mesure-absente", POSITIONS)

    def test_fiche_publiee_a_verifier_refusee(self):
        self.modifier(BRUNO, lambda d: d["mesures"][0].update(a_verifier=True))
        self.assertRefus("a_verifier", BRUNO)

    def test_identifiant_different_du_fichier_refuse(self):
        self.modifier(BRUNO, lambda d: d.update(id="aline-fictiva"))
        self.assertRefus("différent du nom du fichier", BRUNO)

    def test_identifiant_dangereux_refuse(self):
        for ident in ("../x", "Bruno-Demonstra", "bruno demonstra", "p27:bruno", ""):
            with self.subTest(ident=ident):
                self.modifier(BRUNO, lambda d: d.update(id=ident))
                self.assertRefus("id :", BRUNO)

    def test_votes_sans_mandat_refuses(self):
        self.modifier(ALINE, lambda d: d.update(parlementaire=False))
        self.assertRefus("non parlementaire", ALINE)


class Sources(Jeu):
    def ajouter_source(self, **change):
        source = {
            "id": "source-en-trop",
            "titre": "Source ajoutée",
            "url": "https://etat.exemple.invalid/x",
            "niveau": "officiel_etat",
            "consulte_le": "2026-11-20",
            **change,
        }
        self.modifier("sources.yaml", lambda d: d["sources"].append(source))

    def test_niveau_presse_ou_reperage_refuse(self):
        for niveau in ("presse", "reperage", "repérage", "sondage"):
            with self.subTest(niveau=niveau):
                self.setUp()
                self.ajouter_source(niveau=niveau)
                self.assertRefus("niveau", "sources.yaml")

    def test_adresse_non_https_refusee(self):
        for url in (
            "http://etat.exemple.invalid/x",
            "javascript:alert(1)",
            "data:text/html,x",
            "/documents/x.pdf",
            "https:///x",
        ):
            with self.subTest(url=url):
                self.setUp()
                self.ajouter_source(url=url)
                self.assertRefus("non https", "sources.yaml")

    def test_source_candidat_sans_candidat_refusee(self):
        self.ajouter_source(niveau="candidat")
        self.assertRefus("niveau candidat sans candidat", "sources.yaml")

    def test_source_en_defaut_n_ecarte_que_ses_fiches(self):
        self.modifier(
            "sources.yaml",
            lambda d: d["sources"][1].update(url="http://aline.exemple.invalid/x"),
        )
        etat = presidentielle.charger(self.dossier)
        self.assertNotIn("aline-fictiva", etat.fiches)
        self.assertEqual(len(etat.fiches), 3)

    def test_jeu_demo_adresse_reelle_refusee(self):
        self.ajouter_source(url="https://www.example.org/programme.pdf")
        self.assertRefus("hors exemple.invalid", "sources.yaml")
        # Sous-domaine trompeur : refusé aussi
        self.setUp()
        self.ajouter_source(url="https://exemple.invalid.example.org/x")
        self.assertRefus("hors exemple.invalid", "sources.yaml")

    def test_jeu_reel_fiche_fictive_refusee(self):
        self.modifier("base.yaml", lambda d: d.update(jeu="reel"))
        erreurs = self.erreurs()
        self.assertEqual(len(erreurs), 4)
        for erreur in erreurs:
            self.assertIn("fiche fictive interdite", erreur.message)

    def test_jeu_demo_fiche_non_fictive_refusee(self):
        self.modifier(BRUNO, lambda d: d.update(fictif=False))
        self.assertRefus("fictif: true", BRUNO)


class Banque(Jeu):
    def test_dix_axes_uniques(self):
        self.modifier(BANQUE, lambda d: d.update(axes=d["axes"][:9]))
        messages = [e.message for e in self.erreurs() if e.fichier == BANQUE]
        self.assertEqual(len(messages), 1)
        self.assertIn("9 axes", messages[0])
        self.setUp()
        self.modifier(BANQUE, lambda d: d["axes"][1].update(theme="economie"))
        messages = [e.message for e in self.erreurs() if e.fichier == BANQUE]
        self.assertEqual(messages, ["axes : thèmes en double : economie"])

    def test_identifiant_de_proposition_du_theme(self):
        for ident in ("economie-1", "economie-0001", "sante-001", "Economie-001"):
            with self.subTest(ident=ident):
                self.setUp()
                self.modifier(BANQUE, lambda d: d["propositions"][1].update(id=ident))
                self.assertRefus("propositions.1", BANQUE)

    def test_proposition_d_un_theme_sans_axe_refusee(self):
        def ailleurs(d):
            d["propositions"][1].update(theme="numerique", id="numerique-001")

        self.modifier(BANQUE, ailleurs)
        self.assertRefus("thème sans axe : numerique", BANQUE)

    def test_propositions_en_double_refusees(self):
        self.modifier(BANQUE, lambda d: d["propositions"][1].update(id="economie-001"))
        self.assertRefus("propositions en double : economie-001", BANQUE)

    def test_pole_et_statut_controles(self):
        for champ, valeur in (("pole", "mixte"), ("statut", "gelee"), ("texte", "")):
            with self.subTest(champ=champ):
                self.setUp()
                self.modifier(
                    BANQUE, lambda d: d["propositions"][0].update({champ: valeur})
                )
                self.assertRefus(f"propositions.0.{champ}", BANQUE)

    def test_proposition_nom_candidat_ou_parti_ecartee_seule(self):
        for texte in (
            "Ce que propose Aline Fictiva sur l'impôt est juste.",
            "Ce que propose FICTIVA sur l'impôt est juste.",
            "Ce que propose DEMONSTRA sur l'impôt est juste.",  # sans accent, casse
            "Ce que propose A. Fictiva sur l'impôt est juste.",  # alias
            "Ce que propose AF sur l'impôt est juste.",  # initiales
            "Le Mouvement Fictivien a raison.",  # parti
            "Le MFV a raison.",  # sigle du parti
            "L'alliance démonstrative a raison.",  # parti, casse changée
        ):
            with self.subTest(texte=texte):
                self.setUp()
                self.banque_modifiee(lambda d: d["propositions"][0].update(texte=texte))
                self.assertRefus(
                    "proposition economie-001 : nom de candidat ou de parti interdit",
                    BANQUE,
                )
                # Seule la proposition en défaut est écartée : la banque reste servie
                etat = presidentielle.charger(self.dossier)
                self.assertIsNotNone(etat.banque)
                self.assertEqual(etat.propositions_ecartees, {"economie-001"})

    def test_aucun_chiffre_dans_une_proposition(self):
        for texte in (
            "L'impôt sur le revenu devrait baisser de 10 %.",
            "L'âge de départ devrait passer à 62 ans.",
            "Il faut un million de logements en 5 ans.",
            "Chaque classe devrait compter vingt élèves au plus, soit ２０.",
        ):
            with self.subTest(texte=texte):
                self.setUp()
                self.banque_modifiee(lambda d: d["propositions"][0].update(texte=texte))
                self.assertRefus("economie-001 : chiffre interdit", BANQUE)
        # Un nombre écrit en lettres n'est pas un chiffre (formulation à relire)
        self.setUp()
        self.banque_modifiee(
            lambda d: d["propositions"][0].update(
                texte="Le barème devrait compter deux tranches de plus."
            )
        )
        self.assertValide()

    def test_mot_proche_accepte(self):
        def martin(d):
            d["nom_affiche"] = "Bruno Martin"
            d["initiales"] = "LM"

        self.modifier(BRUNO, martin)
        self.banque_modifiee(
            lambda d: d["propositions"][0].update(
                texte="La Martinique devrait avoir une fiscalité propre, au sens du LMD."
            )
        )
        self.assertValide()

    def test_banque_gelee_position_modifiable(self):
        self.modifier(POSITIONS, lambda d: d["positions"][0].update(position="contre"))
        self.assertValide()

    def test_banque_gelee_modifiee_sans_correction_refusee(self):
        texte = "Le barème de l'impôt sur le revenu devrait changer."
        self.modifier(BANQUE, lambda d: d["propositions"][0].update(texte=texte))
        self.assertRefus("sans ligne de correction", BANQUE)
        self.assertIsNone(presidentielle.charger(self.dossier).banque)
        # Ligne de correction au journal, avec la nouvelle empreinte : acceptée
        nouvelle = schema.empreinte_banque(
            schema.Banque.model_validate(self.lire(BANQUE))
        )
        self.modifier(
            "journal.yaml",
            lambda d: d["entrees"].append(
                {
                    "date": "2027-02-01",
                    "objet": "correction_banque",
                    "motif": "Proposition reformulée",
                    "empreinte": nouvelle,
                }
            ),
        )
        self.assertValide()

    def test_empreinte_banque_stable(self):
        banque = schema.Banque.model_validate(self.lire(BANQUE))
        self.assertEqual(banque.gel.empreinte, schema.empreinte_banque(banque))
        # Le statut des axes et le gel n'entrent pas dans l'empreinte ; le statut d'une
        # proposition, si (la valider après le gel est une correction)
        data = self.lire(BANQUE)
        data.pop("gel")
        for axe in data["axes"]:
            axe["statut"] = "brouillon"
        autre = schema.Banque.model_validate(data)
        self.assertEqual(schema.empreinte_banque(autre), banque.gel.empreinte)
        data["propositions"][0]["statut"] = "brouillon"
        self.assertNotEqual(
            schema.empreinte_banque(schema.Banque.model_validate(data)),
            banque.gel.empreinte,
        )

    def test_barres_visibles_axes_geles_seulement(self):
        data = self.lire(BANQUE)
        data.pop("gel")
        for statuts, attendu in (
            (["brouillon"] * 10, "brouillon"),
            (["validee"] * 9 + ["brouillon"], "brouillon"),
            (["validee"] * 10, "validee"),
        ):
            for axe, statut in zip(data["axes"], statuts):
                axe["statut"] = statut
            banque = schema.Banque.model_validate(data)
            self.assertEqual(banque.axes_statut, attendu)
            self.assertFalse(banque.barres_visibles)
        banque = schema.Banque.model_validate(self.lire(BANQUE))
        self.assertEqual(banque.axes_statut, "gelee")
        self.assertTrue(banque.barres_visibles)

    def test_position_deux_fois_refusee(self):
        self.modifier(
            POSITIONS,
            lambda d: d["positions"].append(
                {
                    "proposition": "economie-001",
                    "candidat": "aline-fictiva",
                    "position": "contre",
                    "mesure": "eco-dette",
                }
            ),
        )
        self.assertRefus("deux positions", POSITIONS)

    def test_position_mesure_autre_candidat_refusee(self):
        self.modifier(
            POSITIONS,
            lambda d: d["positions"].append(
                {
                    "proposition": "education-001",
                    "candidat": "bruno-demonstra",
                    "position": "contre",
                    "mesure": "educ-classes",
                }
            ),
        )
        self.assertRefus("absente de la fiche bruno-demonstra", POSITIONS)

    def test_position_mesure_autre_theme_admise(self):
        # Une mesure publiée d'un autre thème peut justifier une position (citation
        # explicite sur le sujet : relecture humaine, le thème n'est pas contrôlé)
        self.modifier(
            POSITIONS,
            lambda d: d["positions"].append(
                {
                    "proposition": "travail-001",
                    "candidat": "aline-fictiva",
                    "position": "pour",
                    "mesure": "eco-impot",
                }
            ),
        )
        self.assertValide()
        etat = presidentielle.charger(self.dossier)
        self.assertIn(
            ("travail-001", "aline-fictiva", "eco-impot"),
            {(p.proposition, p.candidat, p.mesure) for p in etat.positions},
        )

    def test_position_inconnue_refusee(self):
        for champ, valeur, attendu in (
            ("position", "neutre", "positions.0.position"),
            ("proposition", "economie-099", "proposition « economie-099 » inconnue"),
            ("candidat", "zoe-inconnue", "candidat « zoe-inconnue » inconnu"),
            ("mesure", "mesure-absente", "mesure-absente"),
        ):
            with self.subTest(champ=champ):
                self.setUp()
                self.modifier(
                    POSITIONS, lambda d: d["positions"][0].update({champ: valeur})
                )
                self.assertRefus(attendu, POSITIONS)
                # Position en défaut écartée seule (sauf fichier illisible)
                if champ != "position":
                    etat = presidentielle.charger(self.dossier)
                    self.assertEqual(len(etat.positions), 35)


class Tirage(Jeu):
    """Règle anti-détection : tirable si validée, au moins 2 « pour » et 1 « contre »
    parmi les participants ; entre les tours, les 2 qualifiés s'opposent."""

    def tirable(self, proposition: str) -> bool:
        etat = presidentielle.relire(self.dossier)
        assert etat.banque is not None
        found = etat.banque.proposition(proposition)
        assert found is not None
        return presidentielle.tirage(etat, found)["tirable"]

    MESURES = {
        "aline-fictiva": "sante-installation",
        "bruno-demonstra": "sante-aides",
        "carla-exemplia": "sante-centres",
    }

    def sens(self, proposition: str, positions: dict[str, str]) -> None:
        def change(d):
            garde = [p for p in d["positions"] if p["proposition"] != proposition]
            d["positions"] = garde + [
                {
                    "proposition": proposition,
                    "candidat": slug,
                    "position": valeur,
                    "mesure": self.MESURES[slug],
                }
                for slug, valeur in positions.items()
            ]

        self.modifier(POSITIONS, change)

    def test_regle_deux_pour_un_contre(self):
        a, b, c = self.MESURES
        for positions, attendu in (
            ({a: "pour", b: "pour", c: "contre"}, True),
            ({a: "pour", b: "contre", c: "contre"}, False),
            ({a: "pour", b: "pour", c: "pour"}, False),
            ({a: "pour", b: "contre"}, False),
            ({a: "pour", c: "pour"}, False),
            ({}, False),
        ):
            with self.subTest(positions=positions):
                self.sens("sante-001", positions)
                self.assertEqual(self.tirable("sante-001"), attendu)

    def test_candidat_retire_ne_compte_pas(self):
        # economie-004 : Gaston (retiré) et Bruno pour, Carla contre
        self.assertFalse(self.tirable("economie-004"))
        self.modifier(
            "candidats/gaston-fictorin.yaml", lambda d: d.update(statut="declare")
        )
        self.assertTrue(self.tirable("economie-004"))

    def test_brouillon_ou_ecartee_jamais_tirable(self):
        self.assertTrue(self.tirable("sante-001"))
        self.banque_modifiee(lambda d: d["propositions"][8].update(statut="brouillon"))
        self.assertFalse(self.tirable("sante-001"))
        self.setUp()
        self.banque_modifiee(
            lambda d: d["propositions"][8].update(texte="Comme Fictiva, au fond.")
        )
        self.assertFalse(self.tirable("sante-001"))

    def test_entre_tours_qualifies_opposes(self):
        def entre_tours(d):
            d.update(
                phase="entre_tours", qualifies=["aline-fictiva", "bruno-demonstra"]
            )

        self.modifier("base.yaml", entre_tours)
        # Les 2 qualifiés s'opposent : tirable (Carla ne compte plus)
        self.assertTrue(self.tirable("sante-001"))
        self.assertTrue(self.tirable("ecologie-001"))
        # Même position, ou un seul des deux : non tirable
        self.assertFalse(self.tirable("economie-001"))
        self.assertFalse(self.tirable("securite-001"))
        etat = presidentielle.relire(self.dossier)
        self.assertEqual(
            presidentielle.regle_tirable(etat), presidentielle.REGLE_TIRABLE_ENTRE_TOURS
        )


ANCIENNE = "---\naxes_statut: brouillon\nthemes: []\n"


class AncienFormat(Jeu):
    def test_grille_seule_message_clair(self):
        (self.dossier / BANQUE).unlink()
        (self.dossier / POSITIONS).unlink()
        (self.dossier / "quiz/grille.yaml").write_text(ANCIENNE, encoding="utf-8")
        (self.dossier / "quiz/rattachements.yaml").write_text(
            "---\nrattachements: []\n", encoding="utf-8"
        )
        erreurs = {e.fichier: e.message for e in self.erreurs()}
        self.assertEqual(
            erreurs["quiz/grille.yaml"],
            "grille ancien format, remplacée par la banque (quiz/banque.yaml)",
        )
        self.assertIn("remplacés par les positions", erreurs["quiz/rattachements.yaml"])
        etat = presidentielle.charger(self.dossier)
        self.assertIsNone(etat.banque)
        # L'ancienne grille n'est plus lue : thèmes des mesures non vérifiés
        self.assertIn(presidentielle.BANQUE_ABSENTE, erreurs[BANQUE])
        self.assertEqual(len(etat.fiches), 4)

    def test_grille_a_cote_de_la_banque_a_retirer(self):
        (self.dossier / "quiz/grille.yaml").write_text(ANCIENNE, encoding="utf-8")
        erreurs = self.erreurs()
        self.assertEqual(len(erreurs), 1)
        self.assertTrue(erreurs[0].message.endswith(presidentielle.ANCIEN_A_RETIRER))
        self.assertIsNotNone(presidentielle.charger(self.dossier).banque)


class Lecture(Jeu):
    def test_cle_en_double_detectee(self):
        path = self.dossier / BRUNO
        path.write_text(
            path.read_text(encoding="utf-8") + "statut: officiel\n", encoding="utf-8"
        )
        self.assertRefus("clé en double « statut »", BRUNO)

    def test_yaml_illisible_erreur_claire(self):
        (self.dossier / BRUNO).write_text("id: [bruno\nstatut: : :\n", encoding="utf-8")
        erreurs = self.erreurs()
        self.assertEqual(len(erreurs), 1)
        self.assertEqual(erreurs[0].fichier, BRUNO)
        self.assertIn("YAML invalide", erreurs[0].message)
        (self.dossier / BRUNO).write_bytes(b"\xff\xfe\x00")
        self.assertRefus("illisible", BRUNO)

    def test_liste_blanche_entree_hors_gemma_refusee(self):
        for name in (
            "claude/sonnet",
            "olala-mini",
            "local-gemma",
            "ollama/gemma4:e4b-long",
            "gemma4:e4b",
            "Ollama/gemma4:e4b",
        ):
            with self.subTest(modele=name):
                self.modifier(
                    "base.yaml",
                    lambda d: d["assistant"].update(modeles_autorises=[name]),
                )
                self.assertRefus("seul <fournisseur>/gemma4:e4b", "base.yaml")
        self.modifier(
            "base.yaml",
            lambda d: d["assistant"].update(modeles_autorises=["ollama/gemma4:e4b"]),
        )
        self.assertValide()

    def test_liste_blanche_par_defaut(self):
        self.modifier("base.yaml", lambda d: d.pop("assistant"))
        etat = presidentielle.charger(self.dossier)
        self.assertEqual(
            etat.base.assistant.modeles_autorises, schema.MODELES_PAR_DEFAUT
        )

    def test_cle_inconnue_refusee(self):
        self.modifier(BRUNO, lambda d: d.update(couleur="rouge"))
        self.assertRefus("couleur", BRUNO)


class Pieges(Jeu):
    """YAML piégé : erreur nommée, jamais d'exception."""

    def test_cle_non_hashable_refusee(self):
        (self.dossier / BRUNO).write_text("? [a, b]\n: 1\n", encoding="utf-8")
        self.assertRefus("clé non hashable", BRUNO)
        etat = presidentielle.charger(self.dossier)
        self.assertEqual(len(etat.fiches), 3)

    def test_imbrication_excessive_refusee(self):
        (self.dossier / "journal.yaml").write_text(
            "[" * 5000 + "]" * 5000 + "\n", encoding="utf-8"
        )
        erreurs = self.erreurs()
        journal = [e for e in erreurs if e.fichier == "journal.yaml"]
        self.assertEqual(len(journal), 1)
        self.assertIn("structure refusée", journal[0].message)
        # Sans journal, le gel n'est plus prouvé : banque refusée, fiches servies
        self.assertIsNone(presidentielle.charger(self.dossier).banque)
        self.assertEqual(len(presidentielle.charger(self.dossier).fiches), 4)

    def test_banque_absente_sans_mesure_rien_a_signaler(self):
        # Base réelle à ses débuts : ni banque ni mesure, aucun avertissement
        (self.dossier / BANQUE).unlink()
        (self.dossier / POSITIONS).unlink()
        for fiche in (self.dossier / "candidats").glob("*.yaml"):
            fiche.unlink()
        self.assertEqual(self.erreurs(), [])

    def test_lire_yaml_attrape_les_erreurs_de_construction(self):
        path = self.dossier / "x.yaml"
        for texte in ("? {a: 1}\n: 2\n", "a: !!python/object:os.system x\n"):
            with self.subTest(texte=texte):
                path.write_text(texte, encoding="utf-8")
                with self.assertRaises(schema.ErreurFichier):
                    schema.lire_yaml(path, "x.yaml")


class Gel(Jeu):
    def test_axes_geles_sans_gel_refuses(self):
        self.modifier(BANQUE, lambda d: d.pop("gel"))
        self.assertRefus("axes gelés sans gel de la banque", BANQUE)

        def valides(d):
            for axe in d["axes"]:
                axe["statut"] = "validee"

        self.modifier(BANQUE, valides)
        self.assertValide()

    def test_gel_avec_un_axe_non_gele_refuse(self):
        self.modifier(BANQUE, lambda d: d["axes"][3].update(statut="validee"))
        self.assertRefus("banque gelée avec des axes non gelés", BANQUE)

    def test_gel_sans_ligne_gel_banque_refuse(self):
        self.modifier(
            "journal.yaml",
            lambda d: d.update(
                entrees=[e for e in d["entrees"] if e["objet"] != "gel_banque"]
            ),
        )
        self.assertRefus("gel sans ligne gel_banque", BANQUE)

    def test_gel_banque_empreinte_differente_refusee(self):
        def autre(d):
            for entree in d["entrees"]:
                if entree["objet"] == "gel_banque":
                    entree["empreinte"] = "sha256:" + "0" * 64

        self.modifier("journal.yaml", autre)
        self.assertRefus("gel sans ligne gel_banque", BANQUE)

    def test_gel_banque_sans_empreinte_refuse(self):
        def sans(d):
            for entree in d["entrees"]:
                entree.pop("empreinte", None)

        self.modifier("journal.yaml", sans)
        erreurs = self.erreurs()
        self.assertIn("gel_banque sans empreinte", erreurs[0].message)
        self.assertEqual(erreurs[0].fichier, "journal.yaml")

    def test_anciennes_lignes_du_journal_lisibles(self):
        # Journal d'une base passée par l'ancien quiz à grille fixe
        self.modifier(
            "journal.yaml",
            lambda d: d["entrees"].extend(
                [
                    {"date": "2026-11-01", "objet": "rattachement", "motif": "Ancien"},
                    {
                        "date": "2026-11-02",
                        "objet": "gel_grille",
                        "motif": "Ancien gel",
                        "empreinte": "sha256:" + "1" * 64,
                    },
                ]
            ),
        )
        self.assertValide()

    def test_correction_datee_avant_le_gel_ignoree(self):
        texte = "Le barème de l'impôt sur le revenu devrait changer."
        self.modifier(BANQUE, lambda d: d["propositions"][0].update(texte=texte))
        nouvelle = schema.empreinte_banque(
            schema.Banque.model_validate(self.lire(BANQUE))
        )
        # Gel le 2026-11-20 : une correction antidatée ne compte pas ; une du jour même
        # du gel, si (retouche juste après le gel)
        for date, compte in (("2026-11-19", False), ("2026-11-20", True)):
            with self.subTest(date=date):
                self.setUp()
                self.modifier(
                    BANQUE, lambda d: d["propositions"][0].update(texte=texte)
                )
                self.modifier(
                    "journal.yaml",
                    lambda d, date=date: d["entrees"].append(
                        {
                            "date": date,
                            "objet": "correction_banque",
                            "motif": "Antidatée ou du jour du gel",
                            "empreinte": nouvelle,
                        }
                    ),
                )
                if compte:
                    self.assertValide()
                else:
                    self.assertRefus("sans ligne de correction", BANQUE)


class NomsInterdits(Jeu):
    def test_nom_d_une_fiche_ecartee_interdit(self):
        # Fiche en défaut (statut inconnu) : son nom reste interdit dans la banque
        self.modifier(BRUNO, lambda d: d.update(statut="pressenti"))
        self.banque_modifiee(
            lambda d: d["propositions"][0].update(
                texte="Ce que propose Démonstra sur l'impôt est juste."
            )
        )
        messages = [e.message for e in self.erreurs() if e.fichier == BANQUE]
        self.assertEqual(len(messages), 1)
        self.assertIn("nom de candidat ou de parti interdit", messages[0])

    def test_nom_d_une_fiche_illisible_interdit_si_lisible(self):
        path = self.dossier / BRUNO
        path.write_text(
            path.read_text(encoding="utf-8").replace("version: 1", "version: zero"),
            encoding="utf-8",
        )
        self.banque_modifiee(
            lambda d: d["propositions"][0].update(texte="Il faut faire comme BD.")
        )
        self.assertTrue(
            any(
                "interdit (BD)" in e.message
                for e in self.erreurs()
                if e.fichier == BANQUE
            )
        )

    def test_libelles_poles_et_mots_cles_controles(self):
        for champ, change in (
            ("libellé", lambda d: d["axes"][0].update(libelle="Économie Fictiva")),
            ("pôle A", lambda d: d["axes"][0].update(pole_a="comme Fictorin")),
            ("pôle B", lambda d: d["axes"][0].update(pole_b="comme le MFV")),
            ("mot-clé", lambda d: d["axes"][0]["mots_cles"].append("Exemplia")),
        ):
            with self.subTest(champ=champ):
                self.setUp()
                self.banque_modifiee(change)
                self.assertRefus(f"axe economie, {champ}", BANQUE)
                # Axe en défaut : toute la banque est refusée
                self.assertIsNone(presidentielle.charger(self.dossier).banque)

    def test_prenom_seul_accepte_nom_de_famille_refuse(self):
        """Choix : seuls le nom complet, le nom de famille (dernier mot), les alias et
        les initiales sont interdits ; un prénom seul est un mot courant."""
        self.modifier(BRUNO, lambda d: d.update(nom_affiche="Marine Exemplaire"))
        self.banque_modifiee(
            lambda d: d["propositions"][-1].update(
                texte="La Marine nationale devrait coopérer davantage en Europe."
            )
        )
        self.assertValide()
        self.banque_modifiee(
            lambda d: d["propositions"][-1].update(
                texte="Ce que veut Exemplaire pour l'Europe est juste."
            )
        )
        self.assertRefus("interdit (Exemplaire)", BANQUE)


class ThemesSansBanque(Jeu):
    def test_banque_en_defaut_themes_relus(self):
        # Banque en défaut mais lisible : ses thèmes servent encore à vérifier les mesures
        self.modifier(BANQUE, lambda d: d["propositions"][0].update(pole="mixte"))
        self.modifier(BRUNO, lambda d: d["mesures"][0].update(theme="theme-invente"))
        erreurs = self.erreurs()
        self.assertTrue(
            any(e.fichier == BRUNO and "theme-invente" in e.message for e in erreurs)
        )

    def test_banque_absente_verification_signalee(self):
        (self.dossier / BANQUE).unlink()
        erreurs = self.erreurs()
        self.assertEqual(
            [(e.fichier, "non vérifiés" in e.message) for e in erreurs],
            [(BANQUE, True)],
        )
        self.assertEqual(len(presidentielle.charger(self.dossier).fiches), 4)


class ThemesHorsQuiz(Jeu):
    """Thèmes des fiches hors quiz (ADR 0016) : admis pour les mesures et les votes,
    interdits dans la banque et dans une position."""

    def test_mesures_hors_quiz_du_jeu_fictif_admises(self):
        self.assertValide()
        etat = presidentielle.charger(self.dossier)
        themes = {m.theme for m in etat.fiches["aline-fictiva"].mesures}
        self.assertLessEqual(set(presidentielle.THEMES_HORS_QUIZ), themes)
        self.assertEqual(presidentielle.THEMES_HORS_QUIZ, ("culture", "solidarites"))
        banque = {a.theme for a in etat.banque.axes}
        self.assertFalse(banque & set(presidentielle.THEMES_HORS_QUIZ))

    def test_vote_hors_quiz_admis(self):
        self.modifier(ALINE, lambda d: d["votes"][0].update(theme="solidarites"))
        self.assertValide()

    def test_theme_inconnu_toujours_refuse(self):
        self.modifier(ALINE, lambda d: d["mesures"][0].update(theme="numerique"))
        self.assertRefus("thème « numerique » inconnu", ALINE)

    def test_banque_avec_theme_hors_quiz_refusee(self):
        ancien = self.lire(BANQUE)["axes"][-1]["theme"]

        def culture(data):
            data["axes"][-1]["theme"] = "culture"
            for proposition in data["propositions"]:
                if proposition["theme"] == ancien:
                    proposition["theme"] = "culture"
                    proposition["id"] = proposition["id"].replace(ancien, "culture")

        # Aucune mesure ni aucune position sur l'ancien thème dans ce test
        self.modifier(
            POSITIONS,
            lambda d: d.update(
                positions=[
                    p for p in d["positions"] if not p["proposition"].startswith(ancien)
                ]
            ),
        )
        for path in (self.dossier / "candidats").glob("*.yaml"):
            rel = f"candidats/{path.name}"
            self.modifier(
                rel,
                lambda d: d.update(
                    mesures=[m for m in d["mesures"] if m["theme"] != ancien],
                    votes=[v for v in d.get("votes") or [] if v.get("theme") != ancien],
                ),
            )
        self.banque_modifiee(culture)
        erreurs = self.erreurs()
        self.assertIn(
            "axe culture : thème des fiches hors quiz, interdit",
            [e.message for e in erreurs if e.fichier == BANQUE],
        )
        self.assertIsNone(presidentielle.charger(self.dossier).banque)

    def test_position_mesure_hors_quiz_admise(self):
        # Mesure culture ou solidarites : peut justifier une position comme une autre
        self.modifier(
            POSITIONS,
            lambda d: d["positions"].extend(
                [
                    {
                        "proposition": "immigration-001",
                        "candidat": "aline-fictiva",
                        "position": "pour",
                        "mesure": "culture-musees",
                    },
                    {
                        "proposition": "immigration-002",
                        "candidat": "aline-fictiva",
                        "position": "contre",
                        "mesure": "solidarites-aidants",
                    },
                ]
            ),
        )
        self.assertValide()
        # Mesure d'un autre candidat : toujours refusée, quel que soit le thème
        self.modifier(
            POSITIONS,
            lambda d: d["positions"].append(
                {
                    "proposition": "europe-001",
                    "candidat": "bruno-demonstra",
                    "position": "pour",
                    "mesure": "culture-musees",
                }
            ),
        )
        self.assertRefus("absente de la fiche bruno-demonstra", POSITIONS)

    def test_banque_en_defaut_mesures_hors_quiz_non_signalees(self):
        self.modifier(BANQUE, lambda d: d["propositions"][0].update(pole="mixte"))
        erreurs = self.erreurs()
        self.assertTrue(erreurs)
        self.assertFalse(
            [e for e in erreurs if "culture" in e.message or "solidarites" in e.message]
        )

    def test_themes_admis(self):
        self.assertIsNone(schema.themes_admis(None))
        self.assertEqual(
            schema.themes_admis({"economie"}), {"economie", "culture", "solidarites"}
        )


class LiensSymboliques(Jeu):
    def test_lien_symbolique_ignore(self):
        dehors = self.dossier.parent / "dehors.yaml"
        dehors.write_text(
            (self.dossier / BRUNO)
            .read_text(encoding="utf-8")
            .replace("bruno-demonstra", "zoe-lien"),
            encoding="utf-8",
        )
        (self.dossier / "candidats" / "zoe-lien.yaml").symlink_to(dehors)
        (self.dossier / "candidats" / "bruno-bis.yaml").symlink_to(self.dossier / BRUNO)
        etat = presidentielle.charger(self.dossier)
        self.assertNotIn("zoe-lien", etat.fiches)
        self.assertEqual(len(etat.fiches), 4)
        refuses = sorted(
            e.fichier for e in etat.erreurs if "lien symbolique" in e.message
        )
        self.assertEqual(
            refuses, ["candidats/bruno-bis.yaml", "candidats/zoe-lien.yaml"]
        )
        self.assertNotIn(
            "candidats/zoe-lien.yaml", presidentielle.fichiers_publies(self.dossier)
        )

    def test_fichier_de_base_hors_du_dossier_ignore(self):
        (self.dossier / "journal.yaml").unlink()
        (self.dossier / "journal.yaml").symlink_to(DEMO / "journal.yaml")
        etat = presidentielle.charger(self.dossier)
        self.assertIn("journal.yaml", [e.fichier for e in etat.erreurs])
        self.assertEqual(etat.journal, [])


class Cas(unittest.TestCase):
    def test_chaque_cas_donne_l_erreur_attendue(self):
        attendus = yaml.safe_load((CAS / "attendus.yaml").read_text(encoding="utf-8"))
        listes = {c["fichier"] for c in attendus["cas"]}
        # Les pièges que les hooks YAML refuseraient sont en .txt
        presents = {p.name for p in [*CAS.glob("*.yaml"), *CAS.glob("*.txt")]}
        presents -= {"attendus.yaml"}
        self.assertEqual(listes, presents)
        for cas in attendus["cas"]:
            with self.subTest(cas=cas["fichier"]):
                dossier = Path(tempfile.mkdtemp()) / "base"
                self.addCleanup(shutil.rmtree, dossier.parent)
                shutil.copytree(DEMO, dossier)
                shutil.copyfile(CAS / cas["fichier"], dossier / cas["cible"])
                erreurs = presidentielle.controle_ensemble(dossier)
                self.assertTrue(erreurs)
                # Jeu réel : l'erreur porte sur chaque fiche fictive, pas sur base.yaml
                fichier = cas.get("erreur_dans", cas["cible"])
                # Conséquences attendues ailleurs (ex. gel invérifiable sans journal)
                ignorer = tuple(cas.get("ignorer", []))
                visees = [e for e in erreurs if not e.fichier.startswith(ignorer)]
                self.assertTrue(visees)
                for erreur in visees:
                    self.assertTrue(erreur.fichier.startswith(fichier), erreur)
                    self.assertIn(cas["erreur"], erreur.message)


class RetraitsErreur(unittest.TestCase):
    """Journal : mesures retirées pour erreur (publier --retrait-erreur)."""

    ENTREE = {
        "date": "2026-11-21",
        "objet": "fiche",
        "cible": "carla-exemplia",
        "version": 3,
        "motif": "Erreur de saisie corrigée",
    }

    def test_retraits_d_une_fiche_acceptes(self):
        entree = schema.EntreeJournal.model_validate(
            {**self.ENTREE, "retraits_erreur": ["sante-centres"]}
        )
        self.assertEqual(entree.retraits_erreur, ["sante-centres"])
        sans = schema.EntreeJournal.model_validate(self.ENTREE)
        self.assertIsNone(sans.retraits_erreur)

    def test_retraits_mal_formes_refuses(self):
        cas = (
            ({"retraits_erreur": []}, "vide"),
            ({"retraits_erreur": ["a", "a"]}, "en double"),
            ({"retraits_erreur": ["Sante"]}, "pattern"),
            ({"objet": "base", "cible": None, "retraits_erreur": ["a"]}, "réservé"),
            ({"version": None, "retraits_erreur": ["a"]}, "réservé"),
        )
        for champs, attendu in cas:
            with self.subTest(champs=champs):
                with self.assertRaisesRegex(ValidationError, attendu):
                    schema.EntreeJournal.model_validate({**self.ENTREE, **champs})


class ExplicationEtExemples(unittest.TestCase):
    PROPOSITION = {
        "id": "economie-001",
        "theme": "economie",
        "texte": "Le barème de l'impôt devrait changer.",
        "pole": "a",
    }

    def test_exemples_toujours_en_paire(self):
        p = schema.Proposition.model_validate(
            {
                **self.PROPOSITION,
                "explication": "Le barème fixe la part prélevée.",
                "exemples": {"partisans": "Un effet.", "opposants": "Une objection."},
            }
        )
        self.assertEqual(p.exemples.opposants, "Une objection.")
        with self.assertRaisesRegex(ValidationError, "opposants"):
            schema.Proposition.model_validate(
                {**self.PROPOSITION, "exemples": {"partisans": "Un effet."}}
            )

    def test_champs_absents_sans_effet_sur_l_empreinte(self):
        banque = yaml.safe_load(
            (DEMO / "quiz" / "banque.yaml").read_text(encoding="utf-8")
        )
        lue = schema.Banque.model_validate(banque)
        self.assertEqual(schema.empreinte_banque(lue), banque["gel"]["empreinte"])
        banque["propositions"][0]["explication"] = "Une explication."
        modifiee = schema.Banque.model_validate(banque)
        self.assertNotEqual(
            schema.empreinte_banque(modifiee), banque["gel"]["empreinte"]
        )


class SchemasJson(unittest.TestCase):
    def test_schemas_json_synchronises(self):
        attendus = schema.schemas_json()
        dossier = FIXTURES / "schemas"
        presents = {p.name for p in dossier.glob("*.schema.json")}
        self.assertEqual(presents, {f"{nom}.schema.json" for nom in attendus})
        for nom, attendu in attendus.items():
            with self.subTest(schema=nom):
                ecrit = json.loads(
                    (dossier / f"{nom}.schema.json").read_text(encoding="utf-8")
                )
                self.assertEqual(
                    ecrit,
                    attendu,
                    "schéma JSON périmé : python presidentielle_schema.py",
                )


if __name__ == "__main__":
    unittest.main()
