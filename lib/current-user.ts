import { getPrivateD1 } from "@/db";
import { getAuthenticatedAccount } from "@/lib/auth-session";
import { resolveCurrentUser } from "@/lib/current-user-resolver";
export { authBackendUnavailable, authError, authStatus } from "@/lib/auth-errors";

export async function currentUser(request: Request) {
  return resolveCurrentUser(request, {
    getDatabase: getPrivateD1,
    getAccount: getAuthenticatedAccount,
  });
}
