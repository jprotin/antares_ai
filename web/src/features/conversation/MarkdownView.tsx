// Seul point d'entrée du HTML brut (règle eslint) : Markdown nettoyé par DOMPurify.
// Schémas (```schema, cf. lib/blocks) dessinés à part, entre les parties Markdown.
import { useMemo } from "react";

import { useRafThrottled } from "@/hooks/useRafThrottled";
import { isPlain, splitBlocks } from "@/lib/blocks";
import { renderAnswer } from "@/lib/markdown";

import { SchemaView } from "./SchemaView";

type Props = {
  text: string;
  className?: string;
  // Réponse avec sources web : renvois [n] liés aux sources (identifiants préfixés)
  sourcePrefix?: string;
  sourceCount?: number;
  as?: "span" | "div";
  // Texte en cours de flux : rendu au plus une fois par image ; final : tout de suite
  streaming?: boolean;
};

export function MarkdownView({
  text,
  className,
  sourcePrefix = "",
  sourceCount = 0,
  as = "span",
  streaming = false,
}: Props) {
  const throttled = useRafThrottled(text);
  const shown = streaming ? throttled : text;
  const segments = useMemo(() => splitBlocks(shown), [shown]);
  const plain = isPlain(segments);
  const web = useMemo(
    () => ({ prefix: sourcePrefix, count: sourceCount }),
    [sourcePrefix, sourceCount],
  );
  const html = useMemo(
    () => (plain ? renderAnswer(shown, web) : ""),
    [plain, shown, web],
  );
  const Tag = as;
  if (plain)
    return (
      <Tag className={className} dangerouslySetInnerHTML={{ __html: html }} />
    );
  // Avec un schéma : parties en blocs (div), même dans une ligne de sous-titres
  return (
    <div className={className}>
      {segments.map((segment, index) =>
        segment.type === "schema" ? (
          <SchemaView
            key={index}
            source={segment.source}
            ready={segment.complete && !streaming}
          />
        ) : (
          <div
            key={index}
            className="md-part"
            dangerouslySetInnerHTML={{
              __html: renderAnswer(segment.text, web),
            }}
          />
        ),
      )}
    </div>
  );
}
