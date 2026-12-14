// Barres à deux pôles (fonction pure) : par thème, décompte des réponses qui penchent
// vers le pôle A ou vers le pôle B de l'axe du thème. Une réponse d'accord (u > 0) sur
// une proposition du pôle A penche vers A, un désaccord (u < 0) vers B ; l'inverse pour
// une proposition du pôle B. « Sans avis » et les propositions sans réponse ne comptent
// dans aucun pôle. Les barres restent masquées tant que les axes ne sont pas gelés.
// Valeur de la barre (0 à 100, de B vers A) : part des réponses vers A ; null sans
// réponse placée.

import { valeur, type Reponses } from "./proximity";
import type { QuizAxe, QuizData, QuizProposition } from "./types";

export type PoleCount = {
  axe: QuizAxe;
  a: number;
  b: number;
  // Position sur l'axe, de 0 (tout vers B) à 100 (tout vers A) ; null sans réponse placée
  valeur: number | null;
};

export function poleCounts(
  axes: readonly QuizAxe[],
  propositions: readonly QuizProposition[],
  tirage: readonly string[],
  reponses: Reponses,
): PoleCount[] {
  const byId = new Map(propositions.map((p) => [p.id, p]));
  const counts = new Map(axes.map((axe) => [axe.theme, { a: 0, b: 0 }]));
  for (const id of new Set(tirage)) {
    const proposition = byId.get(id);
    const u = valeur(reponses[id]);
    const count = proposition ? counts.get(proposition.theme) : undefined;
    if (!proposition || !count || u === null) continue;
    const versA = u > 0 === (proposition.pole === "a");
    count[versA ? "a" : "b"] += 1;
  }
  return axes.map((axe) => {
    const { a, b } = counts.get(axe.theme) as { a: number; b: number };
    const total = a + b;
    return {
      axe,
      a,
      b,
      valeur: total ? Math.round((100 * a) / total) : null,
    };
  });
}

// Barres visibles seulement une fois les axes gelés (règle de la spec)
export function polesVisible(
  quiz: Pick<QuizData, "axes_statut" | "barres_visibles">,
): boolean {
  return quiz.barres_visibles && quiz.axes_statut === "gelee";
}

// « 2 vers plus d'État, 1 vers plus de marché »
export function poleText(count: PoleCount): string {
  const { pole_a, pole_b } = count.axe;
  return `${count.a} vers ${pole_a}, ${count.b} vers ${pole_b}`;
}
