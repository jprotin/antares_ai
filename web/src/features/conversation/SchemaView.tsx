// Schéma d'une réponse (bloc ```schema) dessiné par Cytoscape : image ajustée dans le
// fil, plein écran avec zoom et déplacement, export PNG, données JSON à la demande.
// Dessiné une fois la réponse terminée ; JSON illisible : le code reste affiché avec
// la raison, jamais un schéma deviné.
import { Braces, Download, Maximize2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { describeSchema, parseSchema, type SchemaGraph } from "@/lib/schema";

import type { DrawnSchema } from "./schemaRenderer";

type Props = { source: string; ready: boolean };
type State = "pending" | "ready" | "error";

// Thème posé sur <html data-theme> (engines/theme) : redessin à chaque bascule
function useThemeName(): string {
  const [theme, setTheme] = useState(
    () => document.documentElement.dataset.theme ?? "",
  );
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setTheme(document.documentElement.dataset.theme ?? ""),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  return theme;
}

// Dessin dans `container` tant que le composant est affiché ; état du dessin
function useDrawing(
  container: React.RefObject<HTMLDivElement | null>,
  graph: SchemaGraph | null,
  interactive: boolean,
  enabled: boolean,
) {
  const theme = useThemeName();
  const drawn = useRef<DrawnSchema | null>(null);
  const [state, setState] = useState<State>("pending");
  const [error, setError] = useState("");

  useEffect(() => {
    const element = container.current;
    if (!enabled || !graph || !element) return;
    let cancelled = false;
    void import("./schemaRenderer")
      .then(({ drawSchema }) => drawSchema(element, graph, interactive))
      .then((result) => {
        if (cancelled) {
          result.destroy();
          return;
        }
        drawn.current = result;
        setState("ready");
      })
      .catch((failure: unknown) => {
        console.warn("Schéma impossible à dessiner", failure);
        if (!cancelled) {
          setError("dessin impossible");
          setState("error");
        }
      });
    return () => {
      cancelled = true;
      drawn.current?.destroy();
      drawn.current = null;
    };
  }, [container, graph, interactive, enabled, theme]);

  // Fil de la conversation : réajusté quand la largeur change (menu, fenêtre)
  useEffect(() => {
    const element = container.current;
    if (interactive || !element || state !== "ready") return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (Math.abs(element.clientWidth - width) < 8 || !drawn.current) return;
      width = element.clientWidth;
      void import("./schemaRenderer").then(({ fitToWidth }) => {
        if (drawn.current) fitToWidth(drawn.current.cy, element);
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [container, interactive, state]);

  return { drawn, state, error };
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function FullScreen({
  graph,
  title,
  open,
  onOpenChange,
}: {
  graph: SchemaGraph;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const canvas = useRef<HTMLDivElement>(null);
  // Le contenu du dialogue n'existe qu'ouvert : dessin au montage du canevas
  const [mounted, setMounted] = useState(false);
  // Ref stable : une fonction recréée à chaque rendu relancerait le rendu sans fin
  const attach = useCallback((element: HTMLDivElement | null) => {
    canvas.current = element;
    setMounted(Boolean(element));
  }, []);
  useDrawing(canvas, graph, true, open && mounted);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="schema-dialog flex h-[min(90dvh,56rem)] flex-col gap-2 sm:max-w-[min(96vw,80rem)]"
        data-testid="schema-dialog"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Molette ou pincement pour zoomer, glisser pour se déplacer.
          </DialogDescription>
        </DialogHeader>
        <div
          ref={attach}
          className="schema-view__canvas min-h-0 flex-1"
          role="img"
          aria-label={describeSchema(graph)}
        />
      </DialogContent>
    </Dialog>
  );
}

export function SchemaView({ source, ready }: Props) {
  const parsed = useMemo(
    () => (ready ? parseSchema(source) : null),
    [source, ready],
  );
  const graph = parsed && "graph" in parsed ? parsed.graph : null;
  const canvas = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLElement>(null);
  const {
    drawn,
    state: drawState,
    error: drawError,
  } = useDrawing(canvas, graph, false, ready);
  const [showCode, setShowCode] = useState(false);
  const [full, setFull] = useState(false);
  const [exportError, setExportError] = useState("");

  const failure = parsed && "error" in parsed ? parsed.error : drawError;
  const state: State = !ready ? "pending" : failure ? "error" : drawState;
  const title = graph?.title || "Schéma";

  async function exportPng() {
    if (!drawn.current || !figure.current) return;
    try {
      const background = getComputedStyle(figure.current).backgroundColor;
      const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
      download(await drawn.current.png(background), `schema-${stamp}.png`);
      setExportError("");
    } catch (error) {
      console.warn("Export PNG impossible", error);
      setExportError("Export PNG impossible pour ce schéma");
    }
  }

  return (
    <figure
      ref={figure}
      className="schema-view"
      data-testid="schema"
      data-state={state}
    >
      <figcaption className="schema-view__bar">
        <span className="schema-view__title">{title}</span>
        {graph && (
          <span className="schema-view__actions">
            <Button
              variant="ghost"
              size="sm"
              disabled={state !== "ready"}
              onClick={() => setFull(true)}
            >
              <Maximize2 aria-hidden="true" />
              Plein écran
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={state !== "ready"}
              onClick={() => void exportPng()}
            >
              <Download aria-hidden="true" />
              PNG
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={showCode}
              onClick={() => setShowCode((open) => !open)}
            >
              <Braces aria-hidden="true" />
              Données
            </Button>
          </span>
        )}
      </figcaption>
      {state === "pending" && (
        <p className="schema-view__status">Schéma en cours…</p>
      )}
      {failure ? (
        <p className="schema-view__status schema-view__status--error">
          Schéma illisible ({failure}) : voici ses données.
        </p>
      ) : (
        graph && (
          <div
            ref={canvas}
            className="schema-view__canvas"
            role="img"
            aria-label={describeSchema(graph)}
          />
        )
      )}
      {parsed && "warnings" in parsed && parsed.warnings.length > 0 && (
        <p className="schema-view__status">{parsed.warnings.join(" ; ")}</p>
      )}
      {exportError && <p className="schema-view__status">{exportError}</p>}
      {(showCode || failure) && (
        <pre className="schema-view__code">
          <code>{source}</code>
        </pre>
      )}
      {graph && full && (
        <FullScreen
          graph={graph}
          title={title}
          open={full}
          onOpenChange={setFull}
        />
      )}
    </figure>
  );
}
