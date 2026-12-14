// Sous-page Méthode : règles de neutralité, niveaux de source, quiz (banque de
// propositions, tirage, règles anti-détection, calcul et exemples chiffrés), thèmes des
// fiches (dont ceux hors quiz), axes des thèmes, journal des modifications (du plus
// récent au plus ancien), évolution des fiches et des programmes, version de la base.
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { formatDate, NIVEAU_LABEL, NO_BANQUE, PAGE_TITLE } from "./labels";
import { LoadState } from "./LoadState";
import { BaseVersion, Notices } from "./Notices";
import { Section } from "./Section";
import { usePresidentielle } from "./usePresidentielle";
import type { BasePubliee, EntreeJournal } from "./types";
import "./presidentielle.css";

const RULES = [
  "Trois niveaux de source, affichés sur chaque citation : « officiel État », « document du candidat », « vote réel ». Sondages, projections et presse sont exclus.",
  "Les jeux de données associatifs servent seulement à repérer des documents ; chaque élément est revérifié sur la source primaire, jamais cité.",
  "Deux natures de texte, signalées : « du candidat » (citations exactes) et « de la rédaction » (description, résumés, propositions du quiz).",
  "Même gabarit pour tous : mêmes thèmes, cinq lignes phares au plus, tirées des priorités annoncées par le candidat ; les manques sont affichés. L'ordre des candidats est tiré au sort à chaque visite.",
  "« Pas de position connue » n'est pas « contre » : un silence ne compte jamais.",
  "Méthode publique : la règle de calcul est affichée ici, avec des exemples chiffrés.",
  "Aucune recommandation de vote, ni dans les écrans ni dans les réponses.",
  "Entre les deux tours, seuls les deux candidats qualifiés sont présentés ; une proposition du quiz n'est tirée que si les deux y ont une position et qu'elles s'opposent. Après le second tour, la base est figée : plus rien n'est publié, sauf une correction inscrite au journal.",
];

const LEVELS = [
  {
    niveau: NIVEAU_LABEL.officiel_etat,
    sources:
      "Liste officielle et parrainages du Conseil constitutionnel, professions de foi du ministère de l'Intérieur, résultats officiels de 2022 (contexte seulement).",
  },
  {
    niveau: NIVEAU_LABEL.candidat,
    sources: "Programme et site officiel du candidat.",
  },
  {
    niveau: NIVEAU_LABEL.vote_reel,
    sources:
      "Données ouvertes de l'Assemblée nationale, du Sénat et du Parlement européen ; hors du calcul du quiz.",
  },
];

const BANK = [
  "Le quiz n'est pas un questionnaire fixe : c'est une banque de propositions générales, une phrase chacune, rangées dans les 10 thèmes du quiz. Vous dites si vous êtes d'accord ou non avec chacune.",
  "Chaque candidat qui participe est « pour » ou « contre » une proposition, par une mesure citée de sa fiche ; sinon sa position est inconnue, et la proposition ne compte pas pour lui. La mesure peut venir d'un autre thème, si sa citation parle explicitement du sujet de la proposition : par exemple, défendre la « zéro artificialisation nette » (classée en écologie) vaut « contre » sur une proposition qui assouplit les règles de construction. « Contre » seulement quand la mesure dit explicitement l'inverse ; dans le doute, aucune position.",
  "Tirage : à chaque nouveau tirage, votre navigateur choisit au hasard 40 propositions, 4 par thème, présentées thème par thème : l'ordre des thèmes et celui des propositions d'un thème sont tirés au sort. Si un thème en a moins de 4 utilisables, le tirage prend ce qui existe et complète dans les autres thèmes ; le rapport l'indique. Le tirage et vos réponses restent dans ce navigateur ; « Nouveau tirage » en propose d'autres.",
  "Sous chaque proposition, une courte explication et deux exemples concrets, toujours en paire : un effet attendu par ceux qui la soutiennent, une objection de ceux qui s'y opposent. Mêmes règles que les propositions : aucun nom, aucun chiffre, relecture « devinette ».",
  "« 10 propositions de plus », dans le rapport, ajoute à votre tirage 10 propositions utilisables pas encore tirées, 1 par thème si possible (complété dans les autres thèmes sinon), dans un ordre aléatoire ; vos réponses sont gardées, le questionnaire reprend sur les nouvelles et le rapport est recalculé sur l'ensemble. Le bouton est désactivé quand toutes les propositions utilisables ont été tirées.",
];

const ANTI_DETECTION = [
  "Une proposition n'est tirée que si au moins 2 candidats en lice sont « pour » et au moins 1 est « contre », positions citées à l'appui. Sinon elle reste dans la banque, mais n'est jamais tirée ni montrée dans le rapport. Entre les deux tours, les deux qualifiés doivent y avoir une position, et des positions opposées.",
  "Formulation générale : aucun nom de candidat, de parti ou de mouvement ni aucun chiffre (contrôlés à chaque vérification) ; slogans et dispositifs propres à un programme sont écartés à la relecture.",
  "Relecture « devinette » : chaque proposition est relue par le modèle local, à la place d'un électeur de gauche puis de droite ; s'il devine à coup sûr le candidat derrière elle, elle est réécrite ou retirée.",
];

const CALCULATION = [
  "Échelle d'accord : d'accord (+2), plutôt d'accord (+1), plutôt pas d'accord (−1), pas d'accord (−2). « Sans avis » est exclu du calcul pour tous les candidats.",
  "Position d'un candidat : +2 s'il est « pour », −2 s'il est « contre ». Accord sur une proposition = 1 − |votre réponse − sa position| ÷ 4, de 0 (opposés) à 1 (identiques).",
  "Proximité d'un candidat = moyenne de ces accords sur les propositions tirées que vous avez répondues et où il a une position, en pourcentage arrondi.",
  "Seuil : un pourcentage n'est affiché que s'il repose sur au moins 5 propositions répondues (hors « sans avis ») où le candidat a une position, et toujours avec leur nombre : « sur n propositions ». En dessous : « position connue sur n propositions », et le détail par proposition reste consultable.",
  "Poids : 4 propositions par thème, puis 1 de plus par thème à chaque « 10 propositions de plus », donc tous les thèmes pèsent autant. Exception : quand un thème n'a plus de proposition utilisable, sa place va à une proposition tirée au hasard parmi celles qui restent dans les autres thèmes.",
  "Classement : le rapport range les candidats par proximité décroissante, sur l'ensemble des thèmes puis thème par thème ; les ex aequo restent dans l'ordre tiré au sort, et « Ordre tiré au sort » rétablit cet ordre. Par thème, un pourcentage n'est affiché qu'à partir de 2 propositions répondues où le candidat a une position.",
  "Les votes réels n'entrent pas dans le calcul, sinon les candidats sans mandat seraient désavantagés.",
  "Barres à deux pôles, par thème : chaque proposition penche vers un pôle de l'axe. Être d'accord penche vers son pôle, ne pas l'être vers l'autre ; la partie colorée de la barre est la part de vos réponses vers le premier pôle de l'axe (affiché à gauche). « Sans avis » ne compte dans aucun pôle. Les barres n'entrent pas dans le calcul de la proximité et restent masquées tant que les axes ne sont pas gelés.",
];

const EXAMPLES = [
  {
    situation: "« D'accord » (+2) ; le candidat est « pour » (+2)",
    resultat: "Accord 1 − 0 ÷ 4 = 1",
  },
  {
    situation: "« Plutôt d'accord » (+1) ; le candidat est « pour » (+2)",
    resultat: "Accord 1 − 1 ÷ 4 = 0,75",
  },
  {
    situation: "« Plutôt pas d'accord » (−1) ; le candidat est « pour » (+2)",
    resultat: "Accord 1 − 3 ÷ 4 = 0,25",
  },
  {
    situation: "« Pas d'accord » (−2) ; le candidat est « pour » (+2)",
    resultat: "Accord 0",
  },
  {
    situation:
      "A a une position sur 12 propositions répondues ; somme des accords 9",
    resultat: "A : 75 %, « sur 12 propositions »",
  },
  {
    situation:
      "B a une position sur 4 propositions répondues, toutes en accord",
    resultat: "B : « position connue sur 4 propositions », pas 100 %",
  },
  {
    situation: "« Sans avis » sur une proposition",
    resultat: "Proposition retirée du calcul de tous les candidats",
  },
];

const EVOLUTION = [
  "Chaque version publiée d'une fiche est gardée telle quelle. L'onglet « Évolution » de chaque fiche liste les versions, de la plus récente à la plus ancienne : date, motif inscrit au journal, mesures ajoutées, retirées ou reformulées (avec leur citation et leur source), nouvelles sources et changement de statut.",
  "Quand un candidat publie une nouvelle version de son programme, elle est inscrite comme remplaçant la précédente. Chaque version garde sa date de publication, sa date de consultation et son empreinte.",
  "Deux versions d'un même programme se comparent mot pour mot, paragraphe par paragraphe (ajouté, retiré, modifié), avec la page de chaque côté. Pour chaque citation de la fiche sont indiquées la première version qui la contient et, s'il y a lieu, la première qui ne la contient plus (recherche mot pour mot, apostrophes, guillemets et espaces unifiés).",
  "Seul le texte des fiches et des documents est affiché : ni résumé, ni appréciation du changement.",
  "Une mesure retirée parce qu'elle avait été saisie par erreur (citation inexacte, attribuée à tort ou sortie de son contexte) n'est plus montrée dans aucune version : seule la date du retrait est indiquée, sans citation ni source.",
  "Limite : les versions publiées avant la première copie conservée ne sont pas récupérables.",
];

const OBJET_LABEL: Record<string, string> = {
  fiche: "Fiche",
  position: "Position du quiz",
  gel_banque: "Gel de la banque du quiz",
  correction_banque: "Correction de la banque du quiz",
  // Lignes de l'ancien quiz à grille fixe, gardées dans le journal
  rattachement: "Rattachements du quiz (ancien format)",
  gel_grille: "Gel de la grille (ancien format)",
  correction_grille: "Correction de la grille (ancien format)",
  base: "Base",
};

const THEMES_NOTE =
  "Les mesures de chaque fiche sont classées par thème, dans le même ordre pour tous. Les thèmes du quiz ont chacun un axe et leurs propositions dans la banque. Les thèmes marqués « hors quiz » ci-dessous figurent sur les fiches, dans l'assistant et dans l'évolution, mais pas dans le quiz : aucune proposition, aucun axe, aucune place dans le rapport, pour que les dix thèmes du quiz gardent le même poids.";

function Themes({ base }: { base: BasePubliee }) {
  return (
    <Section data-methode="themes" title="Thèmes des fiches">
      <p className="presidentielle-note">{THEMES_NOTE}</p>
      {base.themes.length > 0 && (
        <ul className="presidentielle-liste list-disc">
          {base.themes.map((theme) => (
            <li
              key={theme.id}
              data-theme-methode={theme.id}
              data-hors-quiz={theme.hors_quiz ? "" : undefined}
            >
              {theme.libelle}
              {theme.hors_quiz && (
                <>
                  {" "}
                  <Badge variant="outline">hors quiz</Badge>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Axes({ base }: { base: BasePubliee }) {
  const frozen = base.axes_statut === "gelee";
  // Thèmes déduits des mesures (banque absente) et thèmes hors quiz : sans axe, non
  // listés ici
  const axes = base.themes.flatMap((theme) =>
    theme.axe ? [{ theme, axe: theme.axe }] : [],
  );
  return (
    <Section data-methode="axes" title="Axes des thèmes">
      <p className="presidentielle-note">
        {frozen ? (
          "Axes validés et gelés avec la banque : un axe par thème, avec ses deux pôles définis par écrit."
        ) : (
          <>
            <Badge variant="outline">en préparation</Badge> Les axes ne sont pas
            encore gelés ; les barres du quiz restent masquées jusque-là.
          </>
        )}
      </p>
      {axes.length ? (
        <ul className="grid gap-2">
          {axes.map(({ theme, axe }) => (
            <li key={theme.id} data-axe={theme.id}>
              <strong>{theme.libelle}</strong> : {axe.pole_a} / {axe.pole_b}
            </li>
          ))}
        </ul>
      ) : (
        <p
          className="presidentielle-manque"
          data-testid="presidentielle-sans-axes"
        >
          {NO_BANQUE}
        </p>
      )}
    </Section>
  );
}

function Journal({ base }: { base: BasePubliee }) {
  const names = new Map(base.candidats.map((c) => [c.id, c.nom_affiche]));
  // Du plus récent au plus ancien (tri stable : l'ordre du routeur départage)
  const entries: EntreeJournal[] = [...base.journal].sort((a, b) =>
    b.date.localeCompare(a.date),
  );
  return (
    <Section data-methode="journal" title="Journal des modifications">
      {entries.length ? (
        <ol className="grid gap-2" data-testid="presidentielle-journal">
          {entries.map((entry, index) => (
            <li key={index} data-date={entry.date}>
              <span className="text-muted-foreground">
                {formatDate(entry.date)}
              </span>{" "}
              — {OBJET_LABEL[entry.objet] ?? entry.objet}
              {entry.cible ? ` : ${names.get(entry.cible) ?? entry.cible}` : ""}
              {entry.version ? ` (version ${entry.version})` : ""}.{" "}
              {entry.motif}
            </li>
          ))}
        </ol>
      ) : (
        <p className="presidentielle-manque">Aucune modification enregistrée</p>
      )}
    </Section>
  );
}

export function MethodPage() {
  const { status, error, base, meta } = usePresidentielle();
  return (
    <section aria-label="Méthode" className="presidentielle">
      <Notices base={base} meta={meta} />
      <LoadState status={status} error={error} loaded={base !== null} />
      <article className="grid gap-4" data-testid="presidentielle-methode">
        <h2 className="text-xl font-semibold">Méthode de {PAGE_TITLE}</h2>
        <Section data-methode="regles" title="Règles de neutralité">
          <ol className="presidentielle-liste list-decimal">
            {RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ol>
        </Section>
        <Section data-methode="niveaux" title="Niveaux de source">
          <ul className="presidentielle-liste list-disc">
            {LEVELS.map(({ niveau, sources }) => (
              <li key={niveau}>
                <strong>{niveau}</strong> : {sources}
              </li>
            ))}
            <li>
              <strong>Exclus</strong> : sondages, projections et presse.
            </li>
          </ul>
        </Section>
        <Section data-methode="banque" title="Banque et tirage du quiz">
          <ul className="presidentielle-liste list-disc">
            {BANK.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Section>
        <Section
          data-methode="anti-detection"
          title="Règles contre la détection du candidat"
        >
          <ul className="presidentielle-liste list-disc">
            {ANTI_DETECTION.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Section>
        <Section data-methode="calcul" title="Règle de calcul du quiz">
          <ul className="presidentielle-liste list-disc">
            {CALCULATION.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <Table data-testid="presidentielle-exemples">
            <TableCaption>Exemples chiffrés</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Exemple</TableHead>
                <TableHead scope="col">Situation</TableHead>
                <TableHead scope="col">Résultat attendu</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {EXAMPLES.map((example, index) => (
                <TableRow key={index} data-exemple={index + 1}>
                  <TableCell>{index + 1}</TableCell>
                  <TableCell className="whitespace-normal">
                    {example.situation}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {example.resultat}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
        <Section
          data-methode="evolution"
          title="Évolution des fiches et des programmes"
        >
          <ul className="presidentielle-liste list-disc">
            {EVOLUTION.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Section>
        {base && <Themes base={base} />}
        {base && <Axes base={base} />}
        {base && <Journal base={base} />}
        {base && <BaseVersion version={base.version} />}
      </article>
    </section>
  );
}
