// Présidentielle 2027, lot 1 (P27-U-01 à P27-U-08) : tirage au sort de l'ordre des
// candidats (Fisher-Yates, générateur injectable, crypto.getRandomValues en production)
// et ordre de la visite partagé. Propriétés vérifiées par boucles à graine fixe.
// Quiz dynamique : échelle d'accord, proximité, barres à deux pôles, tirage équilibré
// dans la banque et mémoire du quiz dans le navigateur. Lot 4b (P27-U-60 à P27-U-62) :
// nouveautés de la surveillance, lues pour le propriétaire seulement ; positions des
// votes réels.
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  cryptoRng,
  indexBelow,
  shuffle,
  type Rng,
} from "@/features/presidentielle/shuffle";
import {
  askBody,
  postAsk,
  RETRY_MS,
  startAsk,
  type AskOutcome,
} from "@/features/presidentielle/assistant";
import { checkedNouveautes, checkedQuiz } from "@/features/presidentielle/api";
import {
  formatDate,
  POSITION_LABEL,
  safeUrl,
  themeLabel,
} from "@/features/presidentielle/labels";
import {
  poleCounts,
  polesVisible,
  poleText,
  type PoleCount,
} from "@/features/presidentielle/poles";
import {
  accord,
  counted,
  ECHELLE,
  libelleReponse,
  POSITION_VALEUR,
  proximity,
  proximityByTheme,
  reportCandidates,
  SANS_AVIS,
  score,
  SEUIL,
  SEUIL_THEME,
  scoreText,
  sortByProximity,
  valeur,
  type Score,
} from "@/features/presidentielle/proximity";
import {
  browserStorage,
  clearSave,
  draw,
  drawMore,
  extendSave,
  newSave,
  PAR_THEME,
  PLUS,
  QUIZ_KEY,
  readSave,
  restantes,
  resumeSave,
  themesIncomplets,
  writeSave,
  type QuizSave,
  type StorageLike,
} from "@/features/presidentielle/quizStorage";
import {
  inVisitOrder,
  loadSignalements,
  presidentielleStore,
  visitOrder,
} from "@/features/presidentielle/state";
import type {
  AskAnswer,
  AskBody,
  Candidat,
  Mesure,
  Meta,
  Nouveautes,
  QuizAxe,
  QuizData,
  QuizPosition,
  QuizProposition,
  Theme,
} from "@/features/presidentielle/types";
import baseFixture from "../fixtures/api/presidentielle.json";
import quizFixture from "../fixtures/api/presidentielle_quiz.json";

// Générateur reproductible (mulberry32) : entiers de 32 bits
function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

const IDS = ["a", "b", "c", "d"];

// Nouvelle visite : l'ordre est oublié (équivaut à recharger l'application)
const newVisit = () => presidentielleStore.setState({ order: null });
const DRAWS = 24_000;

type Shuffler = (items: readonly string[], rng: Rng) => string[];

// Uniformité sur 4 candidats : chaque ordre (24) entre 800 et 1 200 fois, chaque
// candidat premier entre 23 % et 27 % des tirages
function uniformity(shuffler: Shuffler, seed = 20_270_418) {
  const rng = mulberry32(seed);
  const orders = new Map<string, number>();
  const first = new Map<string, number>();
  for (let i = 0; i < DRAWS; i += 1) {
    const order = shuffler(IDS, rng);
    const key = order.join("");
    orders.set(key, (orders.get(key) ?? 0) + 1);
    first.set(order[0] ?? "", (first.get(order[0] ?? "") ?? 0) + 1);
  }
  const counts = [...orders.values()];
  const shares = IDS.map((id) => (first.get(id) ?? 0) / DRAWS);
  const ordersOk =
    orders.size === 24 && counts.every((n) => n >= 800 && n <= 1_200);
  const firstOk = shares.every((share) => share >= 0.23 && share <= 0.27);
  return { ok: ordersOk && firstOk, orders: orders.size, counts, shares };
}

afterEach(() => {
  vi.restoreAllMocks();
  newVisit();
});

describe("tirage au sort (shuffle.ts)", () => {
  test("P27-U-01 : graine fixe, résultat reproductible", () => {
    const items = ["a", "b", "c", "d", "e", "f", "g"];
    expect(shuffle(items, mulberry32(42))).toEqual(
      shuffle(items, mulberry32(42)),
    );
    expect(shuffle(items, mulberry32(42))).not.toEqual(
      shuffle(items, mulberry32(43)),
    );
  });

  test("P27-U-02 : mêmes éléments, sans perte ni doublon, liste d'origine intacte", () => {
    const items = Object.freeze(["a", "b", "c", "d", "e", "f", "g", "h"]);
    const rng = mulberry32(7);
    for (let i = 0; i < 200; i += 1) {
      const result = shuffle(items, rng);
      expect(result).toHaveLength(items.length);
      expect(new Set(result).size).toBe(items.length);
      expect([...result].sort()).toEqual([...items].sort());
      expect(result).not.toBe(items);
    }
    expect(items).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
  });

  test("P27-U-03 : listes de 0 et 1 élément renvoyées telles quelles", () => {
    const rng = vi.fn(mulberry32(1));
    expect(shuffle([], rng)).toEqual([]);
    expect(rng).not.toHaveBeenCalled();
    expect(shuffle(["seul"], rng)).toEqual(["seul"]);
    expect(rng).not.toHaveBeenCalled();
  });

  test("P27-U-04 : uniformité sur 4 candidats (24 000 tirages)", () => {
    const result = uniformity((items, rng) => shuffle(items, rng));
    expect(result.orders).toBe(24);
    for (const count of result.counts) {
      expect(count).toBeGreaterThanOrEqual(800);
      expect(count).toBeLessThanOrEqual(1_200);
    }
    for (const share of result.shares) {
      expect(share).toBeGreaterThanOrEqual(0.23);
      expect(share).toBeLessThanOrEqual(0.27);
    }
    expect(result.ok).toBe(true);
  });

  test("P27-U-05 : le détecteur trouve le biais d'un tri aléatoire", () => {
    const biased: Shuffler = (items, rng) =>
      [...items].sort(() => rng() / 2 ** 32 - 0.5);
    expect(uniformity(biased).ok).toBe(false);
  });

  test("P27-U-06 : crypto.getRandomValues en production, jamais Math.random", () => {
    const crypto = vi.spyOn(globalThis.crypto, "getRandomValues");
    const random = vi.spyOn(Math, "random");
    const result = shuffle(IDS);
    expect([...result].sort()).toEqual(IDS);
    expect(crypto).toHaveBeenCalledTimes(IDS.length - 1);
    expect(random).not.toHaveBeenCalled();
    const value = cryptoRng();
    expect(Number.isInteger(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThan(2 ** 32);
  });

  test("P27-U-07 : 0 et 2³²−1 donnent un indice valide", () => {
    for (const size of [1, 2, 3, 4, 7, 12, 50]) {
      expect(indexBelow(size, () => 0)).toBe(0);
      expect(indexBelow(size, () => 2 ** 32 - 1)).toBe(size - 1);
    }
    // Valeurs hors intervalle ramenées dans l'intervalle
    expect(indexBelow(4, () => -5)).toBe(0);
    expect(indexBelow(4, () => 2 ** 40)).toBe(3);
    for (const extreme of [0, 2 ** 32 - 1]) {
      const result = shuffle(IDS, () => extreme);
      expect([...result].sort()).toEqual(IDS);
    }
  });
});

describe("ordre de la visite (state.ts)", () => {
  test("P27-U-08 : tiré une fois, partagé, nouveau tirage à la visite suivante", () => {
    newVisit();
    const first = vi.fn(mulberry32(11));
    const page = visitOrder(IDS, first);
    const calls = first.mock.calls.length;
    expect(calls).toBe(IDS.length - 1);
    // L'assistant et le rapport lisent le même ordre, sans nouveau tirage
    const other = vi.fn(mulberry32(99));
    const assistant = visitOrder([...IDS].reverse(), other);
    const report = visitOrder(IDS, other);
    expect(assistant).toEqual(page);
    expect(report).toEqual(page);
    expect(other).not.toHaveBeenCalled();
    expect(first).toHaveBeenCalledTimes(calls);
    // Visite suivante : nouveau tirage
    newVisit();
    const next = vi.fn(mulberry32(99));
    const again = visitOrder(IDS, next);
    expect(next).toHaveBeenCalledTimes(IDS.length - 1);
    expect(again).toEqual(shuffle(IDS, mulberry32(99)));
    // Liste des candidats changée : nouveau tirage, sur la nouvelle liste
    const changed = visitOrder([...IDS, "e"], mulberry32(5));
    expect([...changed].sort()).toEqual([...IDS, "e"]);
  });

  test("candidats rangés dans l'ordre de la visite", () => {
    const candidat = (id: string) => ({ id }) as Candidat;
    const list = ["a", "b", "c", "x"].map(candidat);
    expect(inVisitOrder(list, ["c", "a", "b"]).map((c) => c.id)).toEqual([
      "c",
      "a",
      "b",
      "x",
    ]);
    expect(inVisitOrder(list, null).map((c) => c.id)).toEqual([
      "a",
      "b",
      "c",
      "x",
    ]);
  });
});

describe("libellés (labels.ts)", () => {
  test("safeUrl : seules les adresses https deviennent des liens", () => {
    expect(safeUrl("https://exemple.invalid/programme.pdf")).toBe(
      "https://exemple.invalid/programme.pdf",
    );
    for (const value of [
      "http://exemple.invalid/",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "/relative/chemin",
      "programme.pdf",
      "",
    ])
      expect(safeUrl(value), value).toBeNull();
  });

  test("formatDate : date lisible, valeur illisible rendue telle quelle", () => {
    expect(formatDate("2026-11-20")).toBe("20 novembre 2026");
    expect(formatDate("2026-13-45")).toBe("2026-13-45");
    expect(formatDate("pas une date")).toBe("pas une date");
    expect(formatDate(null)).toBe("");
    expect(formatDate(undefined)).toBe("");
  });

  test("themeLabel : libellé servi, sinon liste des thèmes, sinon identifiant", () => {
    const themes = new Map([["sante", "Santé"]]);
    expect(themeLabel({ theme: "sante", theme_libelle: "Soins" }, themes)).toBe(
      "Soins",
    );
    expect(themeLabel({ theme: "sante" }, themes)).toBe("Santé");
    expect(themeLabel({ theme: "numerique" }, themes)).toBe("numerique");
  });

  test("P27-U-76 : thèmes des fiches hors quiz, libellés servis, absents du quiz", () => {
    // Sortie du routeur sur le jeu fictif : 10 thèmes de la banque, puis les 2 hors
    // quiz (sans axe) ; le quiz n'en connaît aucun, le rapport non plus
    const servis = baseFixture.themes as Theme[];
    expect(servis.map((t) => t.id).slice(-2)).toEqual([
      "culture",
      "solidarites",
    ]);
    expect(servis.filter((t) => t.hors_quiz).map((t) => t.axe)).toEqual([
      null,
      null,
    ]);
    expect(servis.filter((t) => !t.hors_quiz)).toHaveLength(10);
    const labels = new Map(servis.map((t) => [t.id, t.libelle]));
    expect(themeLabel({ theme: "culture" }, labels)).toBe(
      "Culture, sport et vie associative",
    );
    expect(themeLabel({ theme: "solidarites" }, labels)).toBe(
      "Famille et solidarités",
    );
    const quiz = checkedQuiz(quizFixture as unknown as QuizData);
    const horsQuiz = new Set(["culture", "solidarites"]);
    expect(quiz.axes.some((a) => horsQuiz.has(a.theme))).toBe(false);
    expect(quiz.propositions.some((p) => horsQuiz.has(p.theme))).toBe(false);
    const counts = poleCounts(
      quiz.axes,
      quiz.propositions,
      quiz.propositions.map((p) => p.id),
      {},
    );
    expect(counts.some((c) => horsQuiz.has(c.axe.theme))).toBe(false);
  });
});

// Assistant (lot 2, P27-U-10 à P27-U-12) : mise en attente pendant un appel vocal,
// annulation en quittant la page, corps limité à la question, l'ordre et la mention
const ANSWER: AskAnswer = {
  kind: "recherche",
  introduction: "Voici les passages relus qui portent sur votre question.",
  theme: null,
  ordre: ["b", "a"],
  passages: [],
  sans_position: [],
  model: "ollama/gemma4:e4b",
  moteur: "mots",
  base_version: "abc",
};

function scripted(outcomes: AskOutcome[]) {
  const bodies: AskBody[] = [];
  const send = vi.fn(async (body: AskBody) => {
    bodies.push(body);
    return outcomes.shift() ?? { status: "answer" as const, answer: ANSWER };
  });
  return { send, bodies };
}

describe("assistant (assistant.ts)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("P27-U-10 : question gardée pendant un appel, renvoyée toutes les 30 s, une fois à la fin", async () => {
    vi.useFakeTimers();
    const { send, bodies } = scripted([
      { status: "waiting" },
      { status: "waiting" },
    ]);
    let callActive = true;
    const updates: string[] = [];
    startAsk({
      body: () => askBody(" Que proposent-ils ? ", ["b", "a"], callActive),
      onUpdate: (outcome) => updates.push(outcome.status),
      send,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(updates).toEqual(["waiting"]);
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    callActive = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(send).toHaveBeenCalledTimes(3);
    expect(updates).toEqual(["waiting", "waiting", "answer"]);
    // Réponse reçue : plus aucun envoi
    await vi.advanceTimersByTimeAsync(RETRY_MS * 5);
    expect(send).toHaveBeenCalledTimes(3);
    expect(bodies.map((b) => b.appel_en_cours)).toEqual([true, true, false]);
    expect(new Set(bodies.map((b) => b.question))).toEqual(
      new Set(["Que proposent-ils ?"]),
    );
  });

  test("P27-U-11 : quitter la page annule la minuterie et la requête", async () => {
    vi.useFakeTimers();
    const { send } = scripted([{ status: "waiting" }]);
    const updates: string[] = [];
    const cancel = startAsk({
      body: () => askBody("Question", ["a"], true),
      onUpdate: (outcome) => updates.push(outcome.status),
      send,
    });
    await vi.advanceTimersByTimeAsync(0);
    cancel();
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
    expect(send).toHaveBeenCalledTimes(1);
    expect(updates).toEqual(["waiting"]);

    // Annulation pendant la requête : signal levé, aucune mise à jour
    let signal: AbortSignal | undefined;
    const pending = vi.fn(
      (_body: AskBody, s: AbortSignal) =>
        new Promise<AskOutcome>((_resolve, reject) => {
          signal = s;
          s.addEventListener("abort", () => reject(new Error("abort")));
        }),
    );
    const late: string[] = [];
    const stop = startAsk({
      body: () => askBody("Question", ["a"], false),
      onUpdate: (outcome) => late.push(outcome.status),
      send: pending,
    });
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(signal?.aborted).toBe(true);
    expect(late).toEqual([]);
  });

  test("P27-U-12 : corps limité à question, ordre et mention d'appel", async () => {
    const body = askBody("  Et la santé ?  ", ["c", "a", "b"], false);
    expect(Object.keys(body).sort()).toEqual([
      "appel_en_cours",
      "ordre",
      "question",
    ]);
    expect(body).toEqual({
      question: "Et la santé ?",
      ordre: ["c", "a", "b"],
      appel_en_cours: false,
    });
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify(ANSWER), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await postAsk(body)).toEqual({ status: "answer", answer: ANSWER });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("api/presidentielle/ask");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "X-Antares": "1" });
    expect(JSON.parse(String(init.body))).toEqual(body);
  });

  test("postAsk : 409 en attente, erreurs lisibles, serveur injoignable", async () => {
    const reply = (status: number, json: unknown) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify(json), { status })),
      );
    const body = askBody("Q", [], false);
    reply(409, { kind: "attente", retry_after: 30 });
    expect(await postAsk(body)).toEqual({ status: "waiting" });
    reply(503, { detail: "modèle non autorisé pour cette page" });
    expect(await postAsk(body)).toEqual({
      status: "error",
      message: "modèle non autorisé pour cette page",
    });
    reply(500, {});
    expect(await postAsk(body)).toEqual({
      status: "error",
      message: "erreur HTTP 500",
    });
    reply(200, { kind: "recherche" });
    expect(await postAsk(body)).toEqual({
      status: "error",
      message: "réponse du routeur illisible",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("réseau");
      }),
    );
    expect(await postAsk(body)).toEqual({
      status: "error",
      message: "le serveur est injoignable",
    });
  });

  test("startAsk : une panne d'envoi devient une erreur affichable", async () => {
    const updates: AskOutcome[] = [];
    startAsk({
      body: () => askBody("Q", [], false),
      onUpdate: (outcome) => updates.push(outcome),
      send: async () => {
        throw new Error("panne");
      },
    });
    await vi.waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0]).toEqual({
      status: "error",
      message: "le serveur est injoignable",
    });
  });
});

// --- Quiz dynamique : banque, tirage, échelle d'accord -------------------------------

const THEMES = [
  "economie",
  "travail",
  "sante",
  "education",
  "ecologie",
  "immigration",
  "securite",
  "logement",
  "institutions",
  "europe",
];

function axe(theme: string): QuizAxe {
  return {
    theme,
    libelle: `Thème ${theme}`,
    pole_a: `pôle A de ${theme}`,
    pole_b: `pôle B de ${theme}`,
    statut: "gelee",
  };
}

const MESURE: Mesure = {
  id: "m",
  theme: "economie",
  citation: "Citation fictive.",
  nature: "candidat",
  resume: null,
  source: null,
  page: 3,
  ajoutee_le: "2026-11-20",
};

function proposition(
  id: string,
  positions: Record<string, "pour" | "contre"> = {},
  extra: Partial<QuizProposition> = {},
): QuizProposition {
  return {
    id,
    theme: id.replace(/-\d+$/, ""),
    texte: `Proposition ${id}.`,
    pole: "a",
    explication: null,
    exemples: null,
    tirable: true,
    compte: { participants: 3, pour: 0, contre: 0 },
    positions: Object.entries(positions).map(([candidat, position]) => ({
      candidat,
      position,
      mesure: MESURE,
    })),
    ...extra,
  };
}

// Banque de test : n propositions tirables par thème (<thème>-001 …) ; 8 par défaut,
// le double du tirage (PAR_THEME)
function bank(n = 8, themes = THEMES): QuizProposition[] {
  return themes.flatMap((t) =>
    Array.from({ length: n }, (_, i) =>
      proposition(`${t}-${String(i + 1).padStart(3, "0")}`),
    ),
  );
}

function memoryStorage(fail: Partial<Record<keyof StorageLike, boolean>> = {}) {
  const data = new Map<string, string>();
  const storage: StorageLike & { data: Map<string, string> } = {
    data,
    getItem(key) {
      if (fail.getItem) throw new Error("refusé");
      return data.get(key) ?? null;
    },
    setItem(key, value) {
      if (fail.setItem) throw new Error("plein");
      data.set(key, value);
    },
    removeItem(key) {
      if (fail.removeItem) throw new Error("refusé");
      data.delete(key);
    },
  };
  return storage;
}

function quizData(overrides: Partial<QuizData> = {}): QuizData {
  return {
    disponible: true,
    message: null,
    jeu: "demonstration",
    liste: "declares",
    phase: "declares",
    version: "base-1",
    banque_version: "banque-1",
    axes_statut: "gelee",
    barres_visibles: true,
    gel: null,
    participants: ["A", "B"],
    regle_tirable: "deux-pour-un-contre",
    axes: THEMES.map(axe),
    propositions: bank(),
    ...overrides,
  };
}

const ids = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => `economie-${String(i + 1).padStart(3, "0")}`,
  );

describe("échelle d'accord et proximité (proximity.ts)", () => {
  test("échelle : quatre points et « sans avis » en dernier, valeurs de la spec", () => {
    expect(ECHELLE.map((e) => [e.libelle, e.valeur])).toEqual([
      ["D'accord", 2],
      ["Plutôt d'accord", 1],
      ["Plutôt pas d'accord", -1],
      ["Pas d'accord", -2],
      ["Sans avis", null],
    ]);
    expect(valeur("d-accord")).toBe(2);
    expect(valeur(SANS_AVIS)).toBeNull();
    expect(valeur(undefined)).toBeNull();
    expect(valeur("inconnue")).toBeNull();
    expect(libelleReponse(undefined)).toBe("sans réponse (comptée sans avis)");
  });

  test("accord = 1 - |u - c| / 4 : exemples de la page Méthode", () => {
    const pour = POSITION_VALEUR.pour;
    expect([2, 1, -1, -2].map((u) => accord(u, pour))).toEqual([
      1, 0.75, 0.25, 0,
    ]);
    expect(
      [2, 1, -1, -2].map((u) => accord(u, POSITION_VALEUR.contre)),
    ).toEqual([0, 0.25, 0.75, 1]);
  });

  test("moyenne des accords : 81 % sur 12 propositions", () => {
    const tirage = ids(12);
    const reponses: Record<string, string> = {};
    tirage.forEach((id, i) => {
      reponses[id] = i < 9 ? "d-accord" : "plutot-pas-d-accord";
    });
    const propositions = tirage.map((id) => proposition(id, { A: "pour" }));
    const result = proximity(tirage, reponses, propositions, ["A"]).get(
      "A",
    ) as Score;
    // 9 × 1 + 3 × 0,25 = 9,75 ; 9,75 / 12 = 0,8125 -> 81 %
    expect(result).toEqual({ insuffisant: false, pourcent: 81, n: 12 });
    expect(scoreText(result)).toBe("81 %, sur 12 propositions");
  });

  test("sous 5 propositions : « position connue sur n propositions », jamais 100 %", () => {
    const tirage = ids(4);
    const reponses = Object.fromEntries(tirage.map((id) => [id, "d-accord"]));
    const propositions = tirage.map((id) => proposition(id, { B: "pour" }));
    const result = proximity(tirage, reponses, propositions, ["B"]).get(
      "B",
    ) as Score;
    expect(result).toEqual({ insuffisant: true, n: 4 });
    expect(scoreText(result)).toBe("position connue sur 4 propositions");
    expect(scoreText(score(1, 1))).toBe("position connue sur 1 proposition");
    expect(scoreText(score(0, 0))).toBe("aucune position connue");
    // Seuil : 5 propositions, pourcentage toujours accompagné de leur nombre
    expect(SEUIL).toBe(5);
    expect(score(5, 5)).toEqual({ insuffisant: false, pourcent: 100, n: 5 });
    expect(scoreText(score(5, 5))).toBe("100 %, sur 5 propositions");
    expect(score(4, 4).insuffisant).toBe(true);
  });

  test("« sans avis » et sans réponse : proposition retirée pour tous", () => {
    const tirage = ids(12);
    const reponses: Record<string, string> = Object.fromEntries(
      tirage.map((id) => [id, "pas-d-accord"]),
    );
    reponses[tirage[0] as string] = SANS_AVIS;
    delete reponses[tirage[1] as string];
    const propositions = tirage.map((id) =>
      proposition(id, { A: "pour", B: "contre" }),
    );
    const scores = proximity(tirage, reponses, propositions, ["A", "B"]);
    expect(scores.get("A")).toEqual({ insuffisant: false, pourcent: 0, n: 10 });
    expect(scores.get("B")).toEqual({
      insuffisant: false,
      pourcent: 100,
      n: 10,
    });
    expect(counted(tirage, reponses)).toHaveLength(10);
  });

  test("position inconnue : la proposition ne compte pas pour ce candidat", () => {
    const tirage = ids(12);
    const reponses = Object.fromEntries(tirage.map((id) => [id, "d-accord"]));
    const propositions = tirage.map((id, i) =>
      proposition(id, i < 4 ? { A: "pour", C: "contre" } : { A: "pour" }),
    );
    const scores = proximity(tirage, reponses, propositions, ["A", "C"]);
    expect(scores.get("A")).toEqual({
      insuffisant: false,
      pourcent: 100,
      n: 12,
    });
    expect(scores.get("C")).toEqual({ insuffisant: true, n: 4 });
  });

  test("proposition hors du tirage ou inconnue : jamais comptée ; doublons ignorés", () => {
    const tirage = [...ids(10), "inconnue-001", "economie-001"];
    const reponses = Object.fromEntries(
      [...ids(12), "inconnue-001"].map((id) => [id, "d-accord"]),
    );
    const propositions = ids(12).map((id) => proposition(id, { A: "pour" }));
    const doublee = proposition("economie-001", { A: "pour" });
    doublee.positions.push({
      candidat: "A",
      position: "contre",
      mesure: MESURE,
    });
    propositions[0] = doublee;
    expect(proximity(tirage, reponses, propositions, ["A"]).get("A")).toEqual({
      insuffisant: false,
      pourcent: 100,
      n: 10,
    });
  });

  test("symétrie et bornes sur 1 000 tirages aléatoires", () => {
    const rng = mulberry32(31);
    const points = ECHELLE.map((e) => e.id);
    for (let k = 0; k < 1_000; k += 1) {
      const tirage = ids(20);
      const reponses = Object.fromEntries(
        tirage.map((id) => [id, points[rng() % points.length] as string]),
      );
      const sens = (n: number) => (n % 2 ? "pour" : "contre");
      const propositions = tirage.map((id) =>
        proposition(id, { A: sens(rng()), B: sens(rng()) }),
      );
      // Inverser toutes les réponses et toutes les positions : même score
      const miroir = Object.fromEntries(
        Object.entries(reponses).map(([id, r]) => [
          id,
          (
            {
              "d-accord": "pas-d-accord",
              "pas-d-accord": "d-accord",
              "plutot-d-accord": "plutot-pas-d-accord",
              "plutot-pas-d-accord": "plutot-d-accord",
            } as Record<string, string>
          )[r] ?? r,
        ]),
      );
      const inverses = propositions.map((p) => ({
        ...p,
        positions: p.positions.map((x) => ({
          ...x,
          position:
            x.position === "pour" ? ("contre" as const) : ("pour" as const),
        })),
      }));
      const a = proximity(tirage, reponses, propositions, ["A", "B"]);
      const b = proximity(tirage, miroir, inverses, ["A", "B"]);
      expect(b).toEqual(a);
      for (const result of a.values())
        if (!result.insuffisant) {
          expect(result.pourcent).toBeGreaterThanOrEqual(0);
          expect(result.pourcent).toBeLessThanOrEqual(100);
        }
    }
  });

  test("20 propositions et 12 candidats : médiane de 50 calculs sous 200 ms", () => {
    const tirage = ids(20);
    const candidats = Array.from({ length: 12 }, (_, i) => `c${i}`);
    const reponses = Object.fromEntries(tirage.map((id) => [id, "d-accord"]));
    const propositions = tirage.map((id) =>
      proposition(id, Object.fromEntries(candidats.map((c) => [c, "pour"]))),
    );
    const durees = Array.from({ length: 50 }, () => {
      const debut = performance.now();
      proximity(tirage, reponses, propositions, candidats);
      return performance.now() - debut;
    }).sort((a, b) => a - b);
    expect(durees[25]).toBeLessThan(200);
  });

  test("P27-U-29 : candidats retirés ou non qualifiés absents du rapport", () => {
    const candidats = (baseFixture.candidats as unknown as Candidat[]).map(
      (c) => c,
    );
    const rapport = reportCandidates(
      candidats,
      candidats.map((c) => c.id),
    ).map((c) => c.id);
    expect(rapport).not.toContain("gaston-fictorin");
    expect(
      reportCandidates(candidats, ["aline-fictiva"]).map((c) => c.id),
    ).toEqual(["aline-fictiva"]);
  });

  test("P27-U-51 : tri par proximité, ex aequo dans l'ordre tiré, insuffisant en fin", () => {
    const scores = new Map<string, Score>([
      ["a", { insuffisant: true, n: 3 }],
      ["b", { insuffisant: false, pourcent: 40, n: 12 }],
      ["c", { insuffisant: false, pourcent: 80, n: 12 }],
      ["d", { insuffisant: false, pourcent: 40, n: 15 }],
    ]);
    expect(sortByProximity(["a", "b", "c", "d"], scores)).toEqual([
      "c",
      "b",
      "d",
      "a",
    ]);
  });
});

describe("barres à deux pôles (poles.ts)", () => {
  test("d'accord penche vers le pôle de la proposition, pas d'accord vers l'autre", () => {
    const propositions = [
      proposition("economie-001", {}, { pole: "a" }),
      proposition("economie-002", {}, { pole: "a" }),
      proposition("economie-003", {}, { pole: "b" }),
      proposition("economie-004", {}, { pole: "b" }),
      proposition("sante-001", {}, { pole: "a" }),
    ];
    const reponses = {
      "economie-001": "d-accord",
      "economie-002": "plutot-pas-d-accord",
      "economie-003": "pas-d-accord",
      "economie-004": SANS_AVIS,
      "sante-001": "plutot-d-accord",
    };
    const tirage = propositions.map((p) => p.id);
    const [economie, , sante] = poleCounts(
      THEMES.map(axe),
      propositions,
      tirage,
      reponses,
    ) as PoleCount[];
    expect(economie).toMatchObject({ a: 2, b: 1, valeur: 67 });
    expect(poleText(economie as PoleCount)).toBe(
      "2 vers pôle A de economie, 1 vers pôle B de economie",
    );
    expect(sante).toMatchObject({ a: 1, b: 0, valeur: 100 });
  });

  test("sans réponse placée : valeur null ; propositions hors tirage ignorées", () => {
    const propositions = [proposition("travail-001")];
    const counts = poleCounts(THEMES.map(axe), propositions, [], {
      "travail-001": "d-accord",
    });
    expect(counts.every((c) => c.valeur === null)).toBe(true);
    expect(counts).toHaveLength(10);
  });

  test("axes non gelés : barres masquées", () => {
    expect(polesVisible({ axes_statut: "gelee", barres_visibles: true })).toBe(
      true,
    );
    for (const statut of ["brouillon", "validee"] as const)
      expect(
        polesVisible({ axes_statut: statut, barres_visibles: false }),
      ).toBe(false);
    expect(
      polesVisible({ axes_statut: "validee", barres_visibles: true }),
    ).toBe(false);
  });

  test("checkedQuiz : forme contrôlée, positions mal formées écartées", () => {
    const quiz = checkedQuiz(quizFixture as unknown as QuizData);
    expect(quiz.axes).toHaveLength(10);
    expect(quiz.propositions.length).toBeGreaterThan(0);
    const doublee = proposition("economie-001", { A: "pour" });
    doublee.positions.push(
      { candidat: "A", position: "contre", mesure: MESURE },
      {
        candidat: "B",
        position: "neutre",
        mesure: MESURE,
      } as unknown as QuizPosition,
      {
        candidat: "C",
        position: "pour",
        mesure: null,
      } as unknown as QuizPosition,
    );
    const nettoye = checkedQuiz(quizData({ propositions: [doublee] }));
    expect(nettoye.propositions[0]?.positions.map((p) => p.position)).toEqual([
      "pour",
    ]);
    for (const casse of [
      { axes: null },
      { propositions: [{ ...doublee, pole: "mixte" }] },
      { propositions: [{ ...doublee, tirable: "oui" }] },
      { axes: [{ theme: 1 }] },
    ])
      expect(() =>
        checkedQuiz(quizData(casse as unknown as Partial<QuizData>)),
      ).toThrow("illisible");
  });
});

describe("tirage et mémoire du quiz (quizStorage.ts)", () => {
  test("tirage équilibré : 40 propositions, 4 par thème, regroupées par thème, sans doublon", () => {
    const rng = mulberry32(20);
    const quiz = quizData({
      propositions: [
        ...bank(),
        proposition("economie-099", {}, { tirable: false }),
      ],
    });
    for (let k = 0; k < 500; k += 1) {
      const tirage = draw(quiz, rng);
      expect(PAR_THEME).toBe(4);
      expect(tirage).toHaveLength(40);
      expect(new Set(tirage).size).toBe(40);
      expect(tirage).not.toContain("economie-099");
      const parTheme = new Map<string, number>();
      for (const id of tirage) {
        const theme = id.replace(/-\d+$/, "");
        parTheme.set(theme, (parTheme.get(theme) ?? 0) + 1);
      }
      expect([...parTheme.values()]).toEqual(Array(10).fill(PAR_THEME));
      // Thème par thème : les propositions d'un thème se suivent
      const suites = tirage.filter(
        (id, i) => i === 0 || id.split("-")[0] !== tirage[i - 1]?.split("-")[0],
      );
      expect(suites).toHaveLength(10);
    }
  });

  test("tirage : chaque proposition d'un thème a sa chance, ordre aléatoire", () => {
    const rng = mulberry32(7);
    const vues = new Map<string, number>();
    const premieres = new Set<string>();
    for (let k = 0; k < 2_000; k += 1) {
      const tirage = draw(quizData(), rng);
      premieres.add((tirage[0] as string).replace(/-\d+$/, ""));
      for (const id of tirage) vues.set(id, (vues.get(id) ?? 0) + 1);
    }
    // 8 propositions par thème, 4 tirées : chacune environ une fois sur deux
    for (const n of vues.values()) {
      expect(n).toBeGreaterThan(850);
      expect(n).toBeLessThan(1_150);
    }
    expect(vues.size).toBe(80);
    // L'ordre des thèmes est tiré au sort
    expect(premieres.size).toBe(10);
  });

  test("thème qui manque : tirage complété dans les autres thèmes, indiqué", () => {
    const propositions = [
      ...bank(6, THEMES.slice(2)),
      proposition("economie-001"),
    ];
    const quiz = quizData({ propositions });
    expect(themesIncomplets(quiz)).toEqual(["economie", "travail"]);
    const tirage = draw(quiz, mulberry32(3));
    // 8 thèmes × 4 + 1, complété à 40 dans les thèmes qui en ont plus
    expect(tirage).toHaveLength(40);
    expect(tirage).toContain("economie-001");
    expect(tirage.some((id) => id.startsWith("travail-"))).toBe(false);
    // Banque trop petite : tout ce qui est tirable, sans plus
    const petit = quizData({ propositions: bank(1, THEMES.slice(0, 3)) });
    expect(draw(petit, mulberry32(3)).sort()).toEqual([
      "economie-001",
      "sante-001",
      "travail-001",
    ]);
    expect(draw(quizData({ propositions: [] }))).toEqual([]);
  });

  test("tirage par crypto.getRandomValues par défaut, jamais Math.random", () => {
    const random = vi.spyOn(Math, "random");
    const crypto = vi.spyOn(globalThis.crypto, "getRandomValues");
    draw(quizData());
    expect(crypto).toHaveBeenCalled();
    expect(random).not.toHaveBeenCalled();
  });

  test("10 propositions de plus : pas encore tirées, 1 par thème, ordre aléatoire", () => {
    const rng = mulberry32(60);
    const quiz = quizData();
    for (let k = 0; k < 300; k += 1) {
      const tirage = draw(quiz, rng);
      expect(restantes(quiz, tirage)).toBe(40);
      const ajout = drawMore(quiz, tirage, rng);
      expect(ajout).toHaveLength(PLUS);
      expect(new Set(ajout).size).toBe(PLUS);
      expect(ajout.some((id) => tirage.includes(id))).toBe(false);
      const themes = new Set(ajout.map((id) => id.replace(/-\d+$/, "")));
      expect(themes.size).toBe(10);
    }
    // Ordre aléatoire : le premier ajouté n'est pas toujours du même thème
    const premiers = new Set<string>();
    for (let k = 0; k < 200; k += 1)
      premiers.add((drawMore(quiz, [], rng)[0] as string).replace(/-\d+$/, ""));
    expect(premiers.size).toBe(10);
  });

  test("10 propositions de plus : thème épuisé complété ailleurs, puis plus rien", () => {
    const quiz = quizData({
      propositions: [
        ...bank(8, THEMES.slice(1)),
        ...bank(4, ["economie"]),
        proposition("economie-099", {}, { tirable: false }),
      ],
    });
    const rng = mulberry32(61);
    let tirage = draw(quiz, rng);
    // economie : ses 4 tirables sont déjà tirées ; complément dans les autres thèmes
    const ajout = drawMore(quiz, tirage, rng);
    expect(ajout).toHaveLength(PLUS);
    expect(ajout.some((id) => id.startsWith("economie-"))).toBe(false);
    tirage = [...tirage, ...ajout];
    expect(restantes(quiz, tirage)).toBe(76 - 50);
    while (restantes(quiz, tirage) >= PLUS)
      tirage = [...tirage, ...drawMore(quiz, tirage, rng)];
    // Moins de 10 restantes : toutes, sans plus
    const fin = drawMore(quiz, tirage, rng);
    expect(fin).toHaveLength(6);
    tirage = [...tirage, ...fin];
    expect(new Set(tirage).size).toBe(76);
    expect(tirage).not.toContain("economie-099");
    expect(restantes(quiz, tirage)).toBe(0);
    expect(drawMore(quiz, tirage, rng)).toEqual([]);
  });

  test("tirage prolongé : à la suite, réponses et date gardées ; rien à ajouter : inchangé", () => {
    const quiz = quizData();
    const save: QuizSave = {
      ...newSave(quiz, mulberry32(62)),
      termine_le: "2027-03-20",
    };
    save.reponses = { [save.tirage[0] as string]: "d-accord" };
    const plus = extendSave(save, quiz, mulberry32(63));
    expect(plus.tirage).toHaveLength(50);
    expect(plus.tirage.slice(0, 40)).toEqual(save.tirage);
    expect(plus.reponses).toEqual(save.reponses);
    expect(plus.termine_le).toBe("2027-03-20");
    expect(plus.base_version).toBe(save.base_version);
    // Gardé et repris tel quel (même banque)
    const storage = memoryStorage();
    writeSave(plus, storage);
    expect(resumeSave(readSave(storage), quiz).save).toEqual(plus);
    let tout = plus;
    for (const graine of [64, 65, 67])
      tout = extendSave(tout, quiz, mulberry32(graine));
    expect(tout.tirage).toHaveLength(80);
    expect(extendSave(tout, quiz, mulberry32(66))).toBe(tout);
  });

  test("10 propositions de plus par crypto.getRandomValues, jamais Math.random", () => {
    const random = vi.spyOn(Math, "random");
    const crypto = vi.spyOn(globalThis.crypto, "getRandomValues");
    drawMore(quizData(), []);
    expect(crypto).toHaveBeenCalled();
    expect(random).not.toHaveBeenCalled();
  });

  test("écrire, relire, effacer la clé antares.presidentielle.quiz", () => {
    const storage = memoryStorage();
    const save = newSave(quizData(), mulberry32(47));
    writeSave(
      {
        ...save,
        reponses: { [save.tirage[0] as string]: "plutot-d-accord" },
        termine_le: "2027-03-20",
      },
      storage,
    );
    expect([...storage.data.keys()]).toEqual([QUIZ_KEY]);
    const back = readSave(storage) as QuizSave;
    expect(back.termine_le).toBe("2027-03-20");
    expect(back.tirage).toEqual(save.tirage);
    expect(Object.keys(back).sort()).toEqual(
      [
        "banque_version",
        "base_version",
        "par_theme",
        "reponses",
        "termine_le",
        "tirage",
      ].sort(),
    );
    expect(clearSave(storage)).toBe(true);
    expect(storage.data.size).toBe(0);
    expect(readSave(storage)).toBeNull();
  });

  test("contenu illisible ou stockage qui lève : quiz en mémoire, sans plantage", () => {
    const storage = memoryStorage();
    for (const raw of [
      "{",
      "null",
      "[]",
      '"texte"',
      JSON.stringify({ base_version: 1 }),
      JSON.stringify({ ...newSave(quizData()), reponses: { q: 3 } }),
      JSON.stringify({ ...newSave(quizData()), reponses: { q: "peut-etre" } }),
      JSON.stringify({ ...newSave(quizData()), tirage: [1] }),
      JSON.stringify({ ...newSave(quizData()), termine_le: 5 }),
      JSON.stringify({ ...newSave(quizData()), par_theme: "4" }),
      // Ancien format (grille fixe) : écarté
      JSON.stringify({
        base_version: "b",
        grille_version: "g",
        ordre_questions: [],
        ordre_options: {},
        reponses: {},
        termine_le: null,
      }),
    ]) {
      storage.data.set(QUIZ_KEY, raw);
      expect(readSave(storage)).toBeNull();
    }
    const broken = memoryStorage({
      getItem: true,
      setItem: true,
      removeItem: true,
    });
    expect(readSave(broken)).toBeNull();
    expect(writeSave(newSave(quizData()), broken)).toBe(false);
    expect(clearSave(broken)).toBe(false);
    expect(readSave(null)).toBeNull();
    expect(writeSave(newSave(quizData()), null)).toBe(false);
    expect(clearSave(null)).toBe(false);
    expect(resumeSave(readSave(broken), quizData()).notice).toBeNull();
  });

  test("browserStorage : localStorage s'il existe, null s'il lève", () => {
    const fake = memoryStorage();
    vi.stubGlobal("localStorage", fake);
    expect(browserStorage()).toBe(fake);
    vi.unstubAllGlobals();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    try {
      expect(browserStorage()).toBeNull();
    } finally {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
    expect(browserStorage()).toBeNull();
  });

  test("reprise : même tirage et mêmes réponses ; base modifiée : recalcul proposé", () => {
    const quiz = quizData();
    const saved: QuizSave = {
      ...newSave(quiz, mulberry32(49)),
      termine_le: "2027-03-20",
    };
    saved.reponses = { [saved.tirage[3] as string]: "pas-d-accord" };
    const same = resumeSave(saved, quiz, mulberry32(1));
    expect(same.notice).toBeNull();
    expect(same.save).toEqual(saved);
    const base = resumeSave(saved, quizData({ version: "base-2" }));
    expect(base.notice).toBe("base");
    expect(base.save.reponses).toEqual(saved.reponses);
    expect(base.save.tirage).toEqual(saved.tirage);
  });

  test("banque modifiée : nouveau tirage, réponses écartées, avec un message", () => {
    const quiz = quizData();
    const saved = newSave(quiz, mulberry32(50));
    saved.reponses = { [saved.tirage[0] as string]: "d-accord" };
    const { save, notice } = resumeSave(
      saved,
      quizData({ banque_version: "banque-2" }),
      mulberry32(51),
    );
    expect(notice).toBe("banque");
    expect(save.reponses).toEqual({});
    expect(save.banque_version).toBe("banque-2");
    expect(save.tirage).toHaveLength(40);
    expect(newSave(quizData({ banque_version: null })).banque_version).toBe("");
  });

  test("reprise : proposition devenue non tirable retirée du tirage et des réponses", () => {
    const quiz = quizData();
    const saved = newSave(quiz, mulberry32(52));
    const [retiree, gardee] = saved.tirage as [string, string];
    saved.reponses = { [retiree]: "d-accord", [gardee]: "pas-d-accord" };
    const moins = quizData({
      propositions: quiz.propositions.map((p) =>
        p.id === retiree ? { ...p, tirable: false } : p,
      ),
    });
    const { save } = resumeSave(saved, moins);
    expect(save.tirage).toHaveLength(39);
    expect(save.tirage).not.toContain(retiree);
    expect(save.reponses).toEqual({ [gardee]: "pas-d-accord" });
    // Plus rien de tirable dans l'ancien tirage : nouveau tirage
    const vide = quizData({
      propositions: quiz.propositions.map((p) =>
        saved.tirage.includes(p.id) ? { ...p, tirable: false } : p,
      ),
    });
    const repris = resumeSave(saved, vide, mulberry32(53)).save;
    expect(repris.tirage).toHaveLength(40);
    expect(repris.tirage.some((id) => saved.tirage.includes(id))).toBe(false);
  });

  test("ancien quiz à 2 par thème : nouveau tirage, réponses écartées, avec un message", () => {
    const quiz = quizData();
    const ancien = newSave(quiz, mulberry32(54));
    const brut: Record<string, unknown> = {
      ...ancien,
      tirage: ancien.tirage.slice(0, 20),
      reponses: { [ancien.tirage[0] as string]: "d-accord" },
    };
    // Sauvegarde d'avant le champ par_theme : lue comme 2 par thème
    delete brut.par_theme;
    const storage = memoryStorage();
    storage.data.set(QUIZ_KEY, JSON.stringify(brut));
    const lu = readSave(storage) as QuizSave;
    expect(lu.par_theme).toBe(2);
    const { save, notice } = resumeSave(lu, quiz, mulberry32(55));
    expect(notice).toBe("format");
    expect(save.reponses).toEqual({});
    expect(save.tirage).toHaveLength(40);
    expect(save.par_theme).toBe(PAR_THEME);
  });

  test("jeu fictif : seules les propositions tirables du routeur sont tirées", () => {
    const quiz = checkedQuiz(quizFixture as unknown as QuizData);
    const tirables = quiz.propositions
      .filter((p) => p.tirable)
      .map((p) => p.id);
    expect(tirables.length).toBeGreaterThan(0);
    const tirage = draw(quiz, mulberry32(9));
    expect([...tirage].sort()).toEqual([...tirables].sort());
    expect(themesIncomplets(quiz).length).toBeGreaterThan(0);
  });
});

describe("rapport par thème et aide à la compréhension", () => {
  test("proximité par thème : calcul limité au thème, seuil de 2 propositions", () => {
    const propositions = [
      proposition("economie-001", { A: "pour", B: "contre" }),
      proposition("economie-002", { A: "pour" }),
      proposition("sante-001", { A: "contre", B: "contre" }),
    ];
    const reponses = {
      "economie-001": "d-accord",
      "economie-002": "plutot-d-accord",
      "sante-001": "d-accord",
    };
    const tirage = ["economie-001", "economie-002", "sante-001"];
    const parTheme = proximityByTheme(
      tirage,
      reponses,
      propositions,
      ["A", "B"],
      ["economie", "sante", "europe"],
    );
    expect(SEUIL_THEME).toBe(2);
    // A, économie : (1 + 0,75) / 2 = 88 % ; B : une seule position, sous le seuil
    expect(parTheme.get("economie")?.get("A")).toEqual({
      insuffisant: false,
      pourcent: 88,
      n: 2,
    });
    expect(parTheme.get("economie")?.get("B")).toEqual({
      insuffisant: true,
      n: 1,
    });
    expect(parTheme.get("sante")?.get("A")).toEqual({
      insuffisant: true,
      n: 1,
    });
    // Thème sans proposition tirée : aucune position connue
    expect(parTheme.get("europe")?.get("A")).toEqual({
      insuffisant: true,
      n: 0,
    });
    // Le calcul global, lui, garde le seuil de 5
    expect(proximity(tirage, reponses, propositions, ["A"]).get("A")).toEqual({
      insuffisant: true,
      n: 3,
    });
  });

  test("explication et exemples : gardés s'ils sont bien formés, sinon null", () => {
    const exemples = { partisans: "Un effet.", opposants: "Une objection." };
    const quiz = checkedQuiz(
      quizData({
        propositions: [
          proposition("economie-001", {}, { explication: "Texte.", exemples }),
          proposition(
            "economie-002",
            {},
            {
              explication: "",
              exemples: {
                partisans: "Un effet.",
              } as unknown as typeof exemples,
            },
          ),
          // Routeur plus ancien : champs absents
          {
            ...proposition("economie-003"),
            explication: undefined,
            exemples: undefined,
          } as unknown as QuizProposition,
        ],
      }),
    );
    expect(quiz.propositions.map((p) => [p.explication, p.exemples])).toEqual([
      ["Texte.", exemples],
      [null, null],
      [null, null],
    ]);
  });
});

describe("surveillance et votes réels (lot 4b)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    presidentielleStore.setState({ nouveautes: [] });
  });

  const SIGNALEMENT = {
    url: "https://aline.exemple.invalid/programme",
    candidat: "aline-fictiva",
    nom: "Aline Fictiva",
    detecte_le: "2026-11-21T06:30:00+00:00",
  };
  const owner = { guest: false, sharing: false } as Meta;

  test("P27-U-60 : signalements mal formés écartés, réponse illisible refusée", () => {
    const answer = {
      signalements: [SIGNALEMENT, { url: 3 }, null, { ...SIGNALEMENT, nom: 1 }],
    } as unknown as Nouveautes;
    expect(checkedNouveautes(answer)).toEqual([SIGNALEMENT]);
    expect(() => checkedNouveautes({} as Nouveautes)).toThrow("illisible");
  });

  test("P27-U-61 : propriétaire seulement ; refus du routeur : rien", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ signalements: [SIGNALEMENT] }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await loadSignalements({ ...owner, guest: true, sharing: true });
    await loadSignalements(null);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(presidentielleStore.getState().nouveautes).toEqual([]);
    await loadSignalements(owner);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("api/presidentielle/nouveautes");
    expect(presidentielleStore.getState().nouveautes).toEqual([SIGNALEMENT]);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: "réservé" }), { status: 403 }),
      ),
    );
    await loadSignalements(owner);
    expect(presidentielleStore.getState().nouveautes).toEqual([]);
  });

  test("P27-U-62 : chaque position de vote a un libellé, sans « n'a pas voté »", () => {
    expect(Object.keys(POSITION_LABEL).sort()).toEqual([
      "abstention",
      "contre",
      "non_votant",
      "pour",
      "sans_vote",
    ]);
    for (const label of Object.values(POSITION_LABEL))
      expect(label).not.toMatch(/n'a pas voté/i);
  });
});
