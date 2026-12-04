# Despliegue en Hostinger

Estado actual del despliegue en `yanballilibeth.com`. Las restricciones del runtime y las decisiones del entry file están explicadas en los comentarios de [`server.js`](../server.js).

## Topología

Un único proceso Node en Hostinger (Node.js hosting, `app_type: express`) que corre `server.js`. Ese archivo:

1. Monta NestJS (`apps/api/dist/app.js`) como handler Express **sin llamar a `listen`**.
2. Monta Next.js (`apps/web`) como handler principal en el mismo `http.Server`.
3. Rutea todo a Next.js. Los route handlers de Next en `apps/web/app/api/*` son los únicos que envuelven la sesión en la cookie `autoqa_session`.
4. Los route handlers de Next llaman a NestJS vía `accountFetch` → parche de `globalThis.fetch` → handler Express en proceso.

Hay un solo `server.listen()` por restricción de Hostinger (un segundo `listen` se ignora silenciosamente). Las migraciones de Prisma corren en el build, no en runtime, porque Hostinger mata el proceso si tarda más de 3 segundos en llamar a `listen`.

## Datos del despliegue

| Dato | Valor |
| --- | --- |
| Dominio | `yanballilibeth.com` |
| Hosting | Hostinger Node.js (compartido) |
| Entry file | `server.js` |
| Build script | `npm run build` (incluye `prisma generate && npm run db:deploy && build api && build web`) |
| Base de datos | Neon Postgres (`DATABASE_URL` configurada en hPanel) |
| Auto-deploy | GitHub `haidert94/Auto-QA`, branch `main` |

Cada push a `main` dispara el build. Cambiar una env var se hace en hPanel → Node.js → Variables de entorno (el endpoint `replace-environment-variables` reemplaza TODO el set).

## Variables de entorno obligatorias

| Variable | Valor |
| --- | --- |
| `AUTOQA_DEPLOYMENT` | `hosted` |
| `DATABASE_URL` | cadena de Neon Postgres |
| `DIRECT_URL` (opcional) | conexión directa a la misma base/esquema para migraciones; sin `-pooler`. Alternativa: `DATABASE_URL_UNPOOLED` |
| `WEB_ORIGIN` / `AUTOQA_ACCOUNT_ORIGIN` | `https://yanballilibeth.com` |
| `AUTOQA_DOCUMENTS_TOKEN` | clave de 64 hex, generada según [docs/DOCUMENTS.md](DOCUMENTS.md) |
| `AUTOQA_MAIL_MODE` | `smtp` |
| `AUTOQA_SMTP_HOST`, `AUTOQA_SMTP_PORT`, `AUTOQA_MAIL_FROM`, `AUTOQA_SMTP_USER`, `AUTOQA_SMTP_PASS` | credenciales Resend (dominio `yanballilibeth.com` verificado) |
| `AUTOQA_ADMIN_TOKEN` | 64 hex, protege la activación manual (ver abajo) |
| `AUTOQA_SECRET_KEY` | 64 hex (o 32 bytes base64), cifra credenciales de entorno (ver abajo) |

Opcionales: `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` para activar el `AiRouter`; sin ellas se cae al `RuleBasedProvider` y los agentes de generación de escenarios funcionan con resultados mínimos.

## Página privada de Salud del código

Configura `AUTOQA_CODE_HEALTH_OWNER_EMAIL` en la API con el correo de inicio de sesión verificado de la cuenta que administrará AutoQA. Esa cuenta puede abrir **Salud del código** desde el menú de su perfil o en `/admin/salud-del-codigo`. El acceso a la página y a la consulta de GitHub depende de esa cuenta. Con la variable vacía, el acceso queda cerrado. Las métricas siguen usando `AUTOQA_GITHUB_TOKEN`, `AUTOQA_GITHUB_REPO` y `AUTOQA_GITHUB_WORKFLOW`.

## Conexión directa y bloqueos de migraciones (P1002)

El error `Timed out trying to acquire a postgres advisory lock (SELECT pg_advisory_lock(72707369))` ocurre en `migrate deploy`, antes de compilar NestJS y Next.js. No es un fallo de estilos. El log del build fallido mostraba una conexión Neon con `-pooler`; eso es un hecho observado. Neon no admite bloqueos de sesión en conexiones agrupadas, y Prisma Migrate necesita ese mecanismo. Otro proceso también puede retener el bloqueo; el log por sí solo no identifica qué sesión lo tiene. Referencias: [pooling de Neon](https://neon.com/docs/connect/connection-pooling), [bloqueos de Prisma 6](https://www.prisma.io/docs/orm/v6/prisma-migrate/workflows/development-and-production#advisory-locking).

`scripts/prisma-migrate-deploy.cjs` ejecuta la CLI Prisma instalada, sin shell ni instalaciones adicionales, con este orden:

1. `DIRECT_URL`, si está definida y no está vacía.
2. `DATABASE_URL_UNPOOLED`, si está definida y no está vacía.
3. Si `DATABASE_URL` tiene un host Neon `ep-…-pooler.…neon.tech`, usa ese mismo host sin `-pooler` **solo en el proceso hijo de migraciones**. Conserva usuario, contraseña codificada, base, esquema y parámetros TLS. Quita `pgbouncer` en la conexión directa.
4. En otros PostgreSQL usa `DATABASE_URL` sin adivinar otro host.

Las conexiones directas explícitas deben apuntar a la misma base y esquema; en Neon se comprueba también el endpoint. No se añade `directUrl` obligatorio al esquema, por lo que la configuración local existente sigue siendo válida. La conexión de Prisma Client durante la ejecución de la app no cambia. El script carga `.env` de la raíz, dando prioridad al entorno del proceso, y omite URLs y contraseñas en sus mensajes.

Para Hostinger puedes mantener `npm run build` como comando de compilación: la derivación Neon funciona sin añadir variables. Se recomienda configurar explícitamente `DIRECT_URL` desde **Neon → Connect**, desactivando **Connection pooling**, copiando la cadena privada a hPanel para la misma base y conservando TLS. No publiques esa cadena ni la pegues en Git. Mantén `DATABASE_URL` con pooling para la aplicación.

Solo un `P1002` que identifica el advisory lock se reintenta, hasta tres intentos con pausas de 2 y 4 segundos. Prisma conserva su espera interna de 10 segundos por intento. Fallos SQL, migraciones fallidas o errores de conexión no se ocultan ni se reintentan indiscriminadamente. Si el bloqueo persiste se devuelve un estado no exitoso y se detiene el build. No se configura `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK`, no se resetea la base ni se marca ninguna migración como aplicada.

Después de subir la corrección, comprueba que hPanel construye ese commit. Espera a que terminen o cancela desde hPanel los builds duplicados antes de reintentar. Si aún falla con P1002 usando conexión directa, un administrador puede inspeccionar el bloqueo desde el SQL Editor de Neon con esta consulta de solo lectura:

```sql
SELECT a.pid, a.application_name, a.state, a.query_start, l.granted,
       pg_blocking_pids(a.pid) AS blocking_pids
FROM pg_locks l
JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.locktype = 'advisory'
  AND l.classid = 0 AND l.objid = 72707369 AND l.objsubid = 1;
```

No termines sesiones ni reinicies la base sin identificar al propietario del trabajo y su impacto. Si aparece `P3009` u otro error SQL, revisa esa migración antes de continuar; no se resuelve desactivando bloqueos.

Para repetir las pruebas en Windows: `npm.cmd run test:deploy`. Son pruebas sin red del selector de conexión, redacción, reintentos y propagación de errores. La validación adicional del cambio reprodujo P1002 en un PostgreSQL local temporal, liberó exclusivamente el bloqueo creado por la prueba, aplicó las 26 migraciones y ejecutó el build completo. Esa prueba no acredita el estado de los locks ni el éxito del siguiente despliegue en Neon/Hostinger; hay que comprobar su log.

## Clave de cifrado de credenciales (`AUTOQA_SECRET_KEY`)

Cuando un entorno declara acceso `PRIVATE` o `SSO`, el wizard permite capturar usuario y contraseña de una cuenta de prueba. El servidor los cifra con AES-256-GCM antes de guardarlos en Postgres; la contraseña nunca vuelve al cliente y nunca se escribe en logs (`validationError.value: false` en `app.ts`, Prisma sin query logging, logger Nest en `['error','warn']`).

Generar la clave:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Esa cadena de 64 hex chars va a `AUTOQA_SECRET_KEY` en hPanel → Node.js → Variables de entorno. Si no está configurada, la API rechaza guardar credenciales con 500 explícito en vez de persistirlas en claro.

**Implicaciones de pérdida**: si la clave se pierde o se rota sin migrar los cipherblobs, todas las contraseñas guardadas quedan irrecuperables. El wizard vuelve a mostrar los campos vacíos con `hasCredentials: false` y el cliente tiene que volver a tipearlas. No hay flujo de recuperación; es una decisión de diseño, no un bug.

**Rotación segura**: la hace `scripts/rotate-secret-key.cjs`. Recifra los dos únicos
campos cifrados con esta clave (`Environment.credentialCipher` y
`Environment.storageStateCipher`). Por defecto es un ensayo: no escribe nada sin
`--apply`, y con `--apply` pide confirmación escrita nombrando la base.

El script **no lee `.env`**: `DATABASE_URL` y las dos claves tienen que venir del
entorno. Es a propósito, para que no se conecte por accidente a la base que tengas
configurada en local. Si lo corres desde tu máquina, exporta `DATABASE_URL`
apuntando a la base que vas a rotar y confirma el nombre que imprime.

```bash
# 1. Genera la clave nueva.
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 2. Ensayo. Dice cuántos blobs recifraría y si alguno es ilegible.
AUTOQA_SECRET_KEY=<vieja> AUTOQA_SECRET_KEY_NEW=<nueva> \
  node scripts/rotate-secret-key.cjs

# 3. Para la API y el worker. Desde aquí empieza la ventana de indisponibilidad.
# 4. Aplica.
AUTOQA_SECRET_KEY=<vieja> AUTOQA_SECRET_KEY_NEW=<nueva> \
  node scripts/rotate-secret-key.cjs --apply
```

5. Reemplaza `AUTOQA_SECRET_KEY` por la nueva **en los dos sitios a la vez**: hPanel
   → Node.js → Variables de entorno, y `/etc/autoqa/explorer.env` del worker. Si
   quedan distintas, el worker no revienta: registra `sesión reusable ignorada` y
   corre los escenarios sin sesión, así que las pruebas fallan como si la aplicación
   del cliente estuviera rota. Ver [EXPLORER_DEPLOY.md](EXPLORER_DEPLOY.md).
6. Rebuild, arranca, y comprueba el worker con `scripts/explorer-preflight.cjs`.

Entre el paso 3 y el 5 hay una **ventana en la que la API no puede leer esas
credenciales**: ya están recifradas y todavía corre con la clave vieja. Por eso el
paso 3 para los procesos en vez de dejarlos sirviendo errores.

El script es **reanudable**: para cada blob prueba la clave vieja y, si no abre,
prueba la nueva; si abre con la nueva, esa fila ya estaba rotada y la salta. Si una
corrida muere a mitad, basta volver a lanzarla, y lanzarla dos veces no cifra dos
veces. Escribe por lotes en transacción, así que ningún lote queda a medias.

Antes de escribir cada blob verifica que el recifrado se vuelve a descifrar y
coincide con el original; si no coincide, no lo escribe y lo reporta como ilegible.
Un blob **ilegible** (no abre con ninguna de las dos claves) se deja intacto y se
lista: suele venir de una clave anterior ya perdida, y según lo de arriba no hay
recuperación — el cliente tendrá que volver a capturar esa credencial.

El script no imprime material de clave, ni contraseñas, ni sesiones, y nombra la
base sin su usuario ni su contraseña, para que su salida se pueda pegar en un
ticket. `scripts/test/rotate-secret-key.test.cjs` lo comprueba.

**Borrado de credenciales por el cliente**: el detalle de proyecto tiene un botón "Borrar credencial guardada" dentro del fieldset "Credenciales de la cuenta de prueba". Marca `credentials: null` en el payload; el service borra `credentialUser` y `credentialCipher` al guardar.

## Activación manual de suscripciones

En producción no hay pasarela conectada todavía. Las suscripciones quedan `PENDING` tras el registro. Para activarlas:

- **Página web:** [`https://yanballilibeth.com/admin/activar`](../apps/web/app/admin/activar/page.tsx). Pide el token, email, plan y días. El token no se guarda en el navegador.
- **API directa** (útil desde terminal):

```powershell
curl -X POST "https://yanballilibeth.com/api/commerce/admin/activate" `
  -H "Content-Type: application/json" `
  -H "X-Admin-Token: <token>" `
  -d '{"email":"usuaria@ejemplo.com","plan":"professional","days":365}'
```

`plan` acepta los códigos habilitados en el catálogo (`essentials`, `professional`, `business`, `enterprise` al 2026-11-17). `days` va de 1 a 365, por defecto 30 en el backend. Si `AUTOQA_ADMIN_TOKEN` no está configurado el endpoint responde 503; si no match, 403.

Para rotar el token: genéralo con `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` y reemplázalo en hPanel. Las suscripciones ya activadas siguen activas; solo se bloquean nuevas activaciones.

## Lo que no está desplegado

- **Worker Explorer** (`apps/explorer`). Necesita Playwright/Chromium, Lighthouse y k6; no cabe en el hosting compartido. Debe correr en una VPS apuntando a la misma `DATABASE_URL`. Sin esto no se ejecutan runs reales. Ver [EXPLORER_DEPLOY.md](EXPLORER_DEPLOY.md).
- **Almacenamiento de documentos en S3: implementado, pendiente de configurar.** El backend se elige con `AUTOQA_DOCUMENTS_BACKEND` (`local` por defecto, `s3`), reutiliza las credenciales `AUTOQA_S3_*` y guarda bajo el espacio `documents/` del bucket. Mientras siga en `local`, los documentos viven en `AUTOQA_DOCUMENTS_DIR` y **no está confirmado que Hostinger preserve ese directorio entre deploys**, así que un redespliegue puede dejar registros en la base apuntando a blobs que ya no existen. Para activarlo: poner `AUTOQA_DOCUMENTS_BACKEND=s3` en hPanel con las `AUTOQA_S3_*` ya rellenas. Los documentos que estuvieran en disco **no se migran solos**; hay que copiarlos al bucket bajo `documents/` conservando el nombre del fichero, que es la clave.
- **Pasarela de pago real.** El botón de contratación solo funciona en modo sandbox local; en producción se activa con `/admin/activar`.

## Operaciones y diagnóstico

- **Salud del proceso: `GET /healthz`.** Responde `{"status":"ok","uptimeSeconds",…}` con `Cache-Control: no-store`. Lo atiende `server.js` **antes** de delegar en Next (`scripts/observability.cjs`), para que siga contestando aunque el handler de Next se atasque, que es justo cuando hace falta saberlo. No pide sesión, no toca la base de datos y no revela datos del negocio, así que sirve tal cual para un monitor de uptime externo. Un `uptimeSeconds` que se reinicia solo delata que el hosting está reciclando el proceso.
- Logs runtime: op MCP `hosting_nodejs_runtime-logs` (`period: 1h` o `1d`), o hPanel.
- **Eventos estructurados.** Además de los logs de NestJS (`logger: ['error','warn']`), el proceso emite una línea JSON por evento con `ts`, `level` y `event` (`server-listening`, `unhandled-rejection`, `uncaught-exception`). Se filtran con `grep '"event":"uncaught-exception"'` sobre la salida del hosting. No hay servicio externo a propósito: nada sale del servidor.
- **Caídas del proceso.** Una promesa rechazada sin capturar se registra como `unhandled-rejection` y **el proceso sigue sirviendo** (registrar el listener desactiva el crash que Node 22 aplica por defecto; en un despliegue de un solo proceso tirar el sitio entero por una promesa suelta es peor). Una `uncaught-exception` sí termina con código 1, porque el estado ya no es fiable y conviene que el hosting levante un proceso limpio.
- Todo lo que se escribe pasa por la redacción de `scripts/observability.cjs`: se sustituyen los valores de las variables secretas y el `usuario:clave` de cualquier URL, porque un stack de Prisma trae la cadena de conexión entera. Lo cubre `scripts/test/observability.test.cjs`.
- Estado del último build: `hosting_get-deployment` o hPanel.
- Variables (solo claves, valores enmascarados): `hosting_nodejs_list-environment-variables`.
- `replace-environment-variables` reemplaza TODO el set: para cambiar una sola variable sin riesgo de borrar las demás, editarla en hPanel.

## Notas antes de agregar algo al runtime

Antes de modificar `server.js` o cualquier cosa que corra en Hostinger, verifica que:

1. No añade un segundo `listen`.
2. No bloquea más de ~1s antes del bind (Prisma, descargas, hashing de datos grandes → al build).
3. No asume loopback HTTP TCP a sí mismo (está bloqueado).
4. Sus dependencias están en `dependencies`, no `devDependencies` (estas últimas se descartan en runtime).
5. Si expone un nuevo endpoint externo de NestJS, tiene un Next route proxy en `apps/web/app/api/<path>/route.ts`.
6. Si toca el parche de fetch, sigue drenando streams de `init.body` y leyendo `res.statusCode` del propio objeto.
7. Si añade un fichero que se carga en el arranque (como `scripts/observability.cjs`), está en el array `payload` de [`.github/workflows/ci.yml`](../.github/workflows/ci.yml). Ese array lista los ficheros uno a uno: lo que no esté ahí viaja fuera del paquete de release y el proceso muere con `MODULE_NOT_FOUND` al desplegarlo. Hostinger clona el repositorio y no sufre esto, así que el fallo solo aparece por la vía del paquete firmado.


## Validación de la automatización con GitHub Actions

1. Publica `.github/workflows/validate-automation.yml` en la rama predeterminada del repositorio de AutoQA y despliega la API, Web y la migración `20261124000000_automation_validation`.
2. Actualiza Explorer para que compruebe el alcance y la sintaxis del código en las validaciones de CI.
3. En la API, configura `AUTOQA_GITHUB_REPO` y `AUTOQA_GITHUB_VALIDATION_TOKEN` con permiso **Actions: write** para ese repositorio. `AUTOQA_GITHUB_VALIDATION_REF` usa `main` por defecto.
4. Configura `AUTOQA_VALIDATION_SECRET` como secreto de al menos 32 caracteres en la API y en GitHub Actions. Crea la variable de repositorio `AUTOQA_VALIDATION_URL` con el origen HTTPS público de AutoQA.
5. En **Calidad**, confirma el entorno y los escenarios con automatización guardada. El workflow recibe un identificador de validación. El código, las credenciales y las evidencias detalladas permanecen en AutoQA. Los resultados resumidos quedan en la ejecución de GitHub.

La acción reutiliza las cuotas de navegador y el modo autorizado del entorno. Una regeneración que cambie el identificador de automatización antes de procesar el escenario deja ese caso bloqueado. Las ejecuciones normales de GitHub Actions sobre el repositorio de AutoQA siguen usando `ci.yml`.
