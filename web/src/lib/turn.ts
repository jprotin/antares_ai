// Dernier tour préparé par le routeur : agent, projets du RAG, code dicté, recherche web
import type { Turn } from "@/types/api";

// `since` : époque en ms ; un tour plus ancien appartient à une réponse précédente
export async function lastTurn(since: number): Promise<Turn | null> {
  const response = await fetch("api/turn/last", { cache: "no-store" });
  const turn = (await response.json()) as Turn;
  return turn.at * 1000 < since ? null : turn;
}

// Lettres et chiffres seulement : le moteur vocal retire le Markdown, les symboles et
// les retours à la ligne de la transcription
function letters(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

// Réponse dite en entier : sa transcription couvre presque tout le texte écrit par le
// modèle. Coupée par l'utilisateur, elle est plus courte : on garde alors la transcription
// pour ne pas afficher ce qui n'a pas été dit.
export const SAID_IN_FULL = 0.85;

export function saidInFull(transcript: string, written: string): boolean {
  const full = letters(written).length;
  return full > 0 && letters(transcript).length / full >= SAID_IN_FULL;
}

export function fencedCode(blocks: NonNullable<Turn["code"]>): string {
  const code = blocks.filter((block) => block.lang !== "tags");
  const tags = blocks.filter((block) => block.lang === "tags");
  return [...code, ...tags]
    .map((block) => `\`\`\`${block.lang}\n${block.code}\n\`\`\``)
    .join("\n\n");
}
