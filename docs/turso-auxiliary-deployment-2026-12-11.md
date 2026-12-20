# Despliegue Turso de auxiliares — 2026-12-11

Registro del despliegue posterior al merge del PR #33 (merge commit
`5a4c94155060c766abd78c49f156a21ceeb34df3`). No incluye valores de secretos.

## Workers desplegados con gates cerrados

| Worker | Versión | D1 | Cron |
|---|---|---|---|
| `docentetuc-sources-1-2` | `b37849f6-0665-47fe-bf68-0a315dc44dc7` | no | no |
| `docentetuc-juntas-1-2` | `1d95d65e-fbf0-4825-b044-5fb055d561e0` | no | no |
| `docentetuc-import-1-2` | `929762a1-bf1e-451c-a563-52da5a53ebd7` | no | no |
| `docentetuc-fdci-receiver-1-1` | `3fdb20d6-5339-429f-bdcf-50eec3cb8802` | no | no |
| `docentetuc-notices-1-2` | `f3c46804-0d15-4837-8f46-6c926453fb1d` | no | no |
| `docentetuc-news-production-1-2` | `9d5a11a8-351d-47d7-9dd8-3e954821c216` | no | no |

Se provisionaron por Worker los secretos Turso privado/público y un token de
plataforma de solo lectura. Los tokens de base vencen a los 30 días y deben
rotarse de forma coordinada; no se usó `db tokens invalidate` para no afectar al
Worker principal. El token de plataforma es revocable y de solo lectura.

## Verificación

- Ningún Worker auxiliar conserva binding D1 (`bindings d1 = []`).
- Sin autorización, las rutas responden 401/503 o 404; no se abrió ninguna base.
- El Worker principal no se modificó y su portada, autenticación y Noticias
  respondieron 200 después del despliegue.

## Bloqueo de activación

Los workflows programados solo se ejecutan desde la rama predeterminada. El
código está en la rama candidata, que no es ancestro de la predeterminada y
difiere en cientos de archivos. Activar cron, push automático o canarios desde
GitHub requiere decidir cómo llevar este cambio a la rama predeterminada sin
integrar la candidata completa. Los gates permanecen cerrados.
