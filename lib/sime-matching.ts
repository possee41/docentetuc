import { isEligibleMatchResult, profileMatch, type MatchProfile, type MatchPublication, type MatchResult } from "./matching.ts";
import { officialMetadata } from "./official-publication.ts";
import type { Publication } from "./types.ts";

export function simeMatchResults(item: Publication, publication: MatchPublication, profile: MatchProfile) {
  const positions = officialMetadata(item)?.positions?.length ? officialMetadata(item)!.positions! : [null];
  return positions.map(position => profileMatch(position ? {
    ...publication,
    role: position.role || publication.role,
    area: position.subject || position.role || publication.area,
    shift: position.shift || publication.shift,
  } : publication, profile));
}

export function bestSimeMatch(item: Publication, publication: MatchPublication, profile: MatchProfile): MatchResult {
  return simeMatchResults(item, publication, profile).sort((a, b) =>
    Number(isEligibleMatchResult(b, profile.personalMatchThreshold)) - Number(isEligibleMatchResult(a, profile.personalMatchThreshold))
    || b.matched - a.matched || b.score - a.score)[0];
}

export function isEligibleSimeMatch(item: Publication, publication: MatchPublication, profile: MatchProfile) {
  return simeMatchResults(item, publication, profile).some(result => {
    if (isEligibleMatchResult(result, profile.personalMatchThreshold)) return true;
    // Missing official fields stay UNKNOWN. Allow a cautious recommendation only
    // with two positive profile facts, a subject/role match, and no known conflict.
    return result.outcome === "UNKNOWN"
      && result.score >= Math.min(100, Math.max(0, profile.personalMatchThreshold ?? 85))
      && result.criteria.filter(criterion => criterion.outcome === "MATCH").length >= 2
      && result.criteria.some(criterion => ["area", "role"].includes(criterion.key) && criterion.outcome === "MATCH")
      && result.criteria.every(criterion => criterion.outcome !== "NO_MATCH");
  });
}
