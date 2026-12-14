// Schéma d'une réponse (bloc ```schema, cf. router/visuals.py et ADR 0017) : JSON du
// modèle lu, vérifié et normalisé avant d'être dessiné par Cytoscape. Lecture
// tolérante (clés anglaises, virgules finales, guillemets typographiques, accolades
// finales oubliées, nœud cité par un lien mais non déclaré) ; ce qui reste illisible
// est signalé, jamais inventé.

export const NODE_TYPES = [
  "debut",
  "fin",
  "etape",
  "decision",
  "donnee",
  "acteur",
  "systeme",
  "note",
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

// Mêmes limites que le routeur (visuals.MAX_NODES) ; libellés coupés au-delà
export const MAX_NODES = 40;
export const MAX_EDGES = 80;
export const MAX_LABEL = 80;

export type SchemaNode = {
  id: string;
  label: string;
  type: NodeType;
  group?: string;
};
export type SchemaGroup = { id: string; label: string };
export type SchemaEdge = { source: string; target: string; label: string };
export type SchemaGraph = {
  title: string;
  direction: "TB" | "LR";
  groups: SchemaGroup[];
  nodes: SchemaNode[];
  edges: SchemaEdge[];
};
export type SchemaResult =
  { graph: SchemaGraph; warnings: string[] } | { error: string };

type Raw = Record<string, unknown>;

// Synonymes de type venus d'un modèle qui écrit en anglais ou au masculin/féminin
const TYPE_ALIASES: Record<string, NodeType> = {
  start: "debut",
  begin: "debut",
  end: "fin",
  stop: "fin",
  step: "etape",
  process: "etape",
  action: "etape",
  tache: "etape",
  choice: "decision",
  condition: "decision",
  question: "decision",
  data: "donnee",
  donnees: "donnee",
  database: "donnee",
  base: "donnee",
  actor: "acteur",
  user: "acteur",
  utilisateur: "acteur",
  personne: "acteur",
  system: "systeme",
  service: "systeme",
  application: "systeme",
  commentaire: "note",
  comment: "note",
};

function plain(value: string): string {
  return value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

function pick(raw: Raw, ...keys: string[]): unknown {
  for (const key of keys) if (raw[key] !== undefined) return raw[key];
  return undefined;
}

function text(value: unknown): string {
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  if (typeof value === "number") return String(value);
  return "";
}

function label(value: unknown, fallback: string): string {
  const shown = text(value) || fallback;
  return shown.length > MAX_LABEL
    ? `${shown.slice(0, MAX_LABEL - 1).trimEnd()}…`
    : shown;
}

function nodeType(value: unknown): NodeType {
  const key = plain(text(value));
  if ((NODE_TYPES as readonly string[]).includes(key)) return key as NodeType;
  return TYPE_ALIASES[key] ?? "etape";
}

function list(raw: Raw, ...keys: string[]): Raw[] {
  const value = pick(raw, ...keys);
  return Array.isArray(value)
    ? value.filter(
        (item): item is Raw => typeof item === "object" && item !== null,
      )
    : [];
}

// Accolades et crochets restés ouverts (hors chaînes), refermés dans l'ordre : un
// petit modèle oublie souvent la dernière accolade (vu avec gemma4)
function closeBrackets(text: string): string {
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") open.push("}");
    else if (char === "[") open.push("]");
    else if ((char === "}" || char === "]") && open.at(-1) === char) open.pop();
  }
  return inString ? text : text + open.reverse().join("");
}

// Réparations sans risque : guillemets typographiques, virgules finales, bloc ```json,
// fermetures oubliées en fin de texte
function readJson(source: string): unknown {
  const cleaned = source
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .replace(/[“”«»]/g, '"')
    .replace(/,\s*([}\]])/g, "$1");
  try {
    return JSON.parse(cleaned);
  } catch (error) {
    const closed = closeBrackets(cleaned);
    if (closed === cleaned) throw error;
    return JSON.parse(closed);
  }
}

export function parseSchema(source: string): SchemaResult {
  let data: unknown;
  try {
    data = readJson(source);
  } catch {
    return { error: "JSON illisible" };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data))
    return { error: "objet JSON attendu" };
  const raw = data as Raw;
  const warnings: string[] = [];

  const groups: SchemaGroup[] = [];
  for (const item of list(raw, "groupes", "groups", "clusters")) {
    const id = text(pick(item, "id"));
    if (!id || groups.some((group) => group.id === id)) continue;
    groups.push({ id, label: label(pick(item, "label", "titre", "nom"), id) });
  }
  const groupIds = new Set(groups.map((group) => group.id));

  const nodes: SchemaNode[] = [];
  const byId = new Map<string, SchemaNode>();
  const addNode = (node: SchemaNode) => {
    nodes.push(node);
    byId.set(node.id, node);
  };
  let dropped = 0;
  for (const item of list(raw, "noeuds", "nœuds", "nodes")) {
    const id = text(pick(item, "id"));
    if (!id || byId.has(id)) continue;
    if (nodes.length >= MAX_NODES) {
      dropped += 1;
      continue;
    }
    const group = text(pick(item, "groupe", "group", "parent"));
    addNode({
      id,
      label: label(pick(item, "label", "texte", "nom", "titre"), id),
      type: nodeType(pick(item, "type", "forme", "kind")),
      ...(groupIds.has(group) ? { group } : {}),
    });
  }

  const edges: SchemaEdge[] = [];
  for (const item of list(raw, "liens", "edges", "links", "fleches")) {
    const source = text(pick(item, "de", "from", "source"));
    const target = text(pick(item, "vers", "to", "target"));
    if (!source || !target || edges.length >= MAX_EDGES) continue;
    // Nœud cité mais non déclaré (oubli fréquent d'un petit modèle) : ajouté tel quel
    for (const id of [source, target])
      if (!byId.has(id) && nodes.length < MAX_NODES)
        addNode({ id, label: label(id, id), type: "etape" });
    if (!byId.has(source) || !byId.has(target)) continue;
    edges.push({ source, target, label: label(pick(item, "label"), "") });
  }

  if (!nodes.length) return { error: "aucun nœud" };
  if (dropped)
    warnings.push(
      `${dropped} nœud${dropped > 1 ? "s" : ""} au-delà de ${MAX_NODES} non affiché${dropped > 1 ? "s" : ""}`,
    );
  const direction = plain(text(pick(raw, "sens", "direction"))).toUpperCase();
  return {
    graph: {
      title: label(pick(raw, "titre", "title"), ""),
      direction: direction === "LR" || direction === "RL" ? "LR" : "TB",
      groups: groups.filter((group) =>
        nodes.some((node) => node.group === group.id),
      ),
      nodes,
      edges,
    },
    warnings,
  };
}

// Texte du schéma pour les lecteurs d'écran (le dessin est un canevas)
export function describeSchema(graph: SchemaGraph): string {
  const names = new Map(graph.nodes.map((node) => [node.id, node.label]));
  const links = graph.edges.map(
    (edge) =>
      `${names.get(edge.source)} vers ${names.get(edge.target)}${edge.label ? ` (${edge.label})` : ""}`,
  );
  return [
    graph.title,
    `${graph.nodes.length} éléments : ${graph.nodes.map((node) => node.label).join(", ")}.`,
    links.length ? `Liens : ${links.join(" ; ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
