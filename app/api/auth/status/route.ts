import { getDocenteTucAuth } from "@/lib/auth";
import { accountFromValidatedSession, publicAuthStatus } from "@/lib/auth-identity";
import { getPrivateD1 } from "@/db";
import { isCommunityAdmin } from "@/lib/community-admin";

export async function GET(request: Request) {
  try {
    const auth = await getDocenteTucAuth();
    const session = auth ? await auth.api.getSession({ headers: request.headers }) : null;
    const account = accountFromValidatedSession(session);
    const isAdmin = account ? await isCommunityAdmin(getPrivateD1(), account.accountId) : false;

    return Response.json(
      { ...publicAuthStatus(Boolean(auth), account, session?.user?.image, session?.user?.name), isAdmin },
      { headers: { "Cache-Control": "no-store, private", Vary: "Cookie" } },
    );
  } catch {
    return Response.json({ error: "El servicio de cuentas no está disponible temporalmente." },
      { status: 503, headers: { "Cache-Control": "no-store, private", Vary: "Cookie" } });
  }
}
