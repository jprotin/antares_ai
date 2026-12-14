// Schémas des réponses (ADR 0017) en mock : bloc ```schema dessiné par Cytoscape sous
// la CSP de production (aucune erreur console tolérée), plein écran, PNG, illisible.
import { MockApi } from "../support/mock-api";
import { expect, test } from "../support/test";

function sse(text: string): string {
  return (
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` +
    "data: [DONE]\n\n"
  );
}

const SCHEMA = {
  titre: "Traitement d'une commande",
  sens: "TB",
  groupes: [
    { id: "web", label: "Boutique en ligne" },
    { id: "si", label: "Système d'information" },
  ],
  noeuds: [
    { id: "a", label: "Panier validé", type: "debut", groupe: "web" },
    { id: "b", label: "Client", type: "acteur", groupe: "web" },
    { id: "c", label: "Paiement accepté ?", type: "decision" },
    { id: "d", label: "Base des commandes", type: "donnee", groupe: "si" },
    { id: "e", label: "ERP logistique", type: "systeme", groupe: "si" },
    { id: "f", label: "Relance du client", type: "etape" },
    { id: "g", label: "Colis expédié", type: "fin" },
    { id: "h", label: "Délai de 48 h", type: "note" },
  ],
  liens: [
    { de: "b", vers: "a" },
    { de: "a", vers: "c" },
    { de: "c", vers: "d", label: "oui" },
    { de: "c", vers: "f", label: "non" },
    { de: "d", vers: "e" },
    { de: "e", vers: "g" },
    { de: "f", vers: "c" },
    { de: "h", vers: "e" },
  ],
};

function answer(source: string): string {
  return `Voici le circuit :\n\n\`\`\`schema\n${source}\n\`\`\`\n\nLa décision de paiement est le point clé.`;
}

async function ask(
  page: import("@playwright/test").Page,
  ui: { goto: () => Promise<void>; sendText: (t: string) => Promise<void> },
  source: string,
) {
  await new MockApi(page)
    .on(/^POST \/api\/chat$/, (route) =>
      route.fulfill({
        contentType: "text/event-stream",
        body: sse(answer(source)),
      }),
    )
    .install();
  await ui.goto();
  await ui.sendText("Fais-moi un schéma du traitement d'une commande");
}

test.describe("schémas @mock @schemas", () => {
  test("SC-1 : schéma dessiné sous la CSP, texte autour conservé", async ({
    page,
    ui,
  }, info) => {
    await page.addInitScript(() =>
      localStorage.setItem("antares-theme", "dark"),
    );
    await ask(page, ui, JSON.stringify(SCHEMA, null, 1));
    const schema = ui.lastAssistantLine().getByTestId("schema");
    await expect(schema).toHaveAttribute("data-state", "ready");
    await expect(schema).toContainText("Traitement d'une commande");
    await expect(schema.locator("canvas").first()).toBeVisible();
    await expect(schema.getByRole("img")).toHaveAttribute(
      "aria-label",
      /8 éléments : Panier validé, Client/,
    );
    await expect(ui.lastAssistantLine()).toContainText(
      "La décision de paiement est le point clé.",
    );
    const box = await schema.locator(".schema-view__canvas").boundingBox();
    expect(box?.height).toBeGreaterThan(200);
    await schema.screenshot({ path: info.outputPath("schema-sombre.png") });
  });

  test("SC-2 : plein écran, données et export PNG", async ({ page, ui }) => {
    await ask(page, ui, JSON.stringify(SCHEMA));
    const schema = ui.lastAssistantLine().getByTestId("schema");
    await expect(schema).toHaveAttribute("data-state", "ready");

    await schema.getByRole("button", { name: "Données" }).click();
    await expect(schema.locator(".schema-view__code")).toContainText(
      '"noeuds"',
    );

    const download = page.waitForEvent("download");
    await schema.getByRole("button", { name: "PNG" }).click();
    expect((await download).suggestedFilename()).toMatch(/^schema-.*\.png$/);

    await schema.getByRole("button", { name: "Plein écran" }).click();
    const dialog = page.getByTestId("schema-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("canvas").first()).toBeVisible();
    await page.waitForTimeout(400);
    await dialog.screenshot({
      path: test.info().outputPath("schema-plein-ecran.png"),
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("SC-3 : JSON illisible, données montrées sans schéma deviné", async ({
    page,
    ui,
  }) => {
    await ask(page, ui, "flowchart TD\n  A --> B");
    const schema = ui.lastAssistantLine().getByTestId("schema");
    await expect(schema).toHaveAttribute("data-state", "error");
    await expect(schema).toContainText("Schéma illisible (JSON illisible)");
    await expect(schema.locator(".schema-view__code")).toContainText("A --> B");
    await expect(schema.locator("canvas")).toHaveCount(0);
  });

  test("SC-4 : thème clair", async ({ page, ui }, info) => {
    await page.addInitScript(() =>
      localStorage.setItem("antares-theme", "light"),
    );
    await ask(page, ui, JSON.stringify({ ...SCHEMA, sens: "LR" }));
    const schema = ui.lastAssistantLine().getByTestId("schema");
    await expect(schema).toHaveAttribute("data-state", "ready");
    await schema.screenshot({ path: info.outputPath("schema-clair.png") });
  });
});
