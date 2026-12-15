# 0017 — Schémas des réponses : JSON du modèle dessiné par Cytoscape.js

- **Status** : accepted (retours visuels validés par l'utilisateur le 2026-12-15)
- **Date** : 2026-12-14
- **Auteur(s)** : jprotin
- **Tags** : interface, schémas, modèle

> **En bref** — Quand l'utilisateur demande un schéma, le modèle le décrit en JSON
> (nœuds typés, liens, groupes) dans un bloc ` ```schema ` ; l'interface le vérifie puis
> le dessine avec Cytoscape.js 3.33.1 et la disposition ELK. Pas de syntaxe de
> diagramme à faire écrire au modèle, rien à exécuter, rendu aux couleurs du thème.

## Contexte

L'utilisateur veut des schémas « beaucoup plus pro » et a choisi Cytoscape.js 3.33.1.
Le rendu Mermaid de `feature/chat-enrichi` (iframe isolée, réparation de syntaxe par le
modèle) n'a jamais été fusionné et ne s'applique plus à l'interface actuelle : l'app en
service ne dessinait aucun schéma. Contraintes : CSP stricte (`script-src 'self'`,
`style-src 'self'`, ni `eval` ni style en ligne), petit modèle local (gemma4:e4b) qui
se trompe souvent de syntaxe, interface hors ligne.

## Options envisagées

| Option                    | En une phrase                                   | Avantage                                         | Inconvénient                                                     |
| ------------------------- | ----------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------- |
| 1. JSON + Cytoscape + ELK | Le modèle décrit le graphe, l'interface dessine | Validation et réparation simples, rendu maîtrisé | Graphes seulement (pas de séquence, de planning, de camembert)   |
| 2. Reprendre Mermaid      | Port de `chat-enrichi`                          | Nombreux types de diagrammes                     | Syntaxe fragile avec un petit modèle, iframe, rendu moins soigné |
| 3. Cytoscape et Mermaid   | Graphes en Cytoscape, autres types en Mermaid   | Couverture complète                              | Deux chaînes de rendu à maintenir                                |

## Décision

**Option 1**, Mermaid laissé de côté pour l'instant (option 3 possible plus tard).

- `router/visuals.py` : consignes ajoutées au prompt seulement quand la question demande
  un schéma (mots « schéma », « dessine », « organigramme », « carte mentale »…), à
  l'écrit comme à l'oral. Format : `titre`, `sens` (TB ou LR), `groupes`, `noeuds`
  (`debut`, `fin`, `etape`, `decision`, `donnee`, `acteur`, `systeme`, `note`),
  `liens` ; 40 nœuds au plus. Planning, séquence et répartition chiffrée : tableau
  Markdown.
- À l'oral, le bloc est retiré de la voix par le filtre existant (`voicecode`) et
  affiché sous la réponse ; la voix présente le schéma en quelques phrases.
- `web/src/lib/schema.ts` : lecture tolérante (clés anglaises, virgules finales,
  guillemets typographiques, accolades finales oubliées, nœud cité mais non déclaré) ;
  illisible : le code est montré avec la raison, jamais un schéma deviné.
- `SchemaView` (shadcn `Button`, `Dialog`) : schéma ajusté à la largeur du fil (un
  schéma horizontal trop large y est redisposé de haut en bas), plein écran avec zoom
  et déplacement, export PNG, données JSON à la demande, description textuelle pour les
  lecteurs d'écran. Couleurs tirées des jetons du thème, redessin au changement de
  thème.
- Cytoscape et ELK sont chargés à la demande (module séparé de 1,9 Mo, rien tant
  qu'aucun schéma n'est affiché). La balise `<style>` que Cytoscape ajoute (refusée par
  la CSP) est évitée en posant son marqueur ; la règle `position: relative` est dans
  `conversation.css`. CSP inchangée.

## Conséquences

### Positives

- Schémas lisibles et homogènes avec l'interface, en sombre comme en clair, sans
  exécuter de code venu du modèle (libellés dessinés sur un canevas).
- Un JSON se valide et se répare sans modèle ; gemma4 suit le format (essais réels).

### Négatives / Coûts

- Pas de diagramme de séquence, de planning ni de camembert dessiné.
- ELK (elkjs 0.9.3) est sous licence EPL-2.0 : utilisé tel quel, inventorié dans
  `THIRD-PARTY-LICENSES.txt`.
- cytoscape-elk n'applique pas les tracés de liens d'ELK : liens en courbes.

### Neutres

- `feature/chat-enrichi` reste à part ; ses autres apports (sources, articles,
  analyses) ne sont pas repris ici.

## Plan de mise en œuvre

1. Consignes du routeur et tests (`test_visuals.py`).
2. Lecture, découpage et dessin (`lib/schema.ts`, `lib/blocks.ts`, `SchemaView`,
   `schemaRenderer`), tests unitaires et Playwright sous la CSP (`schemas.spec.ts`).
3. Retours visuels de l'utilisateur, puis statut « accepted » (fait le 2026-12-15).

## Liens

- [ADR 0012](0012-interface-vite-react-shadcn.md) — interface et CSP
- Cytoscape.js : <https://js.cytoscape.org> ; ELK : <https://eclipse.dev/elk/>
