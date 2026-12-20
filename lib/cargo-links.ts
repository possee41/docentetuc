import { officialMetadata } from "./official-publication.ts";
import type { Publication } from "./types.ts";

type Linkable = Pick<Publication, "id" | "metadata">;

/**
 * Only an official identifier can join an opportunity with an act.
 * Similar titles, dates or juntas are never enough: inventing a link would
 * tell a teacher to attend an act that may belong to another vacancy.
 */
export function linkedActFor<T extends Linkable>(opportunity: T, acts: T[]): T | null {
  const facts = officialMetadata(opportunity);
  const ids = new Set([opportunity.id, ...(facts?.relatedIds || [])]);
  const codes = new Set(facts?.codes || []);
  return acts.find((act) => {
    if (act.id === `acto:${opportunity.id}`) return true;
    const actFacts = officialMetadata(act);
    return Boolean(actFacts && (actFacts.relatedIds.some(id => ids.has(id)) || actFacts.codes.some(code => codes.has(code))));
  }) || null;
}
