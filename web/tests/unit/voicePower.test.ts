// Voix à la demande (ADR 0018) : appel possible seulement quand la voix est prête
import { describe, expect, it } from "vitest";

import { callBlocked, callButtonLabel } from "@/lib/voicePower";

describe("voix à la demande", () => {
  it("voix prête ou ancien routeur : appel possible", () => {
    expect(callBlocked(null)).toBeNull();
    expect(callBlocked({ online: true })).toBeNull();
    expect(callBlocked({ online: true, voice: "on" })).toBeNull();
    expect(callButtonLabel({ online: false, voice: "on" })).toBeNull();
  });

  it("voix coupée, en arrêt ou en démarrage : appel refusé avec un message", () => {
    expect(callBlocked({ online: true, voice: "off" })).toMatch(/Réglages/);
    expect(callBlocked({ online: true, voice: "stopping" })).toMatch(/coupée/);
    expect(callBlocked({ online: true, voice: "starting" })).toMatch(
      /démarrage/,
    );
    expect(callButtonLabel({ online: true, voice: "off" })).toBe("Voix coupée");
    expect(callButtonLabel({ online: true, voice: "starting" })).toBe(
      "Voix en démarrage…",
    );
  });
});
