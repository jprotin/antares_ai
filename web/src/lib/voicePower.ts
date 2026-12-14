// Voix à la demande (ADR 0018) : libellés et disponibilité de l'appel selon l'état du
// moteur vocal (champ `voice` de api/net, ou api/voice).
import type { NetState, VoicePower } from "@/types/api";

export const VOICE_LABEL: Record<VoicePower, string> = {
  on: "Voix active",
  starting: "Voix en démarrage…",
  stopping: "Voix en cours d'arrêt…",
  off: "Voix coupée",
};

// Message si un appel ne peut pas partir, sinon null
export function callBlocked(net: NetState | null): string | null {
  const voice = net?.voice;
  if (!voice || voice === "on") return null;
  if (voice === "starting")
    return "Voix en démarrage : chargement des modèles, réessayez dans un instant";
  return "Voix coupée : relancez-la dans les Réglages pour appeler (l'écrit reste disponible)";
}

// Libellé court du bouton Appeler quand l'appel est impossible
export function callButtonLabel(net: NetState | null): string | null {
  const voice = net?.voice;
  if (!voice || voice === "on") return null;
  return VOICE_LABEL[voice];
}
