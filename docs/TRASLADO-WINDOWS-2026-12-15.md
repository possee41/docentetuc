# DocenteTuc — Traslado definitivo del entorno de desarrollo a Windows

**Fecha:** 2026-12-15  
**Candidata estable publicada:** `a89fce97fdf825e26a3c2748ffab91006cc20e96` (`a89fce9`)  
**Tag de producción:** `production-2026-12-15-a89fce9`  
**Worker:** versión `e594c0ba-946a-405e-ad2e-5f9a568b4a05` (#193) · deployment `736b24aa-cecb-4bda-8136-4152294c7cba` (100 %)  
**Rollback de código:** `4cf1dfd3-d8fe-41d8-a312-9dffaba3b63c` (deployment `304ace49-0f7c-4da0-b4d0-4bcab4c04c45`)  
**Costo:** USD 0. No se eliminaron archivos originales de Debian.

## 1. Qué quedó preservado

- **GitHub:** rama estable `feat/docentetuc-1.3-experience` en `a89fce9`; rama de clima `feat/clima-precision-20261215` en `9e47f84`; tag `production-2026-12-15-a89fce9`; documentación de traslado en `docs/traslado-windows-20261215`. Las ramas protegidas (`fix/navigation-community-1.1` y `candidate/turso-stage7-consolidated-20261202`) no se forzaron ni se alteraron sus reglas.
- **Respaldo local de traslado:** `/home/user/backups-docentetuc/traslado-windows-20261215/` (permisos `0700`), con bundle Git completo, parche y archivos sin commitear, evidencia comprimida y hashes. No incluye secretos ni credenciales.
- **Evidencias:** `/home/user/backups-docentetuc/evidencia-1.3/` y `publicacion-integrada-20261215/`; se conservan en Debian y en el archivo de respaldo.
- **Producción:** Turso, bindings, automatizaciones, workflows y datos quedaron intactos. `auto_publish_enabled=1` sigue activo. No hay migraciones nuevas de esta publicación.

## 2. Preparación de Windows

### Software base

1. Windows 10/11 de 64 bits actualizado.
2. **Git for Windows** (incluye Git Bash opcional).
3. **Node.js 22 LTS** (`>=22.13.0` en `package.json`). Evitar Node 20.
4. **pnpm 11.19.0** mediante Corepack:
   ```powershell
   corepack enable
   corepack prepare pnpm@11.19.0 --activate
   pnpm --version
   ```
5. Navegador actualizado (Edge, Chrome o Firefox).
6. Opcional para operaciones: **GitHub CLI** (`winget install GitHub.cli`), **Cloudflare Wrangler** del proyecto (`pnpm exec wrangler --version`), **Turso CLI** para consultas de solo lectura.

### Clonar y verificar el código

```powershell
git clone https://github.com/possee41/docentetuc.git
cd docentetuc
git fetch --all --tags
git switch feat/docentetuc-1.3-experience
git status
git rev-parse HEAD
```

Debe mostrar `a89fce97fdf825e26a3c2748ffab91006cc20e96` y árbol limpio. Instalar y verificar:

```powershell
pnpm install --frozen-lockfile
pnpm exec tsc --noEmit
pnpm build
node --experimental-strip-types --test lib/weather.test.ts lib/weather-ui.test.ts lib/home-context.test.ts lib/theme.test.ts lib/admin-console.test.ts lib/admin-operations.test.ts lib/admin-operations-turso.test.ts lib/automation-control.test.ts lib/admin-v1.test.ts lib/app-navigation.test.ts lib/community-layout.test.ts lib/community-pre-moderation.test.ts lib/community.test.ts lib/news-admin.test.ts lib/news-auto-publish.test.ts lib/news-bank.test.ts lib/news-discovery.test.ts lib/news-editorial.test.ts lib/public-news.test.ts lib/privacy-copy.test.ts lib/production-release-guard.test.ts
```

Las pruebas dirigidas integradas son 173/173. La suite completa en Debian dio 972 pruebas / 958 OK con 14 fallos preexistentes conocidos (`background-legibility`, `recent-comunicados`, `workflow-safety`, `d1-batch-extraction`), no atribuibles a Administración 3.0 ni Clima; no intentar “arreglarlos” sin autorización.

## 3. Vista previa: solo localhost

**No usar más el proxy Tailscale `100.81.144.98:8080`.** Ver procedimiento completo en `docs/PREVIEW-LOCALHOST-WINDOWS.md`.

Resumen:

```powershell
pnpm build
pnpm start
# Abrir http://localhost:8787/
```

Alternativa solo interfaz: `pnpm dev` y abrir `http://localhost:5173/`. Mantener el servidor en `127.0.0.1`/`localhost`, usar D1 local y datos sintéticos; nunca exponerlo en LAN/Tailscale ni conectar la vista previa a Turso producción.

## 4. Continuar desde OpenCode o Codex en Windows

### Opción A — OpenCode

1. Instalar OpenCode para Windows desde el instalador oficial de OpenCode y abrir una terminal en el repo.
2. Iniciar sesión/autenticar el proveedor dentro de OpenCode de forma interactiva. **No copiar** `~/.config/opencode/service.json`, bases `opencode.db` ni credenciales de Debian.
3. Abrir la carpeta `docentetuc` y pedir, por ejemplo:
   > Leé `README.md` y `docs/TRASLADO-WINDOWS-2026-12-15.md`. Verificá `git status` y `git rev-parse HEAD`. Trabajá solo en el pendiente autorizado, usá vista previa `http://localhost:8787/` y no despliegues sin aprobación.

### Opción B — Codex

1. Instalar Codex para Windows desde el instalador oficial de OpenAI y autenticar la cuenta en el flujo interactivo.
2. **No copiar** `~/.codex/auth.json`, `config.toml` con credenciales, historiales ni sesiones de Debian.
3. Abrir PowerShell en `C:\Users\<usuario>\docentetuc`, iniciar Codex y usar el mismo pedido de contexto anterior.

### Reglas para ambos asistentes

- Leer primero `README.md`, `docs/TRASLADO-WINDOWS-2026-12-15.md`, `docs/PREVIEW-LOCALHOST-WINDOWS.md` y `docs/PENDIENTES-2026-12-15.md`.
- No crear funcionalidades fuera del desarrollo exclusivo de Android 1.4 y los pendientes registrados.
- No publicar directamente sin autorización explícita; seguir el procedimiento de versiones y compuertas vigente.
- No guardar tokens, cookies, contraseñas, respaldos privados ni claves en el repo, capturas o archivos compartidos.

## 5. Configuraciones a recuperar de forma segura en Windows

### Se recrean interactivamente (nunca copiar archivos de credenciales)

| Servicio | Acción en Windows |
|---|---|
| GitHub | `gh auth login` con la cuenta `possee41`; scopes necesarios `repo`, `workflow`, `read:org`. El token queda en el almacén del sistema/Git Credential Manager. |
| Cloudflare | `pnpm exec wrangler login` desde el repo; autorizar en navegador. No copiar `~/.wrangler/config/default.toml` de Debian. |
| Turso (solo lectura/operación) | Instalar Turso CLI y `turso auth login`; no copiar `~/.config/turso/settings.json` ni archivos `.token`. |
| OpenCode / Codex | Iniciar sesión en la interfaz/CLI de cada herramienta en Windows. |

### Secretos de producción que ya viven en Cloudflare

Se conservan como binding del Worker; **no hace falta copiarlos** para un despliegue normal con `wrangler versions upload --keep-vars`. Nombres de binding `secret_text` existentes: `AI_API_KEY`, `BETTER_AUTH_SECRET`, `CRON_SECRET`, `GOOGLE_CLIENT_SECRET`, `TURSO_DATABASE_URL`, `TURSO_PLATFORM_READ_TOKEN`, `TURSO_PRIVATE_AUTH_TOKEN`, `TURSO_PRIVATE_DATABASE_URL`, `TURSO_READ_AUTH_TOKEN`, `TURSO_SYNC_AUTH_TOKEN`, `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT`. `GITHUB_AUTOMATION_TOKEN` sigue pendiente y no existe aún.

Variables públicas y bindings no secretos se recuperan del repo (`wrangler.cloudflare.jsonc`, `config/production-release.json`); si se edita un secreto, usar entrada interactiva o archivo temporal `0600` y borrarlo al terminar.

### Archivos que NO deben copiarse a Windows ni a respaldos compartidos

- `~/.config/gh/`, `~/.wrangler/config/`, `~/.config/turso/`, `~/.ssh/` (claves privadas), `~/.codex/auth.json`, `~/.config/opencode/service.json`, `~/.local/share/opencode/opencode.db*`.
- `/home/user/backups-docentetuc/.admin-preview-1.0-code`, `*.token`, `preparacion-operativa.env`, `migracion-admin3-*`, `docentetuc-local*.sqlite*`, respaldos SQL privados.
- Claves Android (`*.jks`/keystore, `android/local.properties`, contraseñas). Si se compila Android 1.4, recuperar la clave de firma desde el gestor seguro/equipo Windows autorizado, nunca desde Git.

### Configuración local de desarrollo

Crear en Windows (ignorados por Git): `.dev.vars` / `.env.local` solo con valores sintéticos de desarrollo y `BETTER_AUTH_URL=http://localhost:5173` o `http://localhost:8787` para el flujo local. No usar secreto de producción en local. Los proveedores OAuth de producción siguen gestionados en Google Cloud/Cloudflare; no cambiar redirects productivos por pruebas locales.

## 6. Respaldo y recuperación antes de apagar Debian

En Debian, sin borrar originales:

1. Copiar de forma segura `/home/user/backups-docentetuc/traslado-windows-20261215/` al equipo Windows (unidad cifrada o medio seguro), verificando `sha256sums.txt`.
2. En Windows, probar recuperación del bundle en una carpeta temporal:
   ```powershell
   git clone C:\ruta\al\respaldo\respaldo-git-completo-20261215.bundle C:\temp\docentetuc-recuperado
   cd C:\temp\docentetuc-recuperado
   git branch --all
   git log --oneline -3
   git show origin/backup/debian-worktree-20261215 --stat
   # Opcional: crear rama local desde ese snapshot
   git switch -c backup/debian-worktree-20261215 origin/backup/debian-worktree-20261215
   ```
3. Verificar que el clon de GitHub tiene el tag `production-2026-12-15-a89fce9` en `a89fce9`, que el bundle recupera `backup/debian-worktree-20261215` y que el archivo de evidencia se descomprime con hashes correctos.
4. Ejecutar `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm start` y abrir `http://localhost:8787/`.
5. **Solo después de confirmar la recuperación en Windows**, decidir el retiro de los archivos originales de Debian. Hasta entonces no borrar `/home/user/backups-docentetuc`, worktrees ni `~/.config`/`~/.wrangler`.

## 7. Rollback productivo si hiciera falta

- Código: `wrangler versions deploy 4cf1dfd3-d8fe-41d8-a312-9dffaba3b63c@100 --config <traffic-only.json> --yes` (con `{"name":"docentetuc"}`). Confirmar deployment `304ace49-0f7c-4da0-b4d0-4bcab4c04c45` y salud pública.
- Datos: esta publicación no modificó esquema ni datos; no se requiere rollback de Turso. Mantener `auto_publish_enabled=1`.
- Evidencia de la publicación integrada: `evidencia-1.3/INFORME-PUBLICACION-INTEGRADA-2026-12-15.md` y `publicacion-integrada-20261215/`.

## 8. Pendientes registrados

Ver `docs/PENDIENTES-2026-12-15.md`: token administrativo de GitHub, seguimiento de SIME y Juntas, habilitación segura de push, optimización de caché meteorológica antes de escalar, sustitución del respaldo meteorológico no comercial antes de monetizar y desarrollo exclusivo de Android 1.4.
