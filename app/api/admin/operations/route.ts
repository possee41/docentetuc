import { env } from "cloudflare:workers";
import { authorizedAdmin, adminResponseHeaders } from "@/lib/admin-route";
import { runAdminOperation, listAdminOperations, isValidOperationId } from "@/lib/admin-operations";
import { isSameOriginMutation } from "@/lib/auth-identity";
import { CommunityError, communityErrorResponse } from "@/lib/community";
import { jsonObject } from "@/lib/community-route";
import { getD1 } from "@/db";
import { getPublicReadDatabase } from "@/lib/turso-public-catalog";
import type { PublicAppSettings } from "@/lib/public-app";

export const dynamic = "force-dynamic";

function operationError(error: unknown) {
  if (error instanceof CommunityError && error.code === "INVALID_OPERATION") {
    return Response.json({ error: "La operación solicitada no es válida." }, { status: 400, headers: adminResponseHeaders });
  }
  if (error instanceof CommunityError && error.code === "OPERATION_IN_PROGRESS") {
    return Response.json({ error: "Esta operación ya está en curso. Esperá a que termine antes de reintentar." }, { status: 409, headers: adminResponseHeaders });
  }
  if (error instanceof CommunityError && error.code === "AUTOMATION_NOT_FAILED") {
    return Response.json({ error: "No hay una ejecución fallida que reintentar." }, { status: 409, headers: adminResponseHeaders });
  }
  return communityErrorResponse(error);
}

export async function GET(request: Request) {
  try {
    const { database } = await authorizedAdmin(request);
    const url = new URL(request.url);
    const queryId = url.searchParams.get("id");
    if (queryId !== null && !isValidOperationId(queryId)) {
      return Response.json({ error: "Operación no encontrada." }, { status: 404, headers: adminResponseHeaders });
    }
    const operations = await listAdminOperations(database, 50);
    return Response.json({ operations: queryId ? operations.filter((item) => item.id === queryId) : operations }, { headers: adminResponseHeaders });
  } catch (error) { return operationError(error); }
}

export async function POST(request: Request) {
  try {
    // Consume a bounded JSON body before returning a possible 401/403 response.
    const input = await jsonObject(request);
    const { account, database } = await authorizedAdmin(request);
    if (!isSameOriginMutation(request)) {
      return Response.json({ error: "Solicitud no válida." }, { status: 403, headers: adminResponseHeaders });
    }
    if (typeof input.action !== "string" || typeof input.idempotencyKey !== "string") {
      throw new CommunityError("INVALID_OPERATION", 400);
    }
    const catalogDatabase = getPublicReadDatabase(getD1, env as PublicAppSettings, "news") as unknown as typeof database;
    const result = await runAdminOperation(database, catalogDatabase, env as unknown as Record<string, string | undefined>, account.accountId, input);
    return Response.json(result, { headers: adminResponseHeaders });
  } catch (error) { return operationError(error); }
}
