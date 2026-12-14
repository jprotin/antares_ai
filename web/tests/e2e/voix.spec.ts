// Voix à la demande (ADR 0018) : couper et relancer le moteur vocal depuis les Réglages,
// appel impossible tant que la voix est coupée, écrit toujours disponible (VX-1 à VX-3).
import { openPage } from "../support/menu";
import { MockApi } from "../support/mock-api";
import { expect, test } from "../support/test";

test.describe("voix à la demande @mock @voix", () => {
  test("VX-1 : couper puis relancer la voix depuis les Réglages", async ({
    page,
    ui,
  }) => {
    const api = await new MockApi(page).install();
    await ui.goto();
    await ui.openDialog("settings");
    const group = page.getByTestId("voice-power");
    await expect(group.getByRole("status")).toHaveText("Voix active");

    await group.getByRole("button", { name: "Couper la voix" }).click();
    await expect(group.getByRole("status")).toHaveText("Voix coupée");
    const put = api.writes().find((call) => call.path === "/api/voice");
    expect(put?.body).toEqual({ on: false });

    await openPage(page, "Conversation");
    await expect(ui.callButton()).toBeDisabled();
    await expect(ui.callButton()).toHaveText("Voix coupée");

    await ui.openDialog("settings");
    await group.getByRole("button", { name: "Relancer la voix" }).click();
    await expect(group.getByRole("status")).toHaveText("Voix active");
    await openPage(page, "Conversation");
    await expect(ui.callButton()).toBeEnabled();
    await expect(ui.callButton()).toHaveText("Appeler");
  });

  test("VX-2 : voix coupée au chargement, l'écrit reste disponible", async ({
    page,
    ui,
  }) => {
    const api = await new MockApi(page).install();
    api.set("net", { online: true, search: true, voice: "off" });
    await ui.goto();
    await expect(ui.callButton()).toBeDisabled();
    await expect(ui.callButton()).toHaveText("Voix coupée");
    await expect(ui.composer()).toBeEnabled();
  });

  test("VX-3 : service de l'hôte absent signalé", async ({ page, ui }) => {
    const api = await new MockApi(page).install();
    api.set("voice", { state: "on", wanted: "on", service: false });
    await ui.goto();
    await ui.openDialog("settings");
    await expect(page.getByTestId("voice-power")).toContainText(
      "sudo ./voix-service.sh install",
    );
  });
});
