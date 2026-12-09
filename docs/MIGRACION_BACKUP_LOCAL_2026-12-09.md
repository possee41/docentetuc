# Migración desde backup local: preparación y condiciones de corte

Estado: **NO-GO para importar o activar**. Documento de preparación, no autorización.
No almacenar SQL, SQLite, hashes por fila, identificadores personales, tokens ni
recibos sin cifrar en GitHub, logs o artifacts.

## Evidencia local

- Candidato `candidate/turso-stage7-consolidated-20261202`, SHA
  `ed177e5ce75cf992d17e3b3d6fa4e9a5349cd85e`.
- Backup `docentetuc-backup-20261208-224644.sql`, SHA-256
  `e596921c6fb0c370ef81327379d0abaf07f59907416242fd29c21a22bb3cde01`.
- SQLite reconstruida `docentetuc-local-v2.sqlite`: integridad OK y cero
  violaciones de FK. El SQL pasa `scripts/audit-d1-sql-export.mjs`: 56 tablas
  no internas, 14.932 filas, sin tablas ni triggers desconocidos, vistas ni
  tablas virtuales. Las dos tablas internas tienen seis filas: 58 y 14.938 en
  total. La huella lógica de ambos archivos, calculada con
  `fingerprintD1Export`, es
  `80482af1aca09e47ced12b8e55ecab3ea1cc30b830e5a7e2513f082028d69f3b`.
- Esto no prueba procedencia de producción, momento exacto de consistencia,
  ausencia de cambios posteriores, permisos actuales ni estado de destinos.
- Ensayo local con `@libsql/client` 0.18.0 y destinos exclusivamente en memoria:
  58 proyecciones, 14.930 filas y 28.001.123 bytes JSON proyectados; conciliación
  correcta y cero violaciones de FK en ambos destinos. Son filas proyectadas,
  no consumo facturable ni prueba de las bases remotas. Se usaron páginas de
  1.000 en este ensayo; el ejecutor productivo usa 100.
- El primer ensayo falló en `saved_publications`: el comparador ordenaba solo
  por primera columna y no era determinista en claves compuestas. La corrección
  local ordena filas completas canónicas; la regresión comprueba tanto el orden
  como la detección de una modificación. Las 18 pruebas focalizadas de auditoría
  y migración pasan. Esta corrección no está integrada en el SHA candidato.
- Segundo ensayo tras preservar el archivo privado, con ledger y páginas de
  100 en memoria: 15.765 proyecciones, 33.827.840 bytes JSON, 158 páginas y
  60 proyecciones de tabla conciliadas; FK verificadas. Apertura/auditoría
  4,58 s, esquemas 0,93 s, planificación/importación 165,08 s, conciliación
  59,27 s; total 229,85 s. Las cifras dependen de esta máquina y no incluyen
  red, export D1, preflights live ni rendimiento o cuota Turso remotos.
- Suite general ejecutada en Debian: 852 de 856 aprobadas; tres fallos de
  release por checkout modificado, referencia base inicialmente ausente y build
  no generado, y uno de prueba de assets por separador Windows. Se obtuvo la
  referencia y se corrigió localmente la prueba portable; aún se requiere CI
  sobre commit limpio y revisión. El build y el lint de los scripts modificados
  pasaron. Al repetir los cuatro tests de release tras traer la referencia y
  generar el build, pasaron dos y los otros dos se bloquearon exclusivamente por
  `WORKTREE_DIRTY`; no se desactivó la guarda.

## Ruta local propuesta

`scripts/run-local-turso-migration.mjs` abre el SQL local protegido fuera del
checkout, verifica SHA-256 en el mismo descriptor y reutiliza auditoría, ledger,
recibos, límites, importador y conciliación. La operación está vinculada al SHA
del archivo y al fingerprint lógico. Requiere checkout limpio en el SHA vigente
de la candidata, aprobación explícita, confirmación de export bajo freeze y
verificación live de los gates de escritores. Revalida el freeze y la cuota
Turso durante la operación y antes de conciliar. No ejecuta SQL ni export D1 ni
fabrica una atestación Cloudflare. La verificación de freeze sí usa APIs de
GitHub y Cloudflare: no es independiente de Cloudflare.

La cuota de Turso se consulta directamente con el guard existente y reserva el
máximo completo más reservas previas declaradas; requiere organización, plan,
sobrecarga desactivada y métricas bajo 75 %. Las reservas previas deben
conciliarse con recibos y operaciones concurrentes; declarar cero sin evidencia
no es admisible. La ruta no reemplaza el control del costo de la **exportación**
D1, que es una operación separada. Las URLs distintas y el chequeo de esquema
no demuestran por sí solos identidades de bases distintas: confirmar ambas
identidades en el plano de control antes de operar.

El SQL debe proceder de una exportación de confianza; se ejecuta como SQL SQLite
en memoria durante su auditoría y no constituye un sandbox para archivos
maliciosos. El booleano de export bajo freeze es una confirmación humana, no una
prueba criptográfica del momento de captura. No cambiar o abrir el freeze entre
la exportación y el corte. El diseño y código requieren revisión, integración y
pruebas antes de producción; el CLI no cambia autoridad.

## Explicación del recuento y conservación

El ensayo original de 14.930 proyecciones partía de 14.938 filas totales:
seis filas internas SQLite, 34 de ledger `d1_migrations` y una revisión derivada
`public_snapshot_revision` no se migraban; una de 825 revisiones de Juntas se
excluía del público por privacidad; se añadían 34 copias por proyecciones
duplicadas (13 noticias, 13 fuentes, siete checkpoints y un resumen FDCI).
Así, 14.938 − 6 − 34 − 1 − 1 + 34 = 14.930.

Eso no probaba conservación completa: además de aquella revisión, `sync_state`
perdía campos operativos no públicos. El esquema privado `scripts/private-source-archive-schema.mjs`
agrega copias completas de las 825 revisiones y las diez filas de `sync_state`,
conservando el filtro público. El plan aumenta en 835 proyecciones. Las 34 filas
del ledger D1 y la revisión derivada siguen fuera de los destinos de aplicación;
el SQL original íntegro debe conservarse protegido para auditoría y recuperación.
La estructura y contenido libre de las proyecciones públicas requieren revisión
de privacidad; el resultado de un filtro heurístico no es una garantía absoluta.
Las copias privadas no reciben automáticamente los cambios públicos posteriores
al corte. El rollback inverso falla cerrado si cambió `sync_state` o una
revisión pública de Juntas; en ese caso se necesita una reconciliación inversa
revisada antes de volver a D1.

## Comandos para una ventana futura autorizada

No ejecutar ahora. Antes: integrar el PR por el proceso normal; preparar un
checkout limpio en la candidata integrada y dependencias; verificar identidades,
cuota y sobrecuotas, respaldos, privacidad, costo de export y ventana de freeze.
Una exportación D1 consume recursos de Cloudflare, puede bloquear consultas y
requiere autorización específica, token adecuado y control de presupuesto
Cloudflare vigente. Si su costo físico o margen no están acreditados, NO-GO.

1. Autorizar y establecer mantenimiento/freeze efectivo; drenar los siete
   Workers, cron y workflows, y verificar gates y ejecuciones activas. No iniciar
   la exportación antes de confirmar el freeze.
2. Con autorización separada para exportar, escribir el SQL definitivo en un
   directorio privado **fuera del repositorio**, con `umask 077`; usar la
   exportación oficial revisada y registrar procedencia y hora. Calcular
   `sha256sum` y ejecutar `node scripts/audit-d1-sql-export.mjs --input
   /ruta/privada/export-final.sql`. No imprimir el SQL ni cargarlo a GitHub.
   Por ejemplo, desde el checkout revisado, con `CLOUDFLARE_API_TOKEN` de
   exportación cargado temporalmente por un canal seguro y el nombre de base
   verificado:

   ```sh
   umask 077
   pnpm exec wrangler d1 export docentetuc-db --remote \
     --output /ruta/privada/export-final.sql --skip-confirmation \
     --config wrangler.cloudflare.jsonc
   sha256sum /ruta/privada/export-final.sql
   node scripts/audit-d1-sql-export.mjs --input /ruta/privada/export-final.sql
   ```

   El token de exportación no sustituye al token Cloudflare de lectura del
   verificador; restaurar este último por canal seguro antes de ejecutar el
   importador. No usar el ejemplo si el nombre de base, permisos, presupuesto,
   disponibilidad o ruta no coinciden con la operación aprobada.
3. Con autorización explícita para importar, configurar por un canal seguro
   `LOCAL_EXPORT_PATH`, `LOCAL_EXPORT_SHA256`, `CANDIDATE_SHA`, y
   `OPERATION_ID` (terminado en los primeros 16 caracteres del SHA del archivo).
   Configurar `D1_TURSO_MAX_ROWS`, `D1_TURSO_MAX_BYTES`, URLs y tokens SQL
   separados `TURSO_PUBLIC_DATABASE_URL`, `TURSO_PUBLIC_AUTH_TOKEN`,
   `TURSO_PRIVATE_DATABASE_URL`, `TURSO_PRIVATE_AUTH_TOKEN`, y
   `TURSO_PLATFORM_READ_TOKEN`. Para el verificador de freeze configurar
   `GH_TOKEN`, `GITHUB_DEFAULT_BRANCH`, `D1_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`
   y `D1_TURSO_MIGRATION_FREEZE=true`.
4. Acreditar y configurar explícitamente las cuatro reservas previas:
   `LOCAL_PRIOR_TURSO_USAGE_RESERVED_ROWS_READ`,
   `LOCAL_PRIOR_TURSO_USAGE_RESERVED_ROWS_WRITTEN`,
   `LOCAL_PRIOR_TURSO_USAGE_RESERVED_STORAGE_BYTES` y
   `LOCAL_PRIOR_TURSO_USAGE_RESERVED_BYTES_SYNCED`. No pegar secretos en comandos
   ni historial. Con aprobación y confirmación de captura bajo freeze, ejecutar:

   ```sh
   LOCAL_MIGRATION_APPROVED=true LOCAL_EXPORT_UNDER_FREEZE_CONFIRMED=true \
     node scripts/run-local-turso-migration.mjs
   ```

   El verificador local usa `GITHUB_RUN_ID=0` como centinela para no excluir
   ninguna corrida activa de GitHub; no representa una corrida ni una
   atestación. El SQL final debe permanecer inmutable y el freeze efectivo.
5. Verificar salida `reconciled`, FK, privacidad, sesiones y comportamiento
   funcional; resolver diferencias o respuestas ambiguas sin reintentos ciegos.
   No retirar freeze ni cambiar autoridad. Solo con autorización independiente
   activar lectores y, gradualmente, escritores conforme al runbook de corte.
   Para reanudar una interrupción, conservar mismo archivo, hash e ID; revalidar
   freeze, cuota y reservas. Para reversión previa o posterior al corte utilizar
   un flujo revisado y autorizado, nunca borrar manualmente recibos o datos.

## Conciliación de cambios desde el backup

El backup antiguo por sí solo no contiene evidencia de altas, modificaciones ni
eliminaciones posteriores. Los timestamps no prueban borrados y el outbox
histórico no cubre todas las tablas privadas. No hay base para afirmar delta cero.
Hay dos opciones, sujetas a autorización y presupuesto:

1. **Snapshot final íntegro bajo freeze:** detener y drenar todos los escritores,
   acreditar el freeze en cada Worker y workflow, obtener una fuente completa
   y consistente del estado actual mediante extracción autorizada, y mantener
   freeze hasta conciliación y corte. Ese snapshot sustituye al viejo como fuente
   de importación; no es necesario importar primero el backup antiguo. Una
   extracción D1 adicional solo si no existe otra fuente actual completa y
   verificable y cuando cuota y ventana estén acreditadas.
2. **Delta completo verificable:** solo si existe un journal/CDC transaccional
   anterior al backup que cubra todas las tablas, cambios y tombstones, sin
   huecos y con orden y límites verificables. Reproducirlo sobre una copia
   protegida, congelar y drenar escritores, aplicar la cola final y contrastar
   contra el estado fuente actual por claves y hashes. No está acreditado que
   exista tal journal ni hay un aplicador D1→Turso de deltas preparado aquí.

En ambos casos, tratar eliminaciones reales, retiradas y cambios de visibilidad
explícitamente; no inferirlas solo de timestamps. Resolver conflictos antes de
escribir. Comparar tablas completas y proyecciones pública/privada, claves,
conteos, hashes y FK; conservar evidencia agregada sanitizada. Si falta cobertura
de una tabla o existe incertidumbre, detenerse y dejar D1 como autoridad.

## Secuencia operativa posterior a autorización

1. Validar procedencia del backup, fecha y cobertura; confirmar SHA de código,
   integridad, acceso restringido y plan de restauración. Identificar los siete
   Workers, workflows, cron, escritores y ejecuciones activas actuales.
2. Confirmar separación e identidad de los dos destinos con credenciales
   adecuadas, esquema/filas preexistentes, cuota org-wide vigente, free tier y
   sobrecuotas desactivadas. Un conflicto o presupuesto incierto es NO-GO.
3. Seleccionar snapshot final o CDC completo; acreditar cuota real y ventana
   con margen para fuente, Turso, reconciliación y reversión, sin asumir que
   lecturas D1 o transferencias sean gratis. No relajar guards existentes por
   ausencia de Analytics; el diseño alternativo requiere aprobación explícita.
4. Con autorización específica, congelar y drenar todos los escritores y
   verificar gates efectivos de las versiones activas; mantener freeze durante
   la captura final, importación, conciliación y cambio de autoridad. Si se
   pierde, abortar y recomenzar desde una fuente consistente.
5. Tras autorización separada de importación, usar exclusivamente un ejecutor
   local revisado y probado o el flujo existente con fuente final admitida.
   Usar operation ID estable, lease, límites acumulados y recibos seguros; no
   sobrescribir ni borrar conflictos de destinos existentes. Reanudar solo con
   la misma fuente, fingerprint, freeze y controles vigentes.
6. Conciliar íntegramente ambos destinos con el estado final fuente: incluyendo
   altas, modificaciones, borrados, proyecciones, FK, usuarios y sesiones sin
   exponer datos. Validar restricciones de privacidad de columnas y contenido,
   especialmente JSON libre. Un filtro heurístico no demuestra por sí solo que
   todo contenido público sea seguro. Cualquier diferencia bloquea el corte.
7. Solo con autorización independiente de cambio de autoridad desplegar la
   configuración revisada de `wrangler.turso-independent.candidate.jsonc`;
   mantener crons y owners apagados durante smoke de lectura y sesión. Verificar
   dominios, bindings, flags y versiones efectivos. Reactivar importadores uno
   por uno tras pruebas y cuota, y retirar freeze con autorización operativa.
8. Antes del corte se puede revertir la carga únicamente con recibos verificados
   y guardas del ejecutor. Después de habilitar escrituras Turso no basta volver
   a seleccionar D1: congelar, ejecutar conciliación inversa autorizada, probar
   equivalencia y obtener autorización separada para volver. Preservar ambos
   respaldos y secretos durante la ventana de reversión.

El runbook existente `D1_TURSO_CUTOVER_RUNBOOK_2026-12-05.md` conserva detalles
de gates, presupuestos y rollback; sus observaciones históricas no son evidencia
fresca ni autorización para modificar producción.
