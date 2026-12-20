import { TUCUMAN_CIRCUITS, inferCircuit, profileCircuitIds } from "./circuits.ts";
import type { CircuitId } from "./circuits.ts";
import { designationFacts } from "./designations.ts";
import { normalizeJunta } from "./juntas.ts";
import { officialMetadata } from "./official-publication.ts";
import type { Profile, Publication } from "./types.ts";

export type CircuitSource = "official" | "inferred" | "unknown";
export type CircuitResolution = { ids: CircuitId[]; source: CircuitSource; raw: string };
export type CircuitFilterOutcome = "match" | "unknown" | "no";

const circuitId = (value?: string | null): CircuitId | "" => {
  const normalized = (value || "").trim().toUpperCase();
  return ["I", "II", "III", "IV", "V"].includes(normalized) ? normalized as CircuitId : "";
};

/**
 * Opportunity circuit: the official row value wins. When it is absent, only
 * the establishment locality/department is used as a verifiable fallback.
 * The act place is deliberately not used here.
 */
export function opportunityCircuit(item: Publication): CircuitResolution {
  const official = officialMetadata(item);
  const rowCircuit = circuitId(item.circuit);
  if (rowCircuit) return { ids: [rowCircuit], source: item.circuit_inference_source === "explicit" || !item.circuit_inference_source ? "official" : "inferred", raw: item.source_circuit_raw || item.circuit || "" };

  const scopeCircuit = circuitId(official?.scope.circuit);
  if (scopeCircuit) return { ids: [scopeCircuit], source: "official", raw: official?.scope.circuit || "" };

  const inferred = inferCircuit({
    explicit: item.source_circuit_raw || official?.scope.circuit || "",
    locality: designationFacts(item).locality || item.location || "",
  });
  if (inferred.circuits.length) return { ids: inferred.circuits, source: inferred.circuitInferenceSource === "explicit" ? "official" : "inferred", raw: inferred.sourceCircuitRaw };
  return { ids: [], source: "unknown", raw: "" };
}

/**
 * Act circuit is the establishment circuit, not the place where the act takes
 * place. If the source only informs the act location, the establishment
 * circuit stays unknown instead of being guessed from that location.
 */
export function actEstablishmentCircuit(item: Publication): CircuitResolution {
  const official = officialMetadata(item);
  const rowCircuit = circuitId(item.circuit);
  if (rowCircuit) return { ids: [rowCircuit], source: item.circuit_inference_source === "explicit" || !item.circuit_inference_source ? "official" : "inferred", raw: item.source_circuit_raw || item.circuit || "" };
  const scopeCircuit = circuitId(official?.scope.circuit);
  if (scopeCircuit) return { ids: [scopeCircuit], source: "official", raw: official?.scope.circuit || "" };
  return { ids: [], source: "unknown", raw: "" };
}

export function actPlace(item: Publication): string {
  return officialMetadata(item)?.facts.location?.value || item.location || "";
}

export function matchesCircuitSelection(resolution: CircuitResolution, selected: CircuitId[]): CircuitFilterOutcome {
  if (!selected.length) return "match";
  if (!resolution.ids.length) return "unknown";
  return resolution.ids.some((id) => selected.includes(id)) ? "match" : "no";
}

export function selectedJuntas(profile?: Profile): string[] {
  return [...new Set((profile?.boards || []).map((value) => normalizeJunta(value)).filter((value): value is NonNullable<ReturnType<typeof normalizeJunta>> => Boolean(value)))];
}

export function publicationJuntaId(item: Publication) {
  return normalizeJunta(item.junta) || normalizeJunta(item.level);
}

export function matchesJuntaSelection(item: Publication, selected: string[]): boolean {
  if (!selected.length) return true;
  const resolved = publicationJuntaId(item);
  // Unknown Junta stays visible instead of being hidden by a territorial filter.
  return !resolved || selected.includes(resolved);
}

export function selectedProfileCircuits(profile?: Profile): CircuitId[] {
  return profileCircuitIds(profile?.circuits || []);
}

export function circuitDepartments(id: CircuitId): readonly string[] {
  return TUCUMAN_CIRCUITS.find((circuit) => circuit.id === id)?.departments || [];
}

export function circuitSummary(resolution: CircuitResolution): string {
  if (!resolution.ids.length) return "Circuito no determinado";
  return resolution.ids.map((id) => `Circuito ${id}`).join(" · ");
}
