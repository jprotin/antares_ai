// Voix à la demande (ADR 0018) : couper le moteur vocal pour libérer la mémoire, puis le
// relancer. Appliqué tout de suite (pas besoin d'« Appliquer ») ; l'hôte arrête ou
// démarre le conteneur, l'état est relevé toutes les 2 s tant qu'il change.
import { useEffect, useState } from "react";

import { getJson, sendJson } from "@/lib/api";
import { VOICE_LABEL } from "@/lib/voicePower";
import { useAppStore } from "@/state/hooks";
import { store } from "@/state/store";
import type { VoiceSwitch } from "@/types/api";

const POLL_MS = 2000;

function publish(voice: VoiceSwitch) {
  const { net, setNet } = store.getState();
  setNet({ ...(net ?? { online: true }), voice: voice.state });
}

export function VoicePowerGroup() {
  const callState = useAppStore((state) => state.callState);
  const [voice, setVoice] = useState<VoiceSwitch | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const moving = voice?.state === "starting" || voice?.state === "stopping";

  useEffect(() => {
    let cancelled = false;
    getJson<VoiceSwitch>("api/voice")
      .then((found) => {
        if (cancelled) return;
        setVoice(found);
        publish(found);
      })
      .catch(
        (reason: Error) =>
          !cancelled &&
          setError(`État de la voix indisponible : ${reason.message}`),
      );
    return () => {
      cancelled = true;
    };
  }, []);

  // Relevé rapproché pendant l'arrêt ou le chargement des modèles
  useEffect(() => {
    if (!moving) return;
    const timer = window.setInterval(() => {
      getJson<VoiceSwitch>("api/voice")
        .then((found) => {
          setVoice(found);
          publish(found);
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [moving]);

  async function toggle() {
    if (!voice) return;
    setBusy(true);
    setError("");
    try {
      const found = await sendJson<VoiceSwitch>("api/voice", "PUT", {
        on: voice.wanted === "off",
      });
      setVoice(found);
      publish(found);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const inCall = callState !== "idle";
  return (
    <fieldset className="settings__group" data-testid="voice-power">
      <legend>Voix</legend>
      <p
        className="settings__voice-state"
        role="status"
        data-state={voice?.state}
      >
        {voice ? VOICE_LABEL[voice.state] : "…"}
      </p>
      <button
        type="button"
        id="voice-power"
        className="button-ghost"
        disabled={!voice || busy || (inCall && voice.wanted === "on")}
        onClick={() => void toggle()}
      >
        {voice?.wanted === "off" ? "Relancer la voix" : "Couper la voix"}
      </button>
      <p className="settings__hint">
        Couper la voix libère environ 6 Go de mémoire vive et 6 Go de mémoire
        graphique ; la conversation écrite, la veille et le RAG restent
        disponibles. La relance prend environ une minute (chargement des
        modèles).
        {inCall && " Raccrochez avant de couper la voix."}
      </p>
      {voice && !voice.service && (
        <p className="settings__hint">
          Service de l'hôte non installé : la voix ne se coupera pas. Dans
          deploy/s2s, lancer une fois « sudo ./voix-service.sh install ».
        </p>
      )}
      {error && (
        <p className="settings__error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
