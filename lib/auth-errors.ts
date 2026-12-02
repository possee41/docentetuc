export function authError(error: unknown) {
  return error instanceof Error && error.message === "UNAUTHENTICATED";
}

export function authBackendUnavailable(error: unknown) {
  return error instanceof Error && (["AUTH_BACKEND_UNAVAILABLE", "DATABASE_UNAVAILABLE"].includes(error.message)
    || /\b(?:D1_ERROR|D1_EXEC_ERROR|SQLITE_BUSY|SQLITE_IOERR|SQLITE_CORRUPT|DATABASE_UNAVAILABLE|AUTH_BACKEND_UNAVAILABLE)\b|database (?:is )?(?:unavailable|overloaded)|network connection (?:was )?lost/i.test(error.message));
}

export function authStatus(error: unknown): 401 | 503 | 500 {
  if (authError(error)) return 401;
  if (authBackendUnavailable(error)) return 503;
  return 500;
}
