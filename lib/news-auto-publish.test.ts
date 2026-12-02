import test from "node:test";
import assert from "node:assert/strict";
import { attributionSummary, cleanAutoSummary, newsAutoPublishDecision } from "./news-auto-publish.ts";

const now = new Date("2026-11-30T12:00:00.000Z");
const official = {
  title: "Escuelas tucumanas cuentan con nuevos materiales de Educación Física",
  url: "https://www.comunicaciontucuman.gob.ar/noticia/educacion/244473/escuelas-tucumanas",
  summary: "El Ministerio distribuyó materiales para las clases de Educación Física en las escuelas de la provincia.",
  publishedAt: "2026-11-25T12:00:00.000Z", updatedAt: "2026-11-25T12:00:00.000Z",
  sourceName: "Comunicación Tucumán", sourceKey: "comtucuman", sourceType: "official" as const,
  host: "www.comunicaciontucuman.gob.ar", pathPrefix: "/noticia/educacion/",
};

test("publica automáticamente una fuente oficial completa y conserva el extracto", () => {
  const decision = newsAutoPublishDecision(official, now);
  assert.equal(decision.publish, true);
  assert.equal(decision.reason, "ELIGIBLE");
  assert.equal(decision.summary, official.summary);
});

test("mantiene como candidata una nota sin extracto suficiente", () => {
  const decision = newsAutoPublishDecision({ ...official, summary: "" }, now);
  assert.equal(decision.publish, false);
  assert.equal(decision.reason, "SUMMARY_UNAVAILABLE");
  assert.equal(decision.summary, attributionSummary(official.sourceName));
  assert.ok(decision.summary.length >= 40);
});

test("una fuente gremial requiere pertinencia educativa explícita", () => {
  const union = { ...official, sourceName: "CTERA", sourceType: "union" as const, host: "ctera.org.ar",
    url: "https://ctera.org.ar/seminario-docente/", pathPrefix: undefined, sourceKey: "ctera",
    title: "CTERA presente en el Seminario Internacional de Formación Docente" };
  assert.equal(newsAutoPublishDecision(union, now).publish, true);
  const unrelated = { ...union, title: "CTERA destaca la condena por el lesbicidio de Barracas", summary: "" };
  assert.equal(newsAutoPublishDecision(unrelated, now).publish, false);
  assert.equal(newsAutoPublishDecision(unrelated, now).reason, "NOT_EDUCATIONAL");
});

test("rechaza fechas vencidas, futuras, títulos ficticios y URL de otro host", () => {
  assert.equal(newsAutoPublishDecision({ ...official, publishedAt: "2026-01-01T00:00:00.000Z" }, now).reason, "DATE_STALE");
  assert.equal(newsAutoPublishDecision({ ...official, publishedAt: "2026-12-05T00:00:00.000Z" }, now).reason, "DATE_FUTURE");
  assert.equal(newsAutoPublishDecision({ ...official, title: "PRUEBA — contenido ficticio — no publicar" }, now).reason, "TITLE_PLACEHOLDER");
  assert.equal(newsAutoPublishDecision({ ...official, url: "https://evil.example/noticia" }, now).reason, "URL_INVALID");
  assert.equal(newsAutoPublishDecision({ ...official, url: "http://www.comunicaciontucuman.gob.ar/noticia/educacion/1/x" }, now).reason, "URL_INVALID");
  assert.equal(newsAutoPublishDecision({ ...official, publishedAt: "no-date" }, now).reason, "DATE_INVALID");
});

test("limpia HTML y controles del extracto y descarta textos cortos", () => {
  assert.equal(cleanAutoSummary("<p>Texto <strong>válido</strong> y suficientemente largo para publicar.</p>"),
    "Texto válido y suficientemente largo para publicar.");
  assert.equal(cleanAutoSummary("corto"), "");
  assert.equal(cleanAutoSummary(null), "");
});
