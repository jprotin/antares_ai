// Sous-page Quiz : propositions tirées au sort dans la banque (4 par thème, parmi les
// tirables, présentées thème par thème, ordres tirés au sort), une à la fois, avec un
// bandeau du thème, l'explication et les exemples de la proposition s'il y en a,
// l'échelle d'accord (« sans avis » en dernier), retour en arrière possible, puis rapport (ReportPage). La banque est lue une
// fois à l'ouverture ; ensuite, aucun appel réseau : le tirage et les réponses restent
// dans ce navigateur (quizStorage.ts) ; « Nouveau tirage » en tire d'autres, « Effacer »
// supprime la clé ; « 10 propositions de plus » ajoute au tirage des propositions pas
// encore tirées et reprend le questionnaire sur elles.
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  History,
  Info,
  Lightbulb,
  Shuffle,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";

import { loadQuiz } from "./api";
import { LoadState } from "./LoadState";
import { BaseVersion, Notices } from "./Notices";
import { ECHELLE, reportCandidates } from "./proximity";
import {
  clearSave,
  extendSave,
  newSave,
  readSave,
  resumeSave,
  writeSave,
  type QuizSave,
  type ResumeNotice,
} from "./quizStorage";
import { ReportPage } from "./ReportPage";
import { inVisitOrder } from "./state";
import { ThemeIcon } from "./ThemeIcon";
import { themeAttr } from "./themes";
import type { QuizAxe, QuizData, QuizProposition } from "./types";
import { usePresidentielle } from "./usePresidentielle";
import "./presidentielle.css";

type Load =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; quiz: QuizData };

// Date locale du navigateur (AAAA-MM-JJ)
function today(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// Suites de propositions d'un même thème dans le tirage (un thème par étape ; après
// « 10 propositions de plus », les thèmes reviennent dans de nouvelles étapes)
type Etape = { theme: string; debut: number; ids: string[] };

function etapes(ids: readonly string[], themeOf: ReadonlyMap<string, string>) {
  const result: Etape[] = [];
  ids.forEach((id, index) => {
    const theme = themeOf.get(id) ?? "";
    const last = result[result.length - 1];
    if (last && last.theme === theme) last.ids.push(id);
    else result.push({ theme, debut: index, ids: [id] });
  });
  return result;
}

// Changement de proposition animé (View Transitions) : texte, réponses et bandeau du
// thème glissent à des vitesses différentes (effet de profondeur). Sans l'API, ou si le
// système demande moins d'animations, la mise à jour est immédiate.
function withTransition(update: () => void, sens: "avant" | "arriere") {
  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => unknown;
  };
  const reduce = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  if (!doc.startViewTransition || reduce) {
    update();
    return;
  }
  document.documentElement.dataset.quizSens = sens;
  doc.startViewTransition(() => flushSync(update));
}

function ThemeBanner({
  etape,
  numero,
  total,
  rang,
  axe,
  faites,
}: {
  etape: Etape;
  numero: number;
  total: number;
  rang: number;
  axe: QuizAxe | undefined;
  faites: boolean[];
}) {
  return (
    <div
      className="quiz-banner"
      data-testid="presidentielle-quiz-theme"
      data-theme-etape={etape.theme}
      {...themeAttr(etape.theme)}
    >
      <span className="quiz-banner__fond" aria-hidden>
        <ThemeIcon theme={etape.theme} />
      </span>
      <div className="quiz-banner__icone" aria-hidden>
        <ThemeIcon theme={etape.theme} />
      </div>
      <div className="quiz-banner__texte">
        <p className="quiz-banner__etape">
          Thème {numero} sur {total}
        </p>
        <p className="quiz-banner__titre">{axe?.libelle ?? etape.theme}</p>
        <p className="quiz-banner__rang">
          Proposition {rang} sur {etape.ids.length} de ce thème
        </p>
      </div>
      <ol className="quiz-steps" aria-label="Avancement par thème">
        {faites.map((fait, index) => (
          <li
            key={index}
            className="quiz-steps__pas"
            data-etat={
              index === numero - 1 ? "courant" : fait ? "fait" : "a-venir"
            }
          >
            <span className="sr-only">
              Thème {index + 1}
              {index === numero - 1 ? " (en cours)" : fait ? " (fait)" : ""}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Comprendre({ proposition }: { proposition: QuizProposition }) {
  const { explication, exemples } = proposition;
  if (!explication && !exemples) return null;
  return (
    <div className="grid gap-3" data-testid="presidentielle-comprendre">
      {explication && (
        <p className="quiz-explication" data-explication>
          {explication}
        </p>
      )}
      {exemples && (
        <Collapsible className="grid gap-2">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="w-fit group/exemples"
              data-exemples-bouton
            >
              <Lightbulb aria-hidden />
              Exemples concrets
              <ChevronDown
                aria-hidden
                className="transition-transform group-data-[state=open]/exemples:rotate-180"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="quiz-exemples" data-exemples>
            <div className="quiz-exemple">
              <p className="quiz-exemple__titre">
                Ce qu'en attendent ceux qui la soutiennent
              </p>
              <p>{exemples.partisans}</p>
            </div>
            <div className="quiz-exemple">
              <p className="quiz-exemple__titre">
                Ce qu'objectent ceux qui s'y opposent
              </p>
              <p>{exemples.opposants}</p>
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

function PropositionCard({
  proposition,
  position,
  total,
  answer,
  onAnswer,
  onPrevious,
  onNext,
  focus,
}: {
  proposition: QuizProposition;
  position: number;
  total: number;
  answer: string | undefined;
  onAnswer: (reponse: string) => void;
  onPrevious: () => void;
  onNext: () => void;
  focus: boolean;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const last = position === total;

  // Proposition suivante ou précédente : le focus va au texte (lecteurs d'écran, clavier)
  useEffect(() => {
    if (focus) heading.current?.focus({ preventScroll: true });
  }, [proposition.id, focus]);

  return (
    <Card
      data-testid="presidentielle-quiz"
      data-question={proposition.id}
      className="quiz-card"
      {...themeAttr(proposition.theme)}
    >
      <CardHeader className="grid gap-2">
        <span className="presidentielle-note" data-position>
          Proposition {position} sur {total}
        </span>
        <Progress
          value={(100 * position) / total}
          aria-label={`Avancement : proposition ${position} sur ${total}`}
        />
      </CardHeader>
      <CardContent>
        <div
          key={proposition.id}
          className="grid gap-5 animate-in duration-300 fade-in-0 slide-in-from-right-4 motion-reduce:animate-none"
          data-testid="presidentielle-question"
        >
          <h3
            id={titleId}
            ref={heading}
            tabIndex={-1}
            className="quiz-texte outline-none"
          >
            {proposition.texte}
          </h3>
          <Comprendre proposition={proposition} />
          <RadioGroup
            aria-labelledby={titleId}
            value={answer ?? ""}
            onValueChange={onAnswer}
            className="quiz-options"
          >
            {ECHELLE.map((point) => {
              const id = `${titleId}-${point.id}`;
              return (
                <Label
                  key={point.id}
                  htmlFor={id}
                  className="quiz-option"
                  data-option={point.id}
                >
                  <RadioGroupItem id={id} value={point.id} />
                  <span>{point.libelle}</span>
                </Label>
              );
            })}
          </RadioGroup>
        </div>
      </CardContent>
      <CardFooter className="flex flex-wrap justify-between gap-2 pb-4">
        <Button
          variant="outline"
          onClick={onPrevious}
          disabled={position === 1}
        >
          <ArrowLeft aria-hidden />
          Précédent
        </Button>
        <Button onClick={onNext}>
          {last ? "Voir le rapport" : "Suivant"}
          <ArrowRight aria-hidden />
        </Button>
      </CardFooter>
    </Card>
  );
}

export function QuizPage() {
  const { status, error, base, meta, order } = usePresidentielle();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [save, setSave] = useState<QuizSave | null>(null);
  const [notice, setNotice] = useState<ResumeNotice>(null);
  const [stored, setStored] = useState(true);
  const [index, setIndex] = useState(0);
  const [view, setView] = useState<"questions" | "rapport">("questions");
  const [moved, setMoved] = useState(false);

  // Banque lue une fois ; quiz conservé repris (tirage, réponses), sinon nouveau tirage
  useEffect(() => {
    let alive = true;
    loadQuiz()
      .then((quiz) => {
        if (!alive) return;
        const saved = readSave();
        const resumed = resumeSave(saved, quiz);
        setLoad({ status: "ready", quiz });
        setSave(resumed.save);
        setNotice(resumed.notice);
        if (saved) setStored(writeSave(resumed.save));
        const first = resumed.save.tirage.findIndex(
          (id) => resumed.save.reponses[id] === undefined,
        );
        setIndex(Math.max(first, 0));
        setView(resumed.save.termine_le ? "rapport" : "questions");
      })
      .catch((reason: unknown) => {
        if (alive)
          setLoad({
            status: "error",
            message: reason instanceof Error ? reason.message : String(reason),
          });
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const persist = (next: QuizSave) => {
    setSave(next);
    setStored(writeSave(next));
  };

  const quiz = load.status === "ready" ? load.quiz : null;
  const byId = new Map(quiz?.propositions.map((p) => [p.id, p]) ?? []);
  const axes = new Map(quiz?.axes.map((a) => [a.theme, a]) ?? []);
  const ids = save?.tirage.filter((id) => byId.has(id)) ?? [];
  const currentId = ids[Math.min(index, ids.length - 1)];
  const current = currentId ? byId.get(currentId) : undefined;
  const themeOf = new Map(quiz?.propositions.map((p) => [p.id, p.theme]) ?? []);
  const suite = etapes(ids, themeOf);
  const indexCourant = Math.min(index, ids.length - 1);
  const numeroEtape = suite.findLastIndex((e) => e.debut <= indexCourant) + 1;
  const etapeCourante = suite[numeroEtape - 1];
  const candidats =
    base && quiz
      ? reportCandidates(inVisitOrder(base.candidats, order), quiz.participants)
      : [];

  const clear = () => {
    if (!quiz) return;
    // Clé supprimée ; nouveau tirage, écrit seulement à la première réponse
    setStored(clearSave());
    setSave(newSave(quiz));
    setNotice(null);
    setIndex(0);
    setMoved(true);
    setView("questions");
  };

  // Autres propositions tirées, réponses écartées ; gardé tout de suite
  const redraw = () => {
    if (!quiz) return;
    persist(newSave(quiz));
    setNotice(null);
    setIndex(0);
    setMoved(true);
    setView("questions");
  };

  // Propositions ajoutées à la suite du tirage, réponses gardées ; le questionnaire
  // reprend sur la première ajoutée, le rapport se recalcule sur l'ensemble
  const more = () => {
    if (!quiz || !save) return;
    const next = extendSave(save, quiz);
    if (next.tirage.length === save.tirage.length) return;
    persist(next);
    setIndex(ids.length);
    setMoved(true);
    setView("questions");
  };

  const recalculate = () => {
    if (!quiz || !save) return;
    persist({ ...save, base_version: quiz.version });
    setNotice(null);
  };

  const next = () => {
    if (!save) return;
    setMoved(true);
    if (index < ids.length - 1) {
      withTransition(() => setIndex(index + 1), "avant");
      return;
    }
    persist({ ...save, termine_le: today() });
    setView("rapport");
  };

  const previous = () => {
    setMoved(true);
    withTransition(() => setIndex(Math.max(index - 1, 0)), "arriere");
  };

  const unavailable =
    quiz && (!quiz.disponible || !quiz.banque_version || !ids.length);

  return (
    <section aria-label="Quiz" className="presidentielle">
      <Notices base={base} meta={meta} />
      <LoadState status={status} error={error} loaded={base !== null} />
      <p
        className="presidentielle-note"
        data-testid="presidentielle-quiz-intro"
      >
        Quatre propositions générales par thème, sans nom de candidat ni de
        parti, tirées au sort à chaque nouveau tirage : dites si vous êtes
        d'accord ou non. Vos réponses restent dans ce navigateur : aucune n'est
        envoyée au serveur. Le rapport compare vos réponses aux positions citées
        dans les fiches ; il ne donne aucune recommandation de vote.
      </p>
      {load.status === "loading" && (
        <Skeleton
          className="h-72 w-full"
          role="status"
          aria-label="Chargement du quiz"
        />
      )}
      {load.status === "error" && (
        <Alert variant="destructive" role="alert">
          <TriangleAlert aria-hidden />
          <AlertTitle>Quiz illisible</AlertTitle>
          <AlertDescription>
            <p>La banque du quiz n'a pas pu être lue : {load.message}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setLoad({ status: "loading" });
                setAttempt((n) => n + 1);
              }}
            >
              Réessayer
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {!stored && (
        <Alert role="note" data-notice="stockage">
          <Info aria-hidden />
          <AlertTitle>Réponses non conservées</AlertTitle>
          <AlertDescription>
            Le stockage de ce navigateur est indisponible : vos réponses restent
            en mémoire le temps de la page.
          </AlertDescription>
        </Alert>
      )}
      {notice === "format" && (
        <Alert role="note" data-notice="format">
          <History aria-hidden />
          <AlertTitle>Quiz renouvelé</AlertTitle>
          <AlertDescription>
            Le quiz pose désormais 4 propositions par thème : un nouveau tirage
            est proposé et vos anciennes réponses ont été écartées.
          </AlertDescription>
        </Alert>
      )}
      {notice === "banque" && (
        <Alert role="note" data-notice="banque">
          <History aria-hidden />
          <AlertTitle>Banque du quiz modifiée</AlertTitle>
          <AlertDescription>
            La banque a changé depuis votre dernier quiz : un nouveau tirage est
            proposé et vos anciennes réponses ont été écartées.
          </AlertDescription>
        </Alert>
      )}
      {notice === "base" && (
        <Alert role="note" data-notice="base">
          <History aria-hidden />
          <AlertTitle>Base modifiée depuis votre quiz, recalculer</AlertTitle>
          <AlertDescription>
            <p>
              Des fiches ont changé depuis vos réponses. Vos réponses sont
              gardées ; le rapport sera calculé avec la base actuelle.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={recalculate}>
                Recalculer
              </Button>
              <Button variant="ghost" size="sm" onClick={clear}>
                Effacer
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {unavailable && (
        <Alert role="note" data-notice="quiz-indisponible">
          <Info aria-hidden />
          <AlertTitle>Quiz indisponible</AlertTitle>
          <AlertDescription>
            {quiz.message ??
              "Aucune proposition n'est encore assez couverte par les fiches publiées."}
          </AlertDescription>
        </Alert>
      )}
      {quiz && save && !unavailable && view === "questions" && current && (
        <>
          <h2 className="sr-only">Propositions du quiz</h2>
          {etapeCourante && (
            <ThemeBanner
              key={`${numeroEtape}-${etapeCourante.theme}`}
              etape={etapeCourante}
              numero={numeroEtape}
              total={suite.length}
              rang={indexCourant - etapeCourante.debut + 1}
              axe={axes.get(etapeCourante.theme)}
              faites={suite.map((e) =>
                e.ids.every((id) => save.reponses[id] !== undefined),
              )}
            />
          )}
          <PropositionCard
            proposition={current}
            position={Math.min(index, ids.length - 1) + 1}
            total={ids.length}
            answer={save.reponses[current.id]}
            onAnswer={(reponse) =>
              persist({
                ...save,
                reponses: { ...save.reponses, [current.id]: reponse },
              })
            }
            onPrevious={previous}
            onNext={next}
            focus={moved}
          />
          <div className="flex flex-wrap gap-2">
            {save.termine_le && (
              <Button
                variant="outline"
                onClick={() => {
                  setMoved(true);
                  setView("rapport");
                }}
              >
                Revenir au rapport
              </Button>
            )}
            <Button variant="outline" onClick={redraw}>
              <Shuffle aria-hidden />
              Nouveau tirage
            </Button>
            <Button variant="ghost" onClick={clear}>
              Effacer
            </Button>
          </div>
        </>
      )}
      {quiz &&
        save &&
        !unavailable &&
        view === "rapport" &&
        notice !== "base" &&
        base && (
          <ReportPage
            quiz={quiz}
            candidats={candidats}
            save={save}
            onEdit={() => {
              setIndex(0);
              setMoved(true);
              setView("questions");
            }}
            onResume={() => {
              const first = ids.findIndex(
                (id) => save.reponses[id] === undefined,
              );
              setIndex(Math.max(first, 0));
              setMoved(true);
              setView("questions");
            }}
            onClear={clear}
            onRedraw={redraw}
            onMore={more}
            focus={moved}
          />
        )}
      {quiz && save && !unavailable && view === "rapport" && !base && (
        <Alert role="note" data-notice="rapport-indisponible">
          <Info aria-hidden />
          <AlertTitle>Rapport indisponible</AlertTitle>
          <AlertDescription>
            <p>
              Les fiches n'ont pas pu être lues : le rapport s'affichera quand
              elles le seront. Vos réponses sont gardées.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setIndex(0);
                  setMoved(true);
                  setView("questions");
                }}
              >
                Modifier mes réponses
              </Button>
              <Button variant="ghost" size="sm" onClick={clear}>
                Effacer
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {base && <BaseVersion version={base.version} />}
    </section>
  );
}
