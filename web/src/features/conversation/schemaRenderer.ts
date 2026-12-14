// Dessin d'un schéma vérifié (lib/schema) avec Cytoscape.js et la disposition ELK
// (layered : étapes en couches, groupes inclus). Module chargé à la demande : la
// bibliothèque n'alourdit pas l'interface tant qu'aucun schéma n'est affiché.
// Couleurs reprises des jetons du thème (sombre ou clair), libellés dessinés sur un
// canevas : aucun HTML ni style venu du modèle.
import cytoscape, {
  type Core,
  type ElementDefinition,
  type StylesheetJson,
} from "cytoscape";
import elk from "cytoscape-elk";

import type { NodeType, SchemaGraph } from "@/lib/schema";

// Cytoscape ajoute sinon une balise <style> (position: relative), refusée par la CSP
// (style-src 'self') ; la règle est dans conversation.css
const STYLESHEET_ID = "__________cytoscape_stylesheet";

let registered = false;
function setup() {
  if (registered) return;
  registered = true;
  cytoscape.use(elk);
  if (!document.getElementById(STYLESHEET_ID)) {
    const marker = document.createElement("meta");
    marker.id = STYLESHEET_ID;
    document.head.prepend(marker);
  }
}

type Palette = {
  text: string;
  muted: string;
  faint: string;
  panel: string;
  border: string;
  brand: string;
  font: string;
  types: Record<NodeType, string>;
};

// Jeton CSS (hsl(var(--hue) …), calc…) résolu par le navigateur en rgb()
function resolve(probe: HTMLElement, token: string): string {
  probe.style.color = `var(${token})`;
  return getComputedStyle(probe).color;
}

function palette(): Palette {
  const probe = document.createElement("span");
  probe.hidden = true;
  document.body.append(probe);
  try {
    const get = (token: string) => resolve(probe, token);
    return {
      text: get("--text"),
      muted: get("--muted-text"),
      faint: get("--faint"),
      panel: get("--panel"),
      border: get("--panel-border"),
      brand: get("--brand"),
      font: getComputedStyle(document.body).fontFamily,
      types: {
        debut: get("--brand"),
        fin: get("--brand"),
        etape: get("--muted-text"),
        decision: get("--tok-number"),
        donnee: get("--tok-builtin"),
        acteur: get("--tok-keyword"),
        systeme: get("--tok-title"),
        note: get("--faint"),
      },
    };
  } finally {
    probe.remove();
  }
}

const SHAPES: Record<NodeType, cytoscape.Css.NodeShape> = {
  debut: "round-rectangle",
  fin: "round-rectangle",
  etape: "round-rectangle",
  decision: "diamond",
  donnee: "barrel",
  acteur: "ellipse",
  systeme: "rectangle",
  note: "round-tag",
};

const FONT_SIZE = 13;
const LINE_HEIGHT = 17;
const TEXT_WIDTH = 150;

// Taille d'un nœud d'après son libellé replié sur TEXT_WIDTH (mesuré au canevas)
function measure(label: string, type: NodeType, font: string) {
  const context = document.createElement("canvas").getContext("2d");
  if (context) context.font = `500 ${FONT_SIZE}px ${font}`;
  const width = (text: string) =>
    context ? context.measureText(text).width : text.length * 7;
  const lines: string[] = [];
  let line = "";
  for (const word of label.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && width(next) > TEXT_WIDTH) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  const textWidth = Math.min(
    TEXT_WIDTH,
    Math.max(...lines.map((item) => width(item))),
  );
  let w = textWidth + 32;
  let h = lines.length * LINE_HEIGHT + 22;
  // Losange et ellipse : le texte tient dans la forme, pas dans le cadre
  if (type === "decision") {
    w = w * 1.45 + 10;
    h = h * 1.6 + 10;
  } else if (type === "acteur") {
    w *= 1.2;
    h *= 1.25;
  }
  return { w: Math.round(Math.max(w, 72)), h: Math.round(Math.max(h, 40)) };
}

function elements(graph: SchemaGraph, font: string): ElementDefinition[] {
  return [
    ...graph.groups.map((group) => ({
      data: { id: `g:${group.id}`, label: group.label, kind: "groupe" },
    })),
    ...graph.nodes.map((node) => ({
      data: {
        id: `n:${node.id}`,
        label: node.label,
        kind: node.type,
        ...(node.group ? { parent: `g:${node.group}` } : {}),
        ...measure(node.label, node.type, font),
      },
    })),
    ...graph.edges.map((edge, index) => ({
      data: {
        id: `e:${index}`,
        source: `n:${edge.source}`,
        target: `n:${edge.target}`,
        label: edge.label,
      },
    })),
  ];
}

function stylesheet(colors: Palette): StylesheetJson {
  const typed = (Object.keys(SHAPES) as NodeType[]).map((type) => ({
    selector: `node[kind = "${type}"]`,
    style: {
      shape: SHAPES[type],
      "border-color": colors.types[type],
      "background-color": colors.types[type],
    },
  }));
  return [
    {
      selector: "node",
      style: {
        label: "data(label)",
        width: "data(w)",
        height: "data(h)",
        color: colors.text,
        "font-family": colors.font,
        "font-size": FONT_SIZE,
        "font-weight": 500,
        "line-height": LINE_HEIGHT / FONT_SIZE,
        "text-wrap": "wrap",
        "text-max-width": `${TEXT_WIDTH}px`,
        "text-valign": "center",
        "text-halign": "center",
        "background-opacity": 0.14,
        "border-width": 1.5,
        "corner-radius": "10px",
      },
    },
    ...typed,
    // Étape : carte neutre du thème, comme les cartes de l'interface
    {
      selector: 'node[kind = "etape"]',
      style: {
        "background-color": colors.panel,
        "background-opacity": 1,
        // Bordure plus marquée que celle des cartes : lisible aussi en sombre
        "border-color": colors.faint,
      },
    },
    {
      selector: 'node[kind = "debut"], node[kind = "fin"]',
      style: {
        "corner-radius": "999px",
        "border-width": 2,
        "font-weight": 600,
      },
    },
    { selector: 'node[kind = "note"]', style: { "border-style": "dashed" } },
    {
      selector: 'node[kind = "systeme"]',
      style: { "border-style": "double", "border-width": 4 },
    },
    {
      selector: 'node[kind = "groupe"]',
      style: {
        shape: "round-rectangle",
        "corner-radius": "14px",
        "background-color": colors.brand,
        "background-opacity": 0.04,
        "border-color": colors.border,
        "border-style": "dashed",
        "border-width": 1,
        padding: "22px",
        color: colors.muted,
        "font-size": 11,
        "font-weight": 600,
        "text-transform": "uppercase",
        // Titre au-dessus du cadre : les liens qui entrent ne le barrent pas
        "text-valign": "top",
        "text-halign": "center",
        "text-margin-y": -6,
      },
    },
    {
      selector: "edge",
      style: {
        width: 1.6,
        "line-color": colors.faint,
        "target-arrow-color": colors.faint,
        "target-arrow-shape": "triangle",
        "arrow-scale": 1.05,
        // Courbes : les coudes à angle droit traversaient groupes et libellés (ELK
        // calcule des tracés que cytoscape-elk n'applique pas)
        "curve-style": "bezier",
        "control-point-step-size": 40,
        // Étiquette près du départ (« oui », « non » d'une décision) : au milieu, elle
        // tombait sur le titre du groupe d'arrivée
        "source-label": "data(label)",
        "source-text-offset": 18,
        color: colors.muted,
        "font-family": colors.font,
        "font-size": 11,
        "text-background-color": colors.panel,
        "text-background-opacity": 1,
        "text-background-padding": "3px",
        "text-background-shape": "roundrectangle",
        "source-text-rotation": "none",
      },
    },
  ];
}

async function arrange(cy: Core, direction: "TB" | "LR") {
  const layout = cy.layout({
    name: "elk",
    nodeDimensionsIncludeLabels: true,
    fit: true,
    padding: 16,
    elk: {
      algorithm: "layered",
      "elk.direction": direction === "LR" ? "RIGHT" : "DOWN",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.spacing.nodeNode": 36,
      "elk.layered.spacing.nodeNodeBetweenLayers": 64,
      "elk.spacing.edgeNode": 20,
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    },
  } as cytoscape.LayoutOptions);
  const done = layout.promiseOn("layoutstop");
  layout.run();
  await done;
}

// Échelle qui fait tenir le schéma dans la largeur du fil (1 au plus)
function zoomFor(cy: Core, container: HTMLElement): number {
  const box = cy.elements().boundingBox();
  const width = Math.max(container.clientWidth, 200);
  return Math.min(1, (width - 32) / Math.max(box.w, 1));
}

export type DrawnSchema = {
  cy: Core;
  png: (background: string) => Promise<Blob>;
  destroy: () => void;
};

// Dessine `graph` dans `container` ; `interactive` : zoom et déplacement (plein
// écran), sinon image fixe ajustée à la largeur (fil de la conversation)
export async function drawSchema(
  container: HTMLElement,
  graph: SchemaGraph,
  interactive: boolean,
): Promise<DrawnSchema> {
  setup();
  const colors = palette();
  const cy = cytoscape({
    container,
    elements: elements(graph, colors.font),
    style: stylesheet(colors),
    userZoomingEnabled: interactive,
    userPanningEnabled: interactive,
    boxSelectionEnabled: false,
    autoungrabify: !interactive,
    autounselectify: true,
    minZoom: 0.2,
    maxZoom: 3,
  });
  await arrange(cy, graph.direction);
  // Fil étroit : un schéma de gauche à droite réduit jusqu'à l'illisible est redisposé
  // de haut en bas (le plein écran garde le sens demandé)
  if (!interactive && graph.direction === "LR" && zoomFor(cy, container) < 0.7)
    await arrange(cy, "TB");
  if (!interactive) fitToWidth(cy, container);
  return {
    cy,
    png: (background) =>
      cy.png({ output: "blob-promise", full: true, scale: 2, bg: background }),
    destroy: () => cy.destroy(),
  };
}

// Hauteur choisie d'après la forme du schéma : jamais plus grand que nature
export function fitToWidth(cy: Core, container: HTMLElement) {
  const box = cy.elements().boundingBox();
  const zoom = zoomFor(cy, container);
  const height = Math.min(Math.max(box.h * zoom + 32, 140), 520);
  container.style.height = `${Math.round(height)}px`;
  cy.resize();
  cy.fit(undefined, 16);
  if (cy.zoom() > 1) {
    cy.zoom(1);
    cy.center();
  }
}
