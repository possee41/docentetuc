import { getD1 } from "@/db";
import { getAuthenticatedAccount } from "@/lib/auth-session";
import { resolveCurrentUser } from "@/lib/current-user-resolver";

export async function currentUser(request: Request) {
  return resolveCurrentUser(request, {
    getDatabase: getD1,
    getAccount: getAuthenticatedAccount,
  });
}

export function authError(error: unknown) {
  return error instanceof Error && error.message === "UNAUTHENTICATED";
}

export function authBackendUnavailable(error: unknown) {
  return error instanceof Error && ["AUTH_BACKEND_UNAVAILABLE", "DATABASE_UNAVAILABLE"].includes(error.message);
}
