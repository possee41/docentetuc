// Test-only entry: production must never deploy this fixture.
import { createSourceImportGateway } from "../workers/source-import-gateway.mjs";

export default createSourceImportGateway({
  verifyTursoTargets: async (settings, { createClient }) => {
    const url = new URL(settings.private.url);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" ||
        !settings.private.token.startsWith("synthetic-") ||
        settings.platformToken !== "synthetic-platform-token" && settings.platformToken !== "synthetic-platform-read")
      throw new Error("SYNTHETIC_TARGET_REQUIRED");
    const client = createClient({ url: settings.private.url, authToken: settings.private.token });
    try {
      const result = await client.execute({ sql: "SELECT 1 AS probe", args: [] });
      if (Number(result.rows?.[0]?.probe) !== 1) throw new Error("SYNTHETIC_DATABASE_UNAVAILABLE");
    } finally { client.close(); }
    return { verified: true, targets: { private: { name: "synthetic-private",
      id: settings.public.token ? "synthetic-workerd-importer-id" : "synthetic-id" } } };
  },
});
