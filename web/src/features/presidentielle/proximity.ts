// Proximité entre les réponses du quiz et les positions des candidats : règle publiée
// dans la page Méthode, appliquée telle quelle (fonction pure, sans réseau).
// - Échelle d'accord : d'accord (+2), plutôt d'accord (+1), plutôt pas d'accord (-1),
//   pas d'accord (-2) ; « sans avis » et une proposition laissée sans réponse la
//   retirent du calcul pour tous les candidats.
// - Position d'un candidat : +2 (pour) ou -2 (contre) ; absence de position : la
//   proposition ne compte pas pour lui (un silence n'est jamais « contre »).
// - Accord sur une proposition = 1 - |u - c| / 4, de 0 à 1.
// - Proximité = moyenne des accords sur les propositions tirées et répondues où il a
//   une position (n) ; pourcentage Math.round(100 × moyenne), affiché seulement si
//   n ≥ 5, toujours avec « sur n propositions » ; en dessous, « position connue sur n
//   propositions » (le détail par proposition reste consultable).
// - Par thème : même calcul sur les propositions du thème ; pourcentage affiché à
//   partir de 2 propositions (SEUIL_THEME), 4 au plus par thème dans le tirage.
// - Les votes réels n'entrent pas dans le calcul : seules les positions sont lues.

import type { Candidat, QuizProposition } from "./types";

export const SEUIL = 5;
export const SEUIL_THEME = 2;
export const SANS_AVIS = "sans-avis";

// Échelle d'accord, dans l'ordre affiché ; « sans avis » en dernier, sans valeur
export const ECHELLE = [
  { id: "d-accord", libelle: "D'accord", valeur: 2 },
  { id: "plutot-d-accord", libelle: "Plutôt d'accord", valeur: 1 },
  { id: "plutot-pas-d-accord", libelle: "Plutôt pas d'accord", valeur: -1 },
  { id: "pas-d-accord", libelle: "Pas d'accord", valeur: -2 },
  { id: SANS_AVIS, libelle: "Sans avis", valeur: null },
] as const;

export type ReponseId = (typeof ECHELLE)[number]["id"];

// Réponses : identifiant de proposition -> point de l'échelle
export type Reponses = Readonly<Record<string, string>>;

const VALEUR = new Map<string, number | null>(
  ECHELLE.map((e) => [e.id, e.valeur]),
);

export const isReponse = (value: unknown): value is ReponseId =>
  typeof value === "string" && VALEUR.has(value);

// Valeur d'une réponse (+2 à -2) ; null pour « sans avis », une réponse absente ou
// inconnue
export function valeur(reponse: string | undefined): number | null {
  return reponse === undefined ? null : (VALEUR.get(reponse) ?? null);
}

export function libelleReponse(reponse: string | undefined): string {
  return (
    ECHELLE.find((e) => e.id === reponse)?.libelle ??
    "sans réponse (comptée sans avis)"
  );
}

// Position d'un candidat sur l'échelle : +2 pour, -2 contre
export const POSITION_VALEUR = { pour: 2, contre: -2 } as const;

// Accord entre une réponse u et une position c, de 0 (opposés) à 1 (identiques)
export function accord(u: number, c: number): number {
  return 1 - Math.abs(u - c) / 4;
}

export type Score =
  | { insuffisant: false; pourcent: number; n: number }
  | { insuffisant: true; n: number };

// Score d'un candidat à partir de la somme de ses accords et de leur nombre
export function score(somme: number, n: number, seuil = SEUIL): Score {
  if (n < seuil) return { insuffisant: true, n };
  return { insuffisant: false, pourcent: Math.round((100 * somme) / n), n };
}

const pluriel = (n: number) => (n > 1 ? "propositions" : "proposition");

// « 73 %, sur 15 propositions » ou, sous le seuil, « position connue sur 3
// propositions » (« aucune position connue » à 0)
export function scoreText(result: Score): string {
  if (result.insuffisant)
    return result.n
      ? `position connue sur ${result.n} ${pluriel(result.n)}`
      : "aucune position connue";
  return `${result.pourcent} %, sur ${result.n} ${pluriel(result.n)}`;
}

// Propositions comptées : celles du tirage qui ont une réponse autre que « sans avis »
export function counted(
  tirage: readonly string[],
  reponses: Reponses,
): string[] {
  return tirage.filter((id) => valeur(reponses[id]) !== null);
}

// Scores de chaque candidat demandé, sur les propositions tirées
export function proximity(
  tirage: readonly string[],
  reponses: Reponses,
  propositions: readonly QuizProposition[],
  candidats: readonly string[],
  seuil = SEUIL,
): Map<string, Score> {
  const byId = new Map(propositions.map((p) => [p.id, p]));
  const tally = new Map(candidats.map((c) => [c, { n: 0, somme: 0 }]));
  for (const id of new Set(counted(tirage, reponses))) {
    const proposition = byId.get(id);
    const u = valeur(reponses[id]);
    if (!proposition || u === null) continue;
    const seen = new Set<string>();
    for (const position of proposition.positions) {
      const count = tally.get(position.candidat);
      // Une position au plus par candidat et par proposition
      if (!count || seen.has(position.candidat)) continue;
      seen.add(position.candidat);
      count.n += 1;
      count.somme += accord(u, POSITION_VALEUR[position.position]);
    }
  }
  return new Map(
    candidats.map((c) => {
      const { somme, n } = tally.get(c) as { n: number; somme: number };
      return [c, score(somme, n, seuil)];
    }),
  );
}

// Scores par thème : thème -> candidat -> score, sur les propositions tirées du thème
export function proximityByTheme(
  tirage: readonly string[],
  reponses: Reponses,
  propositions: readonly QuizProposition[],
  candidats: readonly string[],
  themes: readonly string[],
): Map<string, Map<string, Score>> {
  const themeOf = new Map(propositions.map((p) => [p.id, p.theme]));
  return new Map(
    themes.map((theme) => [
      theme,
      proximity(
        tirage.filter((id) => themeOf.get(id) === theme),
        reponses,
        propositions,
        candidats,
        SEUIL_THEME,
      ),
    ]),
  );
}

// Candidats qui participent au quiz (les retirés et non qualifiés en sont exclus)
const PARTICIPE: ReadonlySet<Candidat["statut"]> = new Set([
  "declare",
  "officiel",
]);

// Candidats du rapport : participants du quiz encore en lice, dans l'ordre reçu
export function reportCandidates(
  candidats: readonly Candidat[],
  participants: readonly string[],
): Candidat[] {
  const allowed = new Set(participants);
  return candidats.filter((c) => allowed.has(c.id) && PARTICIPE.has(c.statut));
}

// Classement (affiché par défaut) : pourcentage décroissant, ex aequo dans l'ordre tiré, candidats
// sous le seuil en fin (dans l'ordre tiré)
export function sortByProximity<T extends string>(
  order: readonly T[],
  scores: ReadonlyMap<string, Score>,
): T[] {
  const rank = (id: T) => {
    const result = scores.get(id);
    return result && !result.insuffisant ? result.pourcent : -1;
  };
  return order
    .map((id, index) => ({ id, index }))
    .sort((a, b) => rank(b.id) - rank(a.id) || a.index - b.index)
    .map(({ id }) => id);
}
