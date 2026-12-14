// Teinte des thèmes du quiz : attribut data-quiz-theme, teintes dans presidentielle.css.
// Une couleur désigne un thème, jamais un candidat ni un parti ; l'icône (ThemeIcon) et le
// libellé accompagnent toujours la couleur.

const CONNUS = new Set([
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
]);

// Attribut de teinte : seulement pour un thème connu, sinon la teinte neutre
export function themeAttr(theme: string): { "data-quiz-theme": string } {
  return { "data-quiz-theme": CONNUS.has(theme) ? theme : "autre" };
}
