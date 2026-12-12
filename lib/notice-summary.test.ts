import assert from "node:assert/strict";
import test from "node:test";
import { abbreviateNoticeSummary, NOTICE_SUMMARY_ABBREVIATED_NOTE, NOTICE_SUMMARY_FIELD_LIMIT } from "./notice-summary.ts";
import { prepareJuntaImport } from "./public-source-import.ts";
import { extractJuntaNotices } from "./junta-notices.ts";
import { officialMetadata, type CollectedPublication } from "./official-publication.ts";

const root = { id: "padrones:com-primaria", source: "Padrones y Comunicados", externalId: "com-primaria",
  junta: "Inicial y Primaria", officialUrl: "https://docs.google.com/document/d/official/edit",
  kind: "junta", category: "Comunicados" } as CollectedPublication;
const note = NOTICE_SUMMARY_ABBREVIATED_NOTE;
const marker = (length: number) => {
  const prefix = "INICIO DEL AVISO. ", suffix = " FINAL DEL AVISO: inscripción 30/11/2026.";
  return `${prefix}${"x".repeat(Math.max(0, length - prefix.length - suffix.length))}${suffix}`;
};

test("respeta los límites 7.999, 8.000 y 8.001", () => {
  for (const length of [7999, 8000]) {
    const original = marker(length);
    assert.equal(original.length, length);
    const result = abbreviateNoticeSummary(original);
    assert.equal(result, original);
    assert.ok(!result.includes(note));
  }
  const original = marker(8001);
  const result = abbreviateNoticeSummary(original);
  assert.equal(original.length, 8001);
  assert.ok(result.length <= NOTICE_SUMMARY_FIELD_LIMIT);
  assert.ok(result.length <= 7900);
  assert.ok(result.includes(note));
  assert.ok(result.includes("FINAL DEL AVISO: inscripción 30/11/2026."), "conserva datos relevantes del final");
});

test("normaliza resúmenes extremos de forma determinista", () => {
  const original = marker(250_000);
  const first = abbreviateNoticeSummary(original);
  const second = abbreviateNoticeSummary(original);
  assert.equal(first, second);
  assert.ok(first.length <= 7900);
  assert.equal(first.split(note).length, 2, "la indicación aparece una sola vez");
  assert.ok(first.startsWith("INICIO DEL AVISO."));
  assert.ok(first.endsWith("FINAL DEL AVISO: inscripción 30/11/2026."));
});

test("no rompe emojis ni caracteres Unicode al abreviar", () => {
  const original = `INICIO 😀 ${"😀".repeat(5000)} FINAL ✅`;
  const result = abbreviateNoticeSummary(original);
  assert.ok(result.length <= 7900);
  assert.ok(result.includes("INICIO"));
  assert.ok(result.includes("FINAL"));
  assert.ok(result.includes("✅"));
  assert.doesNotMatch(result, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  assert.doesNotMatch(result, /(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  assert.equal(Array.from(result).length, [...result].length);
});

test("conserva párrafos y el contenido relevante del final", () => {
  const paragraphs = Array.from({ length: 300 }, (_, index) => `Párrafo ${index}: requisito de inscripción y documentación.`);
  const original = `${paragraphs.join("\n\n")}\n\nFECHA DE DESIGNACIÓN: 30/11/2026\nLUGAR: Escuela Central\nENLACE: https://example.test/convocatoria`;
  const result = abbreviateNoticeSummary(original);
  assert.ok(result.length <= 7900);
  assert.ok(result.includes("FECHA DE DESIGNACIÓN: 30/11/2026"));
  assert.ok(result.includes("LUGAR: Escuela Central"));
  assert.ok(result.includes("https://example.test/convocatoria"));
  assert.ok(result.includes(note));
  assert.ok(result.startsWith("Párrafo 0"));
});

test("prepareJuntaImport conserva campos y calcula hash sobre el contenido original", async () => {
  const longText = `COMUNICADO\n27/11/2026\nAviso extenso de prueba\n${"Texto de inscripción. ".repeat(900)}\nFECHA LÍMITE: 30/11/2026\nLUGAR: Escuela Central`;
  const row = extractJuntaNotices(root, longText)[0];
  const meta = officialMetadata(row)!;
  assert.ok(row.summary.length > 8000);
  const first = await prepareJuntaImport(row, new Date("2026-11-27T12:00:00Z"));
  const second = await prepareJuntaImport(row, new Date("2026-11-27T12:00:00Z"));
  assert.equal(first.summary, second.summary);
  assert.ok(first.summary.length <= 8000);
  assert.ok(first.summary.includes(note));
  assert.equal(first.id, row.id);
  assert.equal(first.title, row.title);
  assert.equal(first.junta, "Inicial y Primaria");
  assert.equal(first.category, "Comunicados");
  assert.equal(first.sourcePublishedAt, "2026-11-27");
  assert.equal(first.officialUrl, root.officialUrl);
  assert.equal(first.contentHash, second.contentHash);
  const preparedMeta = officialMetadata({ metadata: first.metadata })!;
  assert.equal(preparedMeta.noticeKey, meta.noticeKey);
  assert.equal(preparedMeta.textFingerprint, meta.textFingerprint);
  assert.ok(first.summary.includes("FECHA LÍMITE: 30/11/2026"));
  assert.ok(first.summary.includes("LUGAR: Escuela Central"));
  const changed = await prepareJuntaImport({ ...row, summary: `${row.summary}\nCambio real en la fuente.` }, new Date("2026-11-27T12:00:00Z"));
  assert.notEqual(changed.contentHash, first.contentHash);
});

test("prepareJuntaImport redacta contactos privados antes de publicar", async () => {
  const raw = `COMUNICADO\n27/11/2026\nAviso con contacto\nConsultas: persona@example.test\nDNI 12345678\n`;
  const row = extractJuntaNotices(root, raw)[0];
  const prepared = await prepareJuntaImport(row, new Date("2026-11-27T12:00:00Z"));
  assert.ok(!prepared.summary.includes("persona@example.test"));
  assert.ok(prepared.summary.includes("[dato personal redactado]"));
  assert.ok(!prepared.metadata.includes("persona@example.test"));
  assert.ok(!prepared.metadata.includes("12345678"));
});

test("la reextracción conserva IDs aunque el resumen previo esté abreviado", async () => {
  const raw = `COMUNICADO\n27/11/2026\nAviso idempotente extenso\n${"Contenido ".repeat(1500)}`;
  const first = extractJuntaNotices(root, raw)[0];
  const prepared = await prepareJuntaImport(first, new Date("2026-11-27T12:00:00Z"));
  const prior = { ...first, summary: prepared.summary, sourcePublishedAt: first.sourcePublishedAt };
  const second = extractJuntaNotices(root, raw, [prior])[0];
  assert.equal(second.id, first.id);
  assert.equal(officialMetadata(second)?.textFingerprint, officialMetadata(first)?.textFingerprint);
});
