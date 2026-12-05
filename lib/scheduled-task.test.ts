import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createScheduledHandler, runScheduledTask } from "../scripts/scheduled-task.mjs";

test("el cron reenvía tareas programadas con Turso seleccionado aunque no exista binding D1", async () => {
  const context = { waitUntil() {} } as never;
  let dispatched = 0;
  const scheduled = createScheduledHandler(async (request: Request,
    environment: { AUTH_DATABASE_BACKEND?: string; DB?: unknown }, receivedContext: unknown) => {
    dispatched++;
    assert.equal(environment.AUTH_DATABASE_BACKEND, "turso");
    assert.equal(Object.hasOwn(environment, "DB"), false);
    assert.equal(receivedContext, context);
    assert.equal(new URL(request.url).pathname, "/api/community/retention");
    return Response.json({ ok: true });
  });
  assert.equal(await scheduled({ cron: "1 * * * *" },
    { CRON_SECRET: "synthetic", AUTH_DATABASE_BACKEND: "turso" }, context), "retention");
  assert.equal(dispatched, 1);
});

test("retención y push tienen invocaciones distintas; el disparador de sync retirado no escribe", async () => {
  const config = JSON.parse(readFileSync(new URL("../wrangler.cloudflare.jsonc", import.meta.url), "utf8"));
  assert.deepEqual(config.triggers.crons, ["*/5 * * * *"]);
  const paths: string[] = [];
  assert.equal(await runScheduledTask("1 * * * *", "synthetic-secret", async (request: Request) => {
    assert.equal(request.headers.get("x-docentetuc-cron"), "synthetic-secret");
    paths.push(new URL(request.url).pathname);
    return Response.json({ ok: true });
  }), "retention");
  assert.equal(await runScheduledTask("2-57/5 * * * *", "synthetic-secret", async (request: Request) => {
    assert.equal(request.headers.get("x-docentetuc-cron"), "synthetic-secret");
    paths.push(new URL(request.url).pathname);
    return Response.json({ ok: true });
  }), "push");
  assert.deepEqual(paths, ["/api/community/retention", "/api/push/dispatch"]);
  assert.equal(new Set(paths).size, 2);
  assert.equal(await runScheduledTask("0 * * * *", "synthetic-secret", async () => {
    throw new Error("RETIRED_SYNC_MUST_NOT_FETCH");
  }), "sync-retired");
  await assert.rejects(runScheduledTask("*/5 * * * *", "synthetic-secret", async () => Response.json({ ok: true })), /UNKNOWN_CRON_TRIGGER/);
  const transitionPaths: string[] = [];
  await runScheduledTask("*/5 * * * *", "synthetic-secret", async (request: Request) => {
    transitionPaths.push(new URL(request.url).pathname);
    return Response.json({ ok: true });
  }, true);
  assert.deepEqual(transitionPaths, ["/api/push/dispatch"]);
  const externalPaths: string[] = [];
  assert.equal(await runScheduledTask("2-57/5 * * * *", "synthetic-secret", async (request: Request) => {
    externalPaths.push(new URL(request.url).pathname);
    return Response.json({ ok: true });
  }, false, "external"), "push-external");
  assert.equal(externalPaths.length, 0);
  assert.equal(await runScheduledTask("1 * * * *", "synthetic-secret", async (request: Request) => {
    externalPaths.push(new URL(request.url).pathname);
    return Response.json({ ok: true });
  }, false, "external"), "retention");
  assert.deepEqual(externalPaths, ["/api/community/retention"]);
  assert.equal(config.vars.AI_PROVIDER, "gemini");
  assert.equal(config.vars.AI_MODEL, "gemini-3.5-flash-lite");
  const disabledPaths: string[] = [];
  assert.equal(await runScheduledTask("2-57/5 * * * *", "synthetic-secret", async (request: Request) => {
    disabledPaths.push(new URL(request.url).pathname);
    return Response.json({ ok: true });
  }, false, "disabled"), "push-disabled");
  assert.equal(await runScheduledTask("1 * * * *", "synthetic-secret", async (request: Request) => {
    disabledPaths.push(new URL(request.url).pathname);
    return Response.json({ ok: true });
  }, false, "disabled"), "retention");
  assert.deepEqual(disabledPaths, ["/api/community/retention"]);
  await assert.rejects(runScheduledTask("2-57/5 * * * *", "synthetic-secret",
    async () => Response.json({ ok: true }), false, "typo"), /PUSH_DISPATCH_MODE_INVALID/);
  await assert.rejects(runScheduledTask(config.triggers.crons[0], "", async () => Response.json({ ok: true })), /CRON_SECRET_NOT_CONFIGURED/);
});

test("el freeze de mantenimiento detiene Cron antes de validar secretos o acceder a APIs", async () => {
  let dispatched = 0;
  const scheduled = createScheduledHandler(async () => { dispatched++; return Response.json({ ok: true }); });
  assert.equal(await scheduled({ cron: "1 * * * *" }, { DOCENTETUC_MAINTENANCE_MODE: "true" }, {} as never), "maintenance-paused");
  assert.equal(dispatched, 0);
  assert.equal(await runScheduledTask("2-57/5 * * * *", "", async () => {
    dispatched++;
    return Response.json({ ok: true });
  }, false, "worker", true), "maintenance-paused");
  assert.equal(dispatched, 0);
});

test("un fallo de retención no impide la invocación posterior de push", async () => {
  await assert.rejects(runScheduledTask("1 * * * *", "synthetic-secret", async () => new Response(null, { status: 503 })),
    /SCHEDULED_RETENTION_503/);
  assert.equal(await runScheduledTask("2-57/5 * * * *", "synthetic-secret",
    async () => Response.json({ ok: true })), "push");
});
