import application from "./index.js";
import { createScheduledHandler } from "./scheduled-task.mjs";
import { runAutomationScheduler } from "./automation-scheduler.mjs";
import documents from "./juntas-shell.mjs";
import { juntasDocument } from "./juntas-document.mjs";
import { juntasPublicApi } from "./juntas-public-api.mjs";
import { publicAppApi } from "./public-app-api.mjs";
import { publicSnapshotApi } from "./public-snapshot.mjs";
import { tursoActivationResponse, tursoScheduledActivationClosed } from "./turso-activation-gate.mjs";
export { PublicSnapshot } from "./public-snapshot.mjs";

const scheduled = createScheduledHandler((request, environment, context) => application.fetch(request, environment, context),
  (controller, environment) => runAutomationScheduler({ now: new Date(controller.scheduledTime), environment, fetcher: fetch }));

const worker = {
  fetch(request, environment, context) {
    const url = new URL(request.url);
    if (environment.DOCENTETUC_MAINTENANCE_MODE === "true" && url.pathname.startsWith("/api/"))
      return Response.json({ error: "MAINTENANCE_MODE" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    const activation = tursoActivationResponse(request, environment);
    if (activation) return activation;
    const document = juntasDocument(request, documents);
    if (document) return document;
    const database = () => {
        if (!environment.DB) throw new Error("La base de datos no está disponible.");
        return environment.DB;
      };
    return publicSnapshotApi(request, environment) || publicAppApi(request, database, environment) || juntasPublicApi(request, database, environment)
      || application.fetch(request, environment, context);
  },
  async scheduled(controller, environment, context) {
    if (environment.DOCENTETUC_MAINTENANCE_MODE === "true") return "maintenance-paused";
    if (tursoScheduledActivationClosed(environment)) return "turso-activation-closed";
    return scheduled(controller, environment, context);
  },
};

export default worker;
