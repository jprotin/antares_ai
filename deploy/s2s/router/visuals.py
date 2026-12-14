"""Schémas : consignes au modèle quand la question en demande un (ADR 0017).

Le modèle décrit le schéma en JSON dans un bloc ```schema (nœuds, liens, groupes) ;
l'interface le vérifie puis le dessine avec Cytoscape.js (disposition ELK). Un JSON
court se valide et se répare mieux qu'une syntaxe de diagramme, et un petit modèle
local le suit mieux. À l'oral, le bloc est retiré de la voix (cf. voicecode) et affiché
sous la réponse ; la voix présente le schéma en quelques phrases.

Les consignes ne sont ajoutées que sur demande : le petit modèle local suit mieux une
consigne courte.
"""

import re

from web import normalize

WANTED = re.compile(
    r" (schema|schemas|diagramme|diagrammes|graphe|graphes|organigramme|logigramme|"
    r"dessine|dessiner|illustre|illustrer|visualise|visualiser|visuel|visuelle|"
    r"carte mentale|mind ?map|flowchart|cartographie|architecture visuelle|"
    r"arbre de decision|processus visuel|uml) "
)

# Limites reprises par l'interface (web/src/lib/schema.ts)
MAX_NODES = 40

FORMAT = f"""Format du schéma : un bloc ```schema contenant UNIQUEMENT un objet JSON :
{{"titre": "Titre court",
 "sens": "TB",
 "groupes": [{{"id": "g1", "label": "Nom du groupe"}}],
 "noeuds": [{{"id": "a", "label": "Texte court", "type": "debut", "groupe": "g1"}},
            {{"id": "b", "label": "Valide ?", "type": "decision"}}],
 "liens": [{{"de": "a", "vers": "b", "label": "ensuite"}}]}}
Règles :
- "sens" : "TB" (de haut en bas) ou "LR" (de gauche à droite, pour une frise ou une \
chaîne d'étapes) ;
- "type" d'un nœud : debut, fin, etape, decision, donnee, acteur, systeme ou note ; \
"groupe" facultatif (id d'un groupe déclaré) ; "groupes" facultatif ;
- identifiants courts sans espace (a, b, etape2) ; libellés de six mots au plus ;
- {MAX_NODES} nœuds au plus ; chaque lien relie deux identifiants déclarés ; \
"label" d'un lien facultatif ;
- carte mentale ou organigramme : un nœud racine relié à chaque idée, sens "TB" ;
- pas de commentaire ni de virgule finale dans le JSON ; un seul schéma par bloc.
Pour un planning, un diagramme de séquence ou une répartition chiffrée : un tableau \
Markdown, pas de bloc ```schema."""

SPOKEN_RULES = f"""L'utilisateur demande un schéma : l'écran l'affiche, ta voix le \
présente.
- Écris le schéma dans un bloc ```schema.
- Hors de ce bloc, présente oralement en deux à quatre phrases ce que montre l'écran et \
ce qu'il faut en retenir. Ne lis jamais le contenu du bloc et ne décris pas le JSON.
{FORMAT}"""

WRITTEN_RULES = f"""L'utilisateur demande un schéma : dessine-le dans un bloc \
```schema, puis commente-le en une ou deux phrases.
{FORMAT}"""


def wanted(question: str) -> bool:
    return bool(WANTED.search(normalize(question)))


def rules(spoken: bool) -> str:
    return SPOKEN_RULES if spoken else WRITTEN_RULES
