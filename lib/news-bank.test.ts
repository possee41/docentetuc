import assert from "node:assert/strict";
import test from "node:test";
import { bankCategoryFor, bankImageFor, isBankImageUrl, NEWS_BANK_OPTIONS } from "./news-bank.ts";
import { normalizeNewsImage } from "./news-editorial.ts";
import { publicNewsImage } from "./news-image.ts";

test("el banco tiene 60 ilustraciones WebP y todas son internas", () => {
  assert.equal(NEWS_BANK_OPTIONS.length, 60);
  assert.ok(NEWS_BANK_OPTIONS.every((entry) => entry.url.startsWith("/assets/news-bank/imagenes/") && entry.url.endsWith(".webp")));
  assert.ok(NEWS_BANK_OPTIONS.every((entry) => entry.label === "Imagen ilustrativa generada con IA"));
  assert.ok(NEWS_BANK_OPTIONS.every((entry) => entry.credit.includes("generada con IA")));
});

test("la categoría sigue la temática real y no usa aulas para salarios", () => {
  assert.equal(bankCategoryFor("Docentes se capacitaron en inteligencia artificial", "official"), "tecnologia-ia-educativa");
  assert.equal(bankCategoryFor("Educación habilitó las inscripciones", "official"), "designaciones-inscripciones");
  assert.equal(bankCategoryFor("Paritaria docente: aumento salarial", "union"), "salarios-paritarias");
  assert.equal(bankCategoryFor("CTERA realizó un seminario sobre niñez", "union"), "docentes-aulas");
  assert.equal(bankCategoryFor("El jardín se convertirá en centro comunitario", "official"), "infraestructura-escolar");
});

test("la asignación es estable y evita la imagen anterior", () => {
  const first = bankImageFor({ id: "news-1", title: "Escuela primaria", topic: "Educación" });
  const same = bankImageFor({ id: "news-1", title: "Escuela primaria", topic: "Educación" });
  assert.equal(first.url, same.url);
  const next = bankImageFor({ id: "news-2", title: "Escuela primaria", topic: "Educación", avoidUrls: [first.url] });
  assert.notEqual(next.url, first.url);
  assert.ok(isBankImageUrl(next.url));
});

test("normalizeNewsImage acepta rutas del banco y rechaza traversal", () => {
  const bank = NEWS_BANK_OPTIONS[0];
  const image = normalizeNewsImage({ imageUrl: bank.url, imageAlt: bank.alt, imageCredit: bank.credit,
    imageSourceUrl: bank.sourceUrl, imageRightsNote: bank.rightsNote, imageRightsUrl: bank.rightsUrl });
  assert.equal(image?.url, bank.url);
  assert.equal(normalizeNewsImage({ imageUrl: "/assets/news-bank/imagenes/../secreto.webp", imageAlt: "x", imageCredit: "x",
    imageSourceUrl: bank.sourceUrl, imageRightsNote: "x", imageRightsUrl: bank.rightsUrl }), undefined);
});

test("la API pública marca la ilustración como generada con IA", () => {
  const image = publicNewsImage(null, "Educación", "official", { id: "news-1", title: "Escuela primaria" });
  assert.equal(image.kind, "illustration");
  assert.equal(image.label, "Imagen ilustrativa generada con IA");
  assert.ok(image.url.startsWith("/assets/news-bank/"));
});
