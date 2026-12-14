// Schémas des réponses : découpage (lib/blocks) et lecture du JSON (lib/schema)
import { describe, expect, it } from "vitest";

import { isPlain, splitBlocks } from "@/lib/blocks";
import { describeSchema, MAX_NODES, parseSchema } from "@/lib/schema";

const EXEMPLE = `{"titre": "Commande",
 "sens": "TB",
 "groupes": [{"id": "g1", "label": "Boutique"}],
 "noeuds": [{"id": "a", "label": "Panier", "type": "debut", "groupe": "g1"},
            {"id": "b", "label": "Payé ?", "type": "decision"},
            {"id": "c", "label": "Expédition", "type": "fin"}],
 "liens": [{"de": "a", "vers": "b"}, {"de": "b", "vers": "c", "label": "oui"}]}`;

describe("splitBlocks", () => {
  it("sépare le schéma du texte, garde les autres blocs de code", () => {
    const text = `Voici :\n\n\`\`\`schema\n${EXEMPLE}\n\`\`\`\n\nEt du code :\n\`\`\`js\nx()\n\`\`\``;
    const segments = splitBlocks(text);
    expect(segments.map((s) => s.type)).toEqual([
      "markdown",
      "schema",
      "markdown",
    ]);
    expect(segments[1]).toMatchObject({ complete: true, source: EXEMPLE });
    expect(segments[2]).toMatchObject({
      text: expect.stringContaining("```js"),
    });
    expect(isPlain(segments)).toBe(false);
  });

  it("schéma non refermé (réponse en cours) : incomplet", () => {
    const segments = splitBlocks('Début\n```schema\n{"noeuds": [');
    expect(segments.at(-1)).toMatchObject({ type: "schema", complete: false });
  });

  it("```schema à l'intérieur d'un autre bloc de code : du code", () => {
    const segments = splitBlocks("```md\n```schema\n{}\n```");
    expect(isPlain(segments)).toBe(true);
  });
});

describe("parseSchema", () => {
  it("lit le format des consignes", () => {
    const result = parseSchema(EXEMPLE);
    if (!("graph" in result)) throw new Error(result.error);
    const { graph } = result;
    expect(graph.title).toBe("Commande");
    expect(graph.direction).toBe("TB");
    expect(graph.nodes.map((n) => [n.id, n.type, n.group])).toEqual([
      ["a", "debut", "g1"],
      ["b", "decision", undefined],
      ["c", "fin", undefined],
    ]);
    expect(graph.edges).toEqual([
      { source: "a", target: "b", label: "" },
      { source: "b", target: "c", label: "oui" },
    ]);
    expect(graph.groups).toEqual([{ id: "g1", label: "Boutique" }]);
    expect(result.warnings).toEqual([]);
  });

  it("tolère clés anglaises, virgules finales et guillemets typographiques", () => {
    const result = parseSchema(
      "{“title”: “Flux”, “direction”: “LR”, “nodes”: [{“id”: “x”, “label”: “X”, “type”: “start”},], “edges”: [{“from”: “x”, “to”: “y”}],}",
    );
    if (!("graph" in result)) throw new Error(result.error);
    expect(result.graph.direction).toBe("LR");
    expect(result.graph.nodes.map((n) => [n.id, n.type])).toEqual([
      ["x", "debut"],
      ["y", "etape"],
    ]);
  });

  it("referme les accolades oubliées en fin de texte (hors chaînes)", () => {
    const result = parseSchema(
      '{"noeuds": [{"id": "a", "label": "x { y ["}], "liens": [{"de": "a", "vers": "b"}]',
    );
    if (!("graph" in result)) throw new Error(result.error);
    expect(result.graph.nodes.map((n) => n.label)).toEqual(["x { y [", "b"]);
    // Coupé au milieu d'une chaîne : pas de réparation
    expect(parseSchema('{"noeuds": [{"id": "a", "label": "coup')).toEqual({
      error: "JSON illisible",
    });
  });

  it("type inconnu : étape ; groupe inconnu ignoré ; groupe vide retiré", () => {
    const result = parseSchema(
      '{"groupes": [{"id": "vide"}], "noeuds": [{"id": "a", "type": "hexagone", "groupe": "zz"}]}',
    );
    if (!("graph" in result)) throw new Error(result.error);
    expect(result.graph.nodes[0]).toEqual({
      id: "a",
      label: "a",
      type: "etape",
    });
    expect(result.graph.groups).toEqual([]);
  });

  it("borne le nombre de nœuds et le signale", () => {
    const noeuds = Array.from({ length: MAX_NODES + 3 }, (_, i) => ({
      id: `n${i}`,
    }));
    const result = parseSchema(JSON.stringify({ noeuds }));
    if (!("graph" in result)) throw new Error(result.error);
    expect(result.graph.nodes).toHaveLength(MAX_NODES);
    expect(result.warnings[0]).toContain("3 nœuds");
  });

  it("libellés longs coupés", () => {
    const result = parseSchema(
      JSON.stringify({ noeuds: [{ id: "a", label: "mot ".repeat(40) }] }),
    );
    if (!("graph" in result)) throw new Error(result.error);
    expect(result.graph.nodes[0]?.label.length).toBeLessThanOrEqual(80);
    expect(result.graph.nodes[0]?.label.endsWith("…")).toBe(true);
  });

  it("illisible : erreur, jamais de schéma deviné", () => {
    expect(parseSchema("flowchart TD\nA-->B")).toEqual({
      error: "JSON illisible",
    });
    expect(parseSchema("[1, 2]")).toEqual({ error: "objet JSON attendu" });
    expect(parseSchema('{"noeuds": []}')).toEqual({ error: "aucun nœud" });
  });

  it("description pour les lecteurs d'écran", () => {
    const result = parseSchema(EXEMPLE);
    if (!("graph" in result)) throw new Error(result.error);
    expect(describeSchema(result.graph)).toBe(
      "Commande 3 éléments : Panier, Payé ?, Expédition. Liens : Panier vers Payé ? ; Payé ? vers Expédition (oui).",
    );
  });
});
