import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { getPublicApp, getPublicAppTrainings, PUBLIC_APP_TRANSPORT_QUERY, publicAppApi } from "./public-app.ts";

const columns = [
  "id", "source", "external_id", "kind", "category", "title", "summary", "level", "area", "junta",
  "location", "shift", "character", "starts_at", "ends_at", "status", "official_url", "content_hash",
  "source_updated_at", "first_seen_at", "updated_at", "metadata", "circuit", "source_circuit_raw",
  "circuit_inference_source", "last_seen_at", "last_changed_at", "source_published_at",
  "registration_open_at", "registration_close_at", "expires_at", "source_status", "normalized_status",
  "removed_at", "circuit_confidence",
];

function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE publications (${columns.map(column => `${column} TEXT`).join(",")}, PRIMARY KEY(id));
    CREATE TABLE sync_state(source TEXT,synced_at TEXT,last_attempt_at TEXT,last_successful_sync_at TEXT,sync_status TEXT);`);
  const insert = sqlite.prepare(`INSERT INTO publications(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`);
  let sequence = 0;
  const add = (kind: string, source: string, updatedAt: string, endsAt: string | null = null) => {
    const n = ++sequence;
    const row: Record<string, unknown> = {
      id: `${kind}:${String(n).padStart(5, "0")}`, source, external_id: `external-${n}`, kind,
      category: kind === "capacitacion" ? "Formación docente" : kind, title: `Publicación ${n}`,
      summary: "Resumen de prueba", status: "Vigente", official_url: `https://official.example/${n}`,
      content_hash: "a".repeat(64),
      metadata: JSON.stringify(kind === "capacitacion" && source === "Capacitación Docente"
        ? { entity: "commission", trainingId: `training-${n}`, commissionId: String(n), dateStatus: "confirmed",
            preinscripcionFechaConfirmada: true, registrationOpensAt: "2099-01-01T12:00:00.000Z", registrationClosesAt: "2099-02-01T12:00:00.000Z" }
        : { registrationOpensAt: "2026-12-05T12:00:00.000Z" }),
      updated_at: updatedAt, ends_at: endsAt, starts_at: null, source_status: "vigente", normalized_status: "ACTIVE",
    };
    insert.run(...columns.map(column => (row[column] ?? null) as string | null));
    return row.id as string;
  };
  const db = {
    prepare(query: string) {
      const statement = sqlite.prepare(query);
      return {
        async raw<T extends unknown[]>() {
          return statement.all().map(row => Object.values(row) as T);
        },
        async all() {
          return { results: statement.all() };
        },
      };
    },
  } as unknown as D1Database;
  return { sqlite, db, add };
}

test("el payload general permanece acotado y la ruta diferida devuelve el catálogo completo", async () => {
  const h = createDb();
  try {
    for (let i = 0; i < 19; i++) h.add("informacion", "Información oficial", "2026-11-30 10:00:00");
    for (let i = 0; i < 35; i++) h.add("vacante", "SIME", "2026-11-30 11:00:00", "2027-01-01");
    for (let i = 0; i < 346; i++) h.add("junta", "Padrones y Comunicados", "2026-12-01 20:00:00");

    const counts = [["Capacitación Docente", 270], ["CeNET / INET", 50], ["INFoD / AulaS-TIC", 65]] as const;
    const selectedTrainingId = h.add("capacitacion", "INFoD / AulaS-TIC", "2026-12-01 22:00:00", "2027-01-01");
    for (const [source, count] of counts) {
      const start = source === "INFoD / AulaS-TIC" ? 1 : 0;
      for (let i = start; i < count; i++) h.add("capacitacion", source, "2026-11-09 20:00:00");
    }

    const base = await h.db.prepare(PUBLIC_APP_TRANSPORT_QUERY).raw<[string]>();
    assert.equal(base.length, 400);
    assert.equal(base.filter(([hex]) => JSON.parse(Buffer.from(hex, "hex").toString("utf8")).kind === "capacitacion").length, 1);

    const response = await getPublicApp(new Request("https://local.invalid/api/public-app"), () => h.db,
      { PUBLIC_APP_CACHE_ENABLED: "false" });
    assert.equal(response.status, 200);
    const basePayload = await response.json() as { publications: Array<Record<string, unknown>>; sync: unknown[] };
    assert.equal(basePayload.publications.length, 400, "el payload inicial y las otras secciones conservan su presupuesto");
    const trainingResponse = await getPublicAppTrainings(new Request("https://local.invalid/api/public-app/trainings"),
      () => h.db, { PUBLIC_APP_CACHE_ENABLED: "false" });
    assert.equal(trainingResponse.status, 200);
    const trainingPayload = await trainingResponse.json() as { items: Array<Record<string, unknown>> };
    const trainings = trainingPayload.items;
    assert.equal(trainings.length, 385);
    assert.deepEqual(Object.fromEntries(counts.map(([source]) => [source,
      trainings.filter(item => item.source === source).length])),
    { "Capacitación Docente": 270, "CeNET / INET": 50, "INFoD / AulaS-TIC": 65 });
    const baseIds = new Set(basePayload.publications.map(item => item.id));
    const combined = [...basePayload.publications, ...trainings.filter(item => !baseIds.has(item.id))];
    assert.equal(new Set(combined.map(item => item.id)).size, combined.length);
    assert.equal(combined.filter(item => item.kind === "capacitacion").length, 385);
    assert.ok(combined.some(item => item.id === selectedTrainingId));
    assert.ok(trainings.every(item => typeof item.official_url === "string" && item.official_url.startsWith("https://official.example/")));
    assert.ok(trainings.every(item => typeof item.metadata === "string"));
    assert.equal(basePayload.publications.filter(item => item.kind === "junta").length, 345);
    assert.equal(basePayload.publications.filter(item => item.kind === "vacante").length, 35);
    assert.equal(basePayload.publications.filter(item => item.kind === "informacion").length, 19);
    const fastPath = publicAppApi(new Request("https://local.invalid/api/public-app/trainings"), () => h.db,
      { PUBLIC_APP_CACHE_ENABLED: "false" });
    assert.ok(fastPath);
    assert.equal((await fastPath).status, 200);
    assert.equal(publicAppApi(new Request("https://local.invalid/api/public-app/trainings", { method: "POST" }), () => h.db), null);
  } finally {
    h.sqlite.close();
  }
});

test("catálogo público de capacitaciones excluye retiradas, vista previa y FDCI no vigente sin borrar historial", async () => {
  const h = createDb();
  try {
    const valid = h.add("capacitacion", "INFoD / AulaS-TIC", "2026-12-01 10:00:00");
    const removed = h.add("capacitacion", "CeNET / INET", "2026-12-01 10:00:00");
    const preview = h.add("capacitacion", "INFoD / AulaS-TIC", "2026-12-01 10:00:00");
    const pastFdci = h.add("capacitacion", "Capacitación Docente", "2026-12-01 10:00:00");
    h.sqlite.prepare("UPDATE publications SET removed_at=?, normalized_status='REMOVED_FROM_SOURCE' WHERE id=?").run("2026-12-14T00:00:00Z", removed);
    h.sqlite.prepare("UPDATE publications SET metadata=? WHERE id=?").run(JSON.stringify({ preview: true }), preview);
    h.sqlite.prepare("UPDATE publications SET metadata=? WHERE id=?").run(JSON.stringify({ entity: "commission", trainingId: "1", commissionId: "1",
      dateStatus: "confirmed", preinscripcionFechaConfirmada: true, registrationOpensAt: "2020-01-01T12:00:00Z", registrationClosesAt: "2020-02-01T12:00:00Z" }), pastFdci);
    const response = await getPublicAppTrainings(new Request("https://local.invalid/api/public-app/trainings"),
      () => h.db, { PUBLIC_APP_CACHE_ENABLED: "false" });
    assert.equal(response.status, 200);
    const payload = await response.json() as { items: { id: string }[] };
    assert.deepEqual(payload.items.map(item => item.id), [valid]);
    assert.equal((h.sqlite.prepare("SELECT COUNT(*) AS n FROM publications").get() as { n: number }).n, 4);
  } finally { h.sqlite.close(); }
});

test("capacitaciones bajo demanda selecciona Turso y no abre D1", async () => {
  const item = { id: "training:1", kind: "capacitacion", title: "Inscripción inmediata" };
  const response = await getPublicAppTrainings(new Request("https://local.invalid/api/public-app/trainings"),
    () => { throw new Error("D1 fallback is forbidden"); },
    { PUBLIC_APP_BACKEND: "turso", PUBLIC_APP_CACHE_ENABLED: "false" }, async () => [JSON.stringify(item)]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { items: [item] });
});

test("un backend público inválido falla cerrado antes de leer D1 o Turso", async () => {
  let d1Opens = 0, tursoReads = 0;
  const getD1 = () => { d1Opens++; throw new Error("D1 access forbidden"); };
  const response = await getPublicApp(new Request("https://local.invalid/api/public-app"), getD1,
    { PUBLIC_APP_BACKEND: "sqlite" }, async () => { tursoReads++; return { publications: [], sync: [] }; });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "No se pudo cargar la información pública." });

  const trainings = await getPublicAppTrainings(new Request("https://local.invalid/api/public-app/trainings"), getD1,
    { PUBLIC_APP_BACKEND: " " }, async () => { tursoReads++; return []; });
  assert.equal(trainings.status, 503);
  assert.deepEqual(await trainings.json(), { error: "No se pudo cargar el catálogo de capacitaciones." });
  assert.equal(d1Opens, 0);
  assert.equal(tursoReads, 0);
});
