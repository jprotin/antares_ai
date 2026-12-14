// Découpage d'une réponse en parties : texte Markdown et schémas (```schema, cf.
// router/visuals.py). Les autres blocs de code restent dans le Markdown. Un schéma non
// refermé (réponse en cours) est marqué incomplet : il n'est dessiné qu'une fois fini.

export type Segment =
  | { type: "markdown"; text: string }
  | { type: "schema"; source: string; complete: boolean };

const OPEN_SCHEMA = /^ {0,3}```\s*schema\s*$/i;
const FENCE = /^ {0,3}```/;
const CLOSE_FENCE = /^ {0,3}```\s*$/;

export function splitBlocks(text: string): Segment[] {
  const segments: Segment[] = [];
  let schema: string[] | null = null;
  let markdown: string[] = [];
  let inCode = false;

  const flush = () => {
    const joined = markdown.join("\n");
    if (joined.trim()) segments.push({ type: "markdown", text: joined });
    markdown = [];
  };

  for (const line of text.split("\n")) {
    if (schema) {
      if (CLOSE_FENCE.test(line)) {
        segments.push({
          type: "schema",
          source: schema.join("\n").trim(),
          complete: true,
        });
        schema = null;
      } else schema.push(line);
      continue;
    }
    if (inCode) {
      markdown.push(line);
      if (CLOSE_FENCE.test(line)) inCode = false;
      continue;
    }
    if (OPEN_SCHEMA.test(line)) {
      flush();
      schema = [];
    } else {
      if (FENCE.test(line)) inCode = true;
      markdown.push(line);
    }
  }
  if (schema)
    segments.push({
      type: "schema",
      source: schema.join("\n").trim(),
      complete: false,
    });
  flush();
  return segments;
}

// Réponse sans schéma : rendue d'un bloc, comme avant
export function isPlain(segments: Segment[]): boolean {
  return segments.every((segment) => segment.type === "markdown");
}
