// Tirage et mémoire du quiz, dans ce navigateur seulement (clé
// antares.presidentielle.quiz) : versions de la base et de la banque, propositions
// tirées (dans l'ordre présenté), réponses, date de fin. Rien ne part vers le serveur.
// Chaque accès au stockage est protégé : stockage indisponible ou contenu illisible, le
// quiz continue en mémoire.
// Tirage : 4 propositions par thème du quiz (un seul parcours), parmi les tirables,
// crypto.getRandomValues et Fisher-Yates (shuffle.ts) ; un thème qui en a moins donne ce
// qu'il a, et le tirage est complété dans les autres thèmes. Présentation par thème :
// ordre des thèmes tiré au sort, propositions d'un thème à la suite, dans un ordre tiré.
// « 10 propositions de plus » : PLUS propositions tirables pas encore tirées, 1 par
// thème si possible puis complément, même générateur, ajoutées à la fin du tirage,
// regroupées par thème.

import { isReponse } from "./proximity";
import { shuffle, type Rng } from "./shuffle";
import type { QuizData } from "./types";

export const QUIZ_KEY = "antares.presidentielle.quiz";
export const PAR_THEME = 4;
// Propositions ajoutées par « 10 propositions de plus », et par thème
export const PLUS = 10;
export const PLUS_PAR_THEME = 1;

export type QuizSave = {
  base_version: string;
  banque_version: string;
  // Propositions tirées, dans l'ordre présenté
  tirage: string[];
  reponses: Record<string, string>;
  termine_le: string | null;
  // Propositions par thème au moment du tirage : un tirage d'un autre format (ancien
  // quiz à 2 par thème) est remplacé
  par_theme: number;
};

// « base » : base modifiée depuis le quiz (recalcul proposé) ; « banque » : banque
// changée, nouveau tirage et réponses écartées ; « format » : tirage d'un ancien format
// (autre nombre de propositions par thème), nouveau tirage et réponses écartées
export type ResumeNotice = "base" | "banque" | "format" | null;

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function browserStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === "string");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function checked(value: unknown): QuizSave | null {
  if (!isRecord(value)) return null;
  const {
    base_version,
    banque_version,
    tirage,
    reponses,
    termine_le,
    par_theme,
  } = value;
  if (
    typeof base_version !== "string" ||
    typeof banque_version !== "string" ||
    !isStrings(tirage) ||
    !isRecord(reponses) ||
    !Object.values(reponses).every(isReponse) ||
    !(termine_le === null || typeof termine_le === "string") ||
    !(par_theme === undefined || typeof par_theme === "number")
  )
    return null;
  return {
    base_version,
    banque_version,
    tirage,
    reponses: reponses as Record<string, string>,
    termine_le,
    // Sauvegarde d'avant le champ : ancien format à 2 par thème
    par_theme: typeof par_theme === "number" ? par_theme : 2,
  };
}

export function readSave(
  storage: StorageLike | null = browserStorage(),
): QuizSave | null {
  try {
    const raw = storage?.getItem(QUIZ_KEY);
    return raw ? checked(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function writeSave(
  save: QuizSave,
  storage: StorageLike | null = browserStorage(),
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(QUIZ_KEY, JSON.stringify(save));
    return true;
  } catch {
    return false;
  }
}

export function clearSave(
  storage: StorageLike | null = browserStorage(),
): boolean {
  try {
    if (!storage) return false;
    storage.removeItem(QUIZ_KEY);
    return true;
  } catch {
    return false;
  }
}

// Propositions tirables, par thème des axes (dans l'ordre des axes)
function tirablesParTheme(
  quiz: Pick<QuizData, "axes" | "propositions">,
): Map<string, string[]> {
  const themes = new Map(quiz.axes.map((a) => [a.theme, [] as string[]]));
  for (const p of quiz.propositions)
    if (p.tirable) themes.get(p.theme)?.push(p.id);
  return themes;
}

// Thèmes qui ont moins de PAR_THEME propositions tirables (tirage complété ailleurs)
export function themesIncomplets(
  quiz: Pick<QuizData, "axes" | "propositions">,
): string[] {
  return [...tirablesParTheme(quiz)]
    .filter(([, ids]) => ids.length < PAR_THEME)
    .map(([theme]) => theme);
}

// Regroupement par thème : thèmes dans un ordre tiré au sort, propositions d'un même
// thème à la suite, dans l'ordre reçu (déjà tiré)
function groupedByTheme(
  ids: readonly string[],
  themes: Map<string, string[]>,
  rng?: Rng,
): string[] {
  const themeOf = new Map<string, string>();
  for (const [theme, list] of themes)
    for (const id of list) themeOf.set(id, theme);
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const theme = themeOf.get(id) ?? "";
    groups.set(theme, [...(groups.get(theme) ?? []), id]);
  }
  return shuffle([...groups.keys()], rng).flatMap((t) => groups.get(t) ?? []);
}

// Tirage équilibré : parTheme propositions par thème, complété dans les autres thèmes
// si un thème en manque, jusqu'à taille ; regroupé par thème, ordres tirés au sort
function balanced(
  themes: Map<string, string[]>,
  parTheme: number,
  taille: number,
  rng?: Rng,
): string[] {
  const pris: string[] = [];
  const reste: string[] = [];
  for (const ids of themes.values()) {
    const tires = shuffle(ids, rng);
    pris.push(...tires.slice(0, parTheme));
    reste.push(...tires.slice(parTheme));
  }
  const complement = shuffle(reste, rng).slice(
    0,
    Math.max(taille - pris.length, 0),
  );
  // Plus de thèmes que de places : les places vont à des thèmes tirés au sort
  const tires = shuffle([...pris, ...complement], rng).slice(0, taille);
  return groupedByTheme(tires, themes, rng);
}

// Tirage d'une visite : PAR_THEME propositions par thème, jusqu'à PAR_THEME × nombre
// d'axes
export function draw(
  quiz: Pick<QuizData, "axes" | "propositions">,
  rng?: Rng,
): string[] {
  return balanced(
    tirablesParTheme(quiz),
    PAR_THEME,
    PAR_THEME * quiz.axes.length,
    rng,
  );
}

// Propositions tirables pas encore tirées, par thème
function restantesParTheme(
  quiz: Pick<QuizData, "axes" | "propositions">,
  tirage: readonly string[],
): Map<string, string[]> {
  const tirees = new Set(tirage);
  const themes = tirablesParTheme(quiz);
  for (const [theme, ids] of themes)
    themes.set(
      theme,
      ids.filter((id) => !tirees.has(id)),
    );
  return themes;
}

// Nombre de propositions tirables pas encore tirées (0 : bouton désactivé)
export function restantes(
  quiz: Pick<QuizData, "axes" | "propositions">,
  tirage: readonly string[],
): number {
  let n = 0;
  for (const ids of restantesParTheme(quiz, tirage).values()) n += ids.length;
  return n;
}

// « 10 propositions de plus » : PLUS_PAR_THEME par thème parmi les tirables pas encore
// tirées, complété dans les autres thèmes, jusqu'à PLUS ; ordre tiré au sort
export function drawMore(
  quiz: Pick<QuizData, "axes" | "propositions">,
  tirage: readonly string[],
  rng?: Rng,
): string[] {
  return balanced(restantesParTheme(quiz, tirage), PLUS_PAR_THEME, PLUS, rng);
}

// Tirage prolongé : les nouvelles propositions à la suite, réponses et date gardées
export function extendSave(
  save: QuizSave,
  quiz: QuizData,
  rng?: Rng,
): QuizSave {
  const ajout = drawMore(quiz, save.tirage, rng);
  return ajout.length ? { ...save, tirage: [...save.tirage, ...ajout] } : save;
}

export function newSave(quiz: QuizData, rng?: Rng): QuizSave {
  return {
    base_version: quiz.version,
    banque_version: quiz.banque_version ?? "",
    tirage: draw(quiz, rng),
    reponses: {},
    termine_le: null,
    par_theme: PAR_THEME,
  };
}

// Reprise d'un quiz conservé : même banque, même tirage (propositions qui ne sont plus
// tirables retirées) et réponses gardées ; banque changée ou tirage d'un ancien format,
// nouveau tirage et réponses écartées ; base changée, réponses gardées et recalcul
// proposé.
export function resumeSave(
  saved: QuizSave | null,
  quiz: QuizData,
  rng?: Rng,
): { save: QuizSave; notice: ResumeNotice } {
  if (!saved) return { save: newSave(quiz, rng), notice: null };
  if (saved.banque_version !== (quiz.banque_version ?? ""))
    return { save: newSave(quiz, rng), notice: "banque" };
  if (saved.par_theme !== PAR_THEME)
    return { save: newSave(quiz, rng), notice: "format" };
  const tirables = new Set(
    quiz.propositions.filter((p) => p.tirable).map((p) => p.id),
  );
  const tirage = [...new Set(saved.tirage)].filter((id) => tirables.has(id));
  if (!tirage.length) return { save: newSave(quiz, rng), notice: null };
  const gardees = new Set(tirage);
  const reponses = Object.fromEntries(
    Object.entries(saved.reponses).filter(([id]) => gardees.has(id)),
  );
  return {
    save: { ...saved, tirage, reponses },
    notice: saved.base_version === quiz.version ? null : "base",
  };
}
