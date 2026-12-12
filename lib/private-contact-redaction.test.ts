import assert from "node:assert/strict";
import test from "node:test";
import { extractJuntaNotices } from "./junta-notices.ts";
import { prepareJuntaImport } from "./public-source-import.ts";

const root = {
  id: "padrones:com-test", source: "Padrones y Comunicados", externalId: "com-test", kind: "junta" as const,
  category: "Comunicados", junta: "Inicial y Primaria", title: "Comunicados", summary: "", level: "", area: "",
  location: "", shift: "", character: "", startsAt: null, endsAt: null, status: "",
  officialUrl: "https://docs.google.com/document/d/test/edit", metadata: "{}", contentHash: "", sourceUpdatedAt: null,
};

test("prepareJuntaImport redacta contactos privados antes de publicar", async () => {
  const raw = `COMUNICADO\n27/11/2026\nAviso con contacto\nConsultas: persona@example.test\nDNI 12345678\n`;
  const row = extractJuntaNotices(root, raw)[0];
  const prepared = await prepareJuntaImport(row, new Date("2026-11-27T12:00:00Z"));
  assert.ok(!prepared.summary.includes("persona@example.test"));
  assert.ok(prepared.summary.includes("[dato personal redactado]"));
  assert.ok(!prepared.metadata.includes("persona@example.test"));
  assert.ok(!prepared.metadata.includes("12345678"));
});
