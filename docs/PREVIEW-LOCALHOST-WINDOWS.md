# DocenteTuc — Vista previa local en Windows (localhost)

**Fecha:** 2026-12-15  
**Estado:** procedimiento vigente para las futuras vistas previas. Reemplaza el uso del proxy Tailscale `100.81.144.98:8080` para desarrollo local.

## Regla

- Las vistas previas se abren únicamente en **`http://localhost:8787/`** (Wrangler local) o **`http://localhost:5173/`** (Vite dev).
- El servidor local debe escuchar en `127.0.0.1` o `localhost`, nunca en `0.0.0.0`, LAN ni Tailscale.
- No usar datos reales de Turso producción, secretos productivos ni cookies reales en la vista previa. Usar D1 local y datos sintéticos.
- No exponer el código temporal de acceso ni cookies firmadas en capturas, logs o repositorios.

## Preparación en Windows (PowerShell)

Requisitos: Node.js 22 LTS (`>=22.13.0`), pnpm `11.19.0` y Git for Windows.

```powershell
corepack enable
corepack prepare pnpm@11.19.0 --activate
cd $HOME\docentetuc
pnpm install --frozen-lockfile
pnpm build
```

## Vista previa Wrangler local (recomendada)

```powershell
pnpm start
```

Abrir: `http://localhost:8787/`

Si se necesita reiniciar el estado local o sembrar datos sintéticos:

```powershell
pnpm dev:prepare
pnpm start
```

Si se usa un comando explícito de Wrangler, mantener el bind local:

```powershell
pnpm exec wrangler dev --config dist/server/wrangler.json --local --persist-to .wrangler/state --ip 127.0.0.1 --port 8787 --inspector-port 0
```

## Vista previa Vite (solo interfaz)

```powershell
pnpm dev
```

Abrir: `http://localhost:5173/`

## Configuración local segura

- Crear `.dev.vars` o `.env.local` local **ignorado por Git** solo si hace falta; usar valores sintéticos de desarrollo.
- Nunca copiar desde Debian: `~/.wrangler/config`, `~/.config/gh`, `~/.config/turso`, `.admin-preview-1.0-code`, respaldos SQLite/Turso privados ni tokens.
- `BETTER_AUTH_URL` de desarrollo debe apuntar a `http://localhost:5173` o `http://localhost:8787` en la configuración local; no cambiar la URL productiva.
- Para probar Administración 3.0 en local, usar la sesión sintética de la vista previa o un usuario local de prueba; no iniciar sesión con cuentas reales en datos sintéticos.
- Al terminar: `Ctrl+C` en la terminal del servidor y cerrar la pestaña.

## Verificación mínima

- `http://localhost:8787/` responde 200 y muestra Inicio, barra superior y clima.
- `/api/weather` local responde 200 con `Cache-Control: no-store` y fuente `awc-metar` o respaldo etiquetado.
- En local, `/api/admin/data?section=...` sin sesión responde 401 y `/admin` no expone el panel sin autenticación.
- No se requiere Tailscale para ninguna vista previa futura.
