// Rapport du quiz, écran final de la sous-page Quiz, en trois niveaux :
// 1. synthèse : proximité de chaque candidat avec l'ensemble des réponses, classée par
//    pourcentage (ex aequo dans l'ordre tiré au sort ; « Ordre tiré au sort » à la
//    demande), candidats sous le seuil en fin de liste ;
// 2. un bloc par thème : barre à deux pôles (une fois les axes gelés) et classement des
//    candidats sur les propositions du thème (seuil SEUIL_THEME) ;
// 3. détail en accordéon, thème puis proposition : votre réponse, l'explication, puis les
//    candidats « pour » et « contre » avec citation, source et page.
// Même gabarit pour tous les candidats, aucune recommandation de vote. Calculé dans le
// navigateur, sans appel réseau. « 10 propositions de plus » prolonge le tirage
// (QuizPage) ; désactivé, avec son explication, quand toutes les tirables sont tirées.
import { ChevronDown, ChevronsUpDown, Info, Shuffle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";

import { formatDate, NO_POSITION } from "./labels";
import { NatureTag } from "./NatureTag";
import { poleCounts, polesVisible, poleText, type PoleCount } from "./poles";
import {
  counted,
  libelleReponse,
  proximity,
  proximityByTheme,
  scoreText,
  SEUIL,
  SEUIL_THEME,
  sortByProximity,
  type Score,
} from "./proximity";
import {
  PLUS,
  restantes,
  themesIncomplets,
  type QuizSave,
} from "./quizStorage";
import { SourceLink } from "./SourceLink";
import { ThemeIcon } from "./ThemeIcon";
import { themeAttr } from "./themes";
import type {
  Candidat,
  QuizAxe,
  QuizData,
  QuizPosition,
  QuizProposition,
} from "./types";

type Props = {
  quiz: QuizData;
  // Candidats du rapport, dans l'ordre tiré pour la visite
  candidats: Candidat[];
  save: QuizSave;
  onEdit: () => void;
  // Reprise sur la première proposition sans réponse (prolongation interrompue)
  onResume: () => void;
  onClear: () => void;
  onRedraw: () => void;
  // « 10 propositions de plus » : prolonge le tirage et reprend le questionnaire
  onMore: () => void;
  // Arrivée depuis un bouton : le focus va au titre du rapport
  focus?: boolean;
};

const POSITION_QUIZ = { pour: "pour", contre: "contre" } as const;

// Ligne d'un candidat : nom, score écrit, jauge au-dessus du seuil
function ScoreRow({
  candidat,
  result,
  rang,
  testId,
}: {
  candidat: Candidat;
  result: Score;
  rang: number | null;
  testId?: string;
}) {
  const text = scoreText(result);
  return (
    <li
      className="rapport-ligne"
      data-testid={testId}
      data-candidat={candidat.id}
      data-insuffisant={result.insuffisant ? "" : undefined}
    >
      <span className="rapport-ligne__rang" aria-hidden>
        {rang ?? "–"}
      </span>
      <span className="rapport-ligne__nom">{candidat.nom_affiche}</span>
      <span className="rapport-ligne__score" data-score>
        {text}
      </span>
      {!result.insuffisant && (
        <Progress
          className="rapport-ligne__jauge"
          value={result.pourcent}
          aria-valuenow={result.pourcent}
          aria-valuetext={text}
          aria-label={`${candidat.nom_affiche} : ${text}`}
        />
      )}
    </li>
  );
}

// Classement : ids triés par score, rangs pour ceux au-dessus du seuil
function ranked(
  ids: readonly string[],
  scores: ReadonlyMap<string, Score>,
  sorted: boolean,
): { id: string; rang: number | null }[] {
  const order = sorted ? sortByProximity(ids, scores) : [...ids];
  let rang = 0;
  return order.map((id) => {
    const result = scores.get(id);
    if (!sorted || !result || result.insuffisant) return { id, rang: null };
    rang += 1;
    return { id, rang };
  });
}

function Synthese({
  quiz,
  candidats,
  save,
  epuise,
}: Pick<Props, "quiz" | "candidats" | "save"> & { epuise: boolean }) {
  const [tire, setTire] = useState(false);
  const drawn = candidats.map((c) => c.id);
  const scores = proximity(
    save.tirage,
    save.reponses,
    quiz.propositions,
    drawn,
  );
  const byId = new Map(candidats.map((c) => [c.id, c]));
  return (
    <Card className="rapport-bloc" data-testid="presidentielle-synthese">
      <CardHeader>
        <CardTitle>
          <h3 className="rapport-titre">
            Les candidats les plus proches de vos réponses
          </h3>
        </CardTitle>
        <CardDescription>
          Sur l'ensemble des thèmes. Ce rapport n'est pas une recommandation de
          vote.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            aria-pressed={tire}
            onClick={() => setTire((value) => !value)}
          >
            <Shuffle aria-hidden />
            Ordre tiré au sort
          </Button>
          <Collapsible className="grid w-full gap-2">
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="w-fit group/calcul">
                <Info aria-hidden />
                Comment la proximité est calculée
                <ChevronDown
                  aria-hidden
                  className="transition-transform group-data-[state=open]/calcul:rotate-180"
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="presidentielle-note grid gap-2">
              <p>
                Pour chaque proposition où le candidat a une position connue,
                l'accord va de 0 (opposés) à 1 (même réponse que sa position) ;
                la proximité est la moyenne de ces accords. « Sans avis » et les
                propositions sans réponse ne comptent pas.
              </p>
              <p>
                Pourcentage affiché à partir de {SEUIL} propositions répondues
                où le candidat a une position ({SEUIL_THEME} par thème) ; en
                dessous, le nombre de ces propositions, et le détail plus bas.
                Ex aequo dans l'ordre tiré au sort.
                {epuise
                  ? ""
                  : ` « ${PLUS} propositions de plus » affine le rapport.`}
              </p>
            </CollapsibleContent>
          </Collapsible>
        </div>
        <ol className="rapport-liste" aria-label="Proximité par candidat">
          {ranked(drawn, scores, !tire).map(({ id, rang }) => {
            const candidat = byId.get(id);
            const result = scores.get(id);
            if (!candidat || !result) return null;
            return (
              <ScoreRow
                key={id}
                candidat={candidat}
                result={result}
                rang={rang}
                testId="presidentielle-proximite"
              />
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}

function PoleBar({ count }: { count: PoleCount }) {
  const text = poleText(count);
  return (
    <div
      className="grid gap-1"
      data-testid="presidentielle-pole"
      data-theme={count.axe.theme}
    >
      <div className="presidentielle-axe">
        <span className="presidentielle-axe__pole">{count.axe.pole_a}</span>
        {count.valeur === null ? (
          <span className="presidentielle-manque text-center">
            aucune réponse placée
          </span>
        ) : (
          <Progress
            className="h-2"
            value={count.valeur}
            aria-valuenow={count.valeur}
            aria-valuetext={text}
            aria-label={`${count.axe.libelle} : ${text}`}
          />
        )}
        <span className="presidentielle-axe__pole">{count.axe.pole_b}</span>
      </div>
      <p className="presidentielle-note" data-decompte>
        {text}
      </p>
    </div>
  );
}

// Nombre de candidats affichés d'emblée dans un bloc de thème
const PREMIERS = 3;

function ThemeBloc({
  axe,
  candidats,
  scores,
  pole,
  comptees,
}: {
  axe: QuizAxe;
  candidats: Candidat[];
  scores: ReadonlyMap<string, Score>;
  pole: PoleCount | null;
  comptees: number;
}) {
  const byId = new Map(candidats.map((c) => [c.id, c]));
  const lignes = ranked(
    candidats.map((c) => c.id),
    scores,
    true,
  ).filter(({ rang }) => rang !== null);
  const premiers = lignes.slice(0, PREMIERS);
  const autres = lignes.slice(PREMIERS);
  const row = ({ id, rang }: { id: string; rang: number | null }) => {
    const candidat = byId.get(id);
    const result = scores.get(id);
    return candidat && result ? (
      <ScoreRow key={id} candidat={candidat} result={result} rang={rang} />
    ) : null;
  };
  return (
    <Card
      size="sm"
      className="rapport-theme"
      data-testid="presidentielle-theme-bloc"
      {...themeAttr(axe.theme)}
    >
      <CardHeader>
        <CardTitle className="flex items-center gap-3">
          <span className="rapport-theme__icone" aria-hidden>
            <ThemeIcon theme={axe.theme} />
          </span>
          <h4>{axe.libelle}</h4>
        </CardTitle>
        <CardDescription>
          {comptees} {comptees > 1 ? "réponses comptées" : "réponse comptée"}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {pole && <PoleBar count={pole} />}
        {premiers.length ? (
          <ol
            className="rapport-liste"
            aria-label={`Classement : ${axe.libelle}`}
          >
            {premiers.map(row)}
          </ol>
        ) : (
          <p className="presidentielle-manque" data-theme-vide>
            Trop peu de positions connues sur ce thème pour classer les
            candidats.
          </p>
        )}
        {autres.length > 0 && (
          <Collapsible className="grid gap-2">
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="w-fit group/suite">
                Voir le classement complet ({lignes.length})
                <ChevronDown
                  aria-hidden
                  className="transition-transform group-data-[state=open]/suite:rotate-180"
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ol
                className="rapport-liste"
                start={PREMIERS + 1}
                aria-label={`Suite du classement : ${axe.libelle}`}
              >
                {autres.map(row)}
              </ol>
            </CollapsibleContent>
          </Collapsible>
        )}
      </CardContent>
    </Card>
  );
}

function ParTheme({
  quiz,
  candidats,
  save,
  themes,
}: Pick<Props, "quiz" | "candidats" | "save"> & { themes: QuizAxe[] }) {
  const ids = candidats.map((c) => c.id);
  const scores = proximityByTheme(
    save.tirage,
    save.reponses,
    quiz.propositions,
    ids,
    themes.map((a) => a.theme),
  );
  const visibles = polesVisible(quiz);
  const poles = new Map(
    poleCounts(themes, quiz.propositions, save.tirage, save.reponses).map(
      (c) => [c.axe.theme, c],
    ),
  );
  const themeOf = new Map(quiz.propositions.map((p) => [p.id, p.theme]));
  const comptees = counted(save.tirage, save.reponses);
  return (
    <section className="grid gap-4" data-testid="presidentielle-themes">
      <div className="grid gap-1">
        <h3 className="rapport-titre">Par thème</h3>
        <p className="presidentielle-note">
          Les candidats les plus proches de vos réponses sur chaque thème.
          {visibles
            ? " La barre place vos réponses entre les deux pôles du thème, définis par écrit dans la banque ; « sans avis » ne compte dans aucun pôle."
            : ""}
        </p>
        {!visibles && (
          <p
            className="presidentielle-manque"
            data-poles="masquees"
            data-testid="presidentielle-poles"
          >
            Barres à deux pôles masquées : les axes de la banque ne sont pas
            encore gelés.
          </p>
        )}
      </div>
      <div className="rapport-themes">
        {themes.map((axe) => (
          <ThemeBloc
            key={axe.theme}
            axe={axe}
            candidats={candidats}
            scores={scores.get(axe.theme) ?? new Map()}
            pole={visibles ? (poles.get(axe.theme) ?? null) : null}
            comptees={
              comptees.filter((id) => themeOf.get(id) === axe.theme).length
            }
          />
        ))}
      </div>
    </section>
  );
}

function CandidatPosition({
  candidat,
  position,
}: {
  candidat: Candidat;
  position: QuizPosition;
}) {
  return (
    <li className="grid gap-1" data-candidat={candidat.id}>
      <span>
        <span className="font-medium">{candidat.nom_affiche}</span>{" "}
        <span className="sr-only">: </span>
        <Badge variant="outline" data-position-candidat>
          {POSITION_QUIZ[position.position]}
        </Badge>
      </span>
      <blockquote className="presidentielle-citation">
        {position.mesure.citation}
      </blockquote>
      <div className="presidentielle-meta">
        <NatureTag nature="candidat" />
        <SourceLink
          source={position.mesure.source}
          page={position.mesure.page}
        />
      </div>
    </li>
  );
}

function PropositionDetail({
  proposition,
  candidats,
  reponse,
}: {
  proposition: QuizProposition;
  candidats: Candidat[];
  reponse: string | undefined;
}) {
  const positionOf = new Map(proposition.positions.map((p) => [p.candidat, p]));
  const groupe = (sens: "pour" | "contre") =>
    candidats.flatMap((c) => {
      const position = positionOf.get(c.id);
      return position?.position === sens ? [{ candidat: c, position }] : [];
    });
  const pour = groupe("pour");
  const contre = groupe("contre");
  const sans = candidats.filter((c) => !positionOf.has(c.id));
  return (
    <AccordionItem value={proposition.id} data-question={proposition.id}>
      <AccordionTrigger className="rapport-question">
        <span className="grid gap-1.5">
          <span className="rapport-question__texte">{proposition.texte}</span>
          <span className="presidentielle-meta">
            <Badge variant="secondary">
              Votre réponse :{" "}
              <strong data-reponse>{libelleReponse(reponse)}</strong>
            </Badge>
            <span className="presidentielle-note">
              {pour.length} pour · {contre.length} contre
            </span>
          </span>
        </span>
      </AccordionTrigger>
      <AccordionContent className="grid h-auto gap-4 pt-2">
        {proposition.explication && (
          <p className="quiz-explication">{proposition.explication}</p>
        )}
        <div className="rapport-camps">
          {(
            [
              ["Pour", pour],
              ["Contre", contre],
            ] as const
          ).map(([titre, liste]) => (
            <div key={titre} className="grid gap-2" data-camp={titre}>
              <p className="rapport-camp__titre">
                {titre} ({liste.length})
              </p>
              {liste.length ? (
                <ul className="grid gap-3">
                  {liste.map(({ candidat, position }) => (
                    <CandidatPosition
                      key={candidat.id}
                      candidat={candidat}
                      position={position}
                    />
                  ))}
                </ul>
              ) : (
                <p className="presidentielle-manque">aucun candidat</p>
              )}
            </div>
          ))}
        </div>
        {sans.length > 0 && (
          <p className="presidentielle-note" data-sans-position>
            {NO_POSITION} : {sans.map((c) => c.nom_affiche).join(", ")}.
          </p>
        )}
      </AccordionContent>
    </AccordionItem>
  );
}

function Detail({
  quiz,
  candidats,
  save,
  themes,
}: Pick<Props, "quiz" | "candidats" | "save"> & { themes: QuizAxe[] }) {
  const propositions = new Map(quiz.propositions.map((p) => [p.id, p]));
  const [themesOuverts, setThemesOuverts] = useState<string[]>([]);
  const [ouvertes, setOuvertes] = useState<string[]>([]);
  const tout = themesOuverts.length === themes.length && themes.length > 0;
  const basculer = () => {
    setThemesOuverts(tout ? [] : themes.map((a) => a.theme));
    setOuvertes(tout ? [] : [...save.tirage]);
  };
  return (
    <section className="grid gap-3" data-testid="presidentielle-detail-quiz">
      <div className="grid gap-1">
        <h3 className="rapport-titre">Détail de vos réponses</h3>
        <p className="presidentielle-note">
          Thème par thème : votre réponse à chaque proposition et la position de
          chaque candidat, avec sa citation et sa source.
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="w-fit"
        aria-expanded={tout}
        onClick={basculer}
        data-tout-deplier
      >
        <ChevronsUpDown aria-hidden />
        {tout ? "Tout replier" : "Tout déplier"}
      </Button>
      <Accordion
        type="multiple"
        className="rapport-detail"
        value={themesOuverts}
        onValueChange={setThemesOuverts}
      >
        {themes.map((axe) => {
          const liste = save.tirage
            .map((id) => propositions.get(id))
            .filter((p): p is QuizProposition => p?.theme === axe.theme);
          return (
            <AccordionItem
              key={axe.theme}
              value={axe.theme}
              className="rapport-detail__theme"
              data-detail-theme={axe.theme}
              {...themeAttr(axe.theme)}
            >
              <AccordionTrigger className="rapport-detail__declencheur">
                <span className="flex items-center gap-3">
                  <span className="rapport-theme__icone" aria-hidden>
                    <ThemeIcon theme={axe.theme} />
                  </span>
                  <span>
                    {axe.libelle}{" "}
                    <span className="presidentielle-note">
                      ({liste.length}{" "}
                      {liste.length > 1 ? "propositions" : "proposition"})
                    </span>
                  </span>
                </span>
              </AccordionTrigger>
              {/* Hauteur libre : l'accordéon imbriqué s'ouvre sans être coupé */}
              <AccordionContent className="h-auto">
                <Accordion
                  type="multiple"
                  value={ouvertes}
                  onValueChange={setOuvertes}
                >
                  {liste.map((proposition) => (
                    <PropositionDetail
                      key={proposition.id}
                      proposition={proposition}
                      candidats={candidats}
                      reponse={save.reponses[proposition.id]}
                    />
                  ))}
                </Accordion>
              </AccordionContent>
            </AccordionItem>
          );
        })}
      </Accordion>
    </section>
  );
}

export function ReportPage({
  quiz,
  candidats,
  save,
  onEdit,
  onResume,
  onClear,
  onRedraw,
  onMore,
  focus = false,
}: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const moreNoteId = useId();
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  const total = save.tirage.length;
  const answered = counted(save.tirage, save.reponses).length;
  const sansReponse = save.tirage.filter(
    (id) => save.reponses[id] === undefined,
  ).length;
  const libelles = new Map(quiz.axes.map((a) => [a.theme, a.libelle]));
  const incomplets = themesIncomplets(quiz).map((t) => libelles.get(t) ?? t);
  const reste = restantes(quiz, save.tirage);
  // Thèmes du tirage, dans l'ordre des axes de la banque
  const tires = new Set(
    quiz.propositions
      .filter((p) => save.tirage.includes(p.id))
      .map((p) => p.theme),
  );
  const themes = quiz.axes.filter((a) => tires.has(a.theme));
  return (
    <div className="rapport" data-testid="presidentielle-rapport">
      <header className="rapport-entete">
        <h2 ref={heading} tabIndex={-1} className="rapport-entete__titre">
          Rapport du quiz
        </h2>
        <dl className="rapport-chiffres">
          <div>
            <dt>Propositions comptées</dt>
            <dd>
              {answered} <span>sur {total}</span>
            </dd>
          </div>
          <div>
            <dt>Thèmes</dt>
            <dd>{themes.length}</dd>
          </div>
          <div>
            <dt>Candidats comparés</dt>
            <dd>{candidats.length}</dd>
          </div>
        </dl>
        <p className="presidentielle-note" data-resume>
          Propositions comptées : {answered} sur {total} (« sans avis » et
          propositions sans réponse écartées).
          {save.termine_le
            ? ` Quiz terminé le ${formatDate(save.termine_le)}.`
            : ""}
        </p>
        {incomplets.length > 0 && (
          <p className="presidentielle-note" data-incomplets>
            Moins de quatre propositions tirables pour : {incomplets.join(", ")}{" "}
            ; le tirage a été complété dans les autres thèmes.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={onMore}
            disabled={reste === 0}
            aria-describedby={reste < PLUS ? moreNoteId : undefined}
            data-plus
          >
            {PLUS} propositions de plus
          </Button>
          {sansReponse > 0 && (
            <Button variant="outline" onClick={onResume} data-reprendre>
              Reprendre les propositions sans réponse ({sansReponse})
            </Button>
          )}
          <Button variant="outline" onClick={onEdit}>
            Modifier mes réponses
          </Button>
          <Button variant="outline" onClick={onRedraw}>
            Nouveau tirage
          </Button>
          <Button variant="outline" onClick={onClear}>
            Effacer
          </Button>
        </div>
        {reste < PLUS && (
          <p
            id={moreNoteId}
            className="presidentielle-note"
            data-plus-note={reste === 0 ? "epuise" : "reste"}
          >
            {reste === 0
              ? "Toutes les propositions utilisables de la banque sont déjà dans votre tirage : aucune autre ne peut être ajoutée."
              : `Il reste ${reste} ${reste > 1 ? "propositions utilisables" : "proposition utilisable"} dans la banque : ${reste > 1 ? "elles seront toutes ajoutées" : "elle sera ajoutée"}.`}
          </p>
        )}
      </header>
      <Synthese
        quiz={quiz}
        candidats={candidats}
        save={save}
        epuise={reste === 0}
      />
      <ParTheme quiz={quiz} candidats={candidats} save={save} themes={themes} />
      <Detail quiz={quiz} candidats={candidats} save={save} themes={themes} />
    </div>
  );
}
