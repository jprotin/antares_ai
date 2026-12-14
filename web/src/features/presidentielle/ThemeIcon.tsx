// Icône de chaque thème du quiz (décorative, toujours avec le libellé) ; la teinte est
// donnée par themeAttr (themes.ts).
import {
  BriefcaseBusiness,
  Coins,
  Euro,
  Globe,
  GraduationCap,
  HeartPulse,
  House,
  Landmark,
  Leaf,
  ShieldCheck,
  Tag,
} from "lucide-react";
import type { ReactElement } from "react";

// Éléments créés une fois (pas de composant choisi pendant le rendu)
const ICONES: Record<string, ReactElement> = {
  economie: <Coins />,
  travail: <BriefcaseBusiness />,
  sante: <HeartPulse />,
  education: <GraduationCap />,
  ecologie: <Leaf />,
  immigration: <Globe />,
  securite: <ShieldCheck />,
  logement: <House />,
  institutions: <Landmark />,
  europe: <Euro />,
};

const AUTRE = <Tag />;

// Icône du thème (décorative) ; thème inconnu (banque future) : icône générique
export function ThemeIcon({ theme }: { theme: string }) {
  return ICONES[theme] ?? AUTRE;
}
