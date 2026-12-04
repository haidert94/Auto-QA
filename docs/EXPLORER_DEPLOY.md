# Despliegue del worker de ejecución en un VPS

Guía para dejar el worker de Playwright corriendo en un VPS Linux.
Pensada para Ubuntu 22.04 LTS o 24.04 LTS.

## Qué estamos desplegando

Sin este worker, **ninguna prueba se ejecuta**: la UI encola el trabajo y la
fila se queda en `QUEUED` para siempre. No es un componente opcional.

El worker atiende siete colas en cada vuelta del loop (`tick()` en
`apps/explorer/src/worker.ts`), en este orden:

| Cola | Qué hace | Necesita |
|---|---|---|
| `Exploration` | BFS con Chromium sobre el sitio, capturas y logs | Chromium |
| `TestRun` | `playwright test` en un directorio temporal | los 3 motores |
| `PerformanceAudit` | Lighthouse | Chromium |
| `LoadTest` | `spawn('k6', …)` | k6 en el PATH |
| `AutomationJob` | generación de código de automatización | — |
| `UxAudit` | Chromium + reglas Nielsen/WCAG | Chromium |
| `Monitor` | comprobaciones de disponibilidad programadas | — |

De las seis primeras toma una fila `QUEUED` con `FOR UPDATE SKIP LOCKED` y la
pasa a `RUNNING`; los monitores van por lotes de chequeos vencidos, con el
mismo lock. Los trabajos que abren navegador liquidan el consumo
(`MeteredRun.browserSeconds`) al terminar. Si no hay nada que hacer, el loop
duerme 5 s.

Chromium se lanza **sin sandbox** a propósito (`chromiumSandbox: false` y
`--no-sandbox` en `explorer.ts` y `ux-runner.ts`; los runs de escenarios usan
el default de Playwright, que también es `false`). Eso significa que el
aislamiento lo da la máquina, no el navegador: dedica el VPS a esto y no
mezcles el worker con otros servicios. Ver "Seguridad" al final.

No expone HTTP. No necesita puerto público. Solo requiere salida a internet
(para los sitios que prueba) y acceso a PostgreSQL.

## Requisitos mínimos del VPS

| Recurso | Mínimo | Recomendado |
|---|---|---|
| RAM | 2 GB | 4 GB |
| vCPU | 1 | 2 |
| Disco | 10 GB | 20 GB |
| SO | Ubuntu 22.04 | Ubuntu 24.04 |

El disco no es holgado: los tres motores de Playwright pesan ~1 GB y las
capturas no tienen rotación todavía. Con 2 GB de RAM y 1 vCPU aguanta un
trabajo concurrente, que es lo que corre hoy (un navegador por tick). Para
más concurrencia hay que subir los límites de la unidad systemd y correr
varios workers — ver "Escalado horizontal".

## Pasos

### 1. Preparar el VPS

```bash
ssh root@tu-vps
```

Actualizar y crear carpeta del repo:

```bash
apt-get update && apt-get -y upgrade
mkdir -p /opt
```

### 2. Clonar el repo

Opción A — HTTPS con token personal (lectura):

```bash
git clone https://<USUARIO>:<TOKEN>@github.com/<ORG>/autoqa-starter.git /opt/autoqa
```

Opción B — SSH (deploy key de solo lectura, recomendada para producción):

```bash
# en tu PC: generar un par solo para este VPS, subir la pública como deploy key
git clone git@github.com:<ORG>/autoqa-starter.git /opt/autoqa
```

No clones con una cuenta humana con permisos de escritura: el worker solo lee.

### 3. Correr el script de setup

```bash
cd /opt/autoqa
sudo bash scripts/explorer-setup.sh
```

El script es idempotente; se puede volver a correr. Instala:

- Node 22 LTS desde NodeSource.
- El usuario de sistema `autoqa` (sin login) y los directorios
  `/var/lib/autoqa/explorations`, `/var/lib/autoqa/playwright-browsers` y
  `/etc/autoqa`.
- Las dependencias nativas de **Chromium, Firefox y WebKit**.
- Los **tres motores** de Playwright (~1 GB). Se instalan todos aunque el
  default sea Chromium, porque un `TestRun` puede traer
  `targetBrowser = FIREFOX` o `WEBKIT` y no queremos reinstalar en caliente.
- **k6**, desde el repositorio de Grafana. `load-runner.ts` lo invoca con
  `spawn('k6', …)`: sin k6 en el PATH, las pruebas de carga se quedan en
  `QUEUED` sin un error que lo explique.
- `npm ci --include=dev`, `prisma generate` y el build de `apps/explorer`.
  Las devDependencies hacen falta aquí: el build es `tsc`, y `typescript` y
  `playwright-core` son las dos únicas devDependencies de la raíz.

No instala la unidad systemd ni el archivo de entorno: eso es manual, para no
pasar credenciales por un script.

**No relajes los sysctl de user namespaces del kernel.** Si vienes de una
versión anterior de esta guía, decía que había que poner
`kernel.apparmor_restrict_unprivileged_userns=0` para el sandbox de Chromium.
Era un consejo equivocado: el worker corre con el sandbox desactivado a
propósito, así que ese cambio no habilitaba nada y abría el kernel al resto de
los procesos de la máquina. Si ya creaste
`/etc/sysctl.d/98-autoqa-userns.conf` o `/etc/sysctl.d/99-autoqa.conf`,
bórralos y aplica `sysctl --system`.

### 4. Crear el archivo de entorno

Guárdalo fuera del repo, con permisos cerrados:

```bash
install -d -o root -g autoqa -m 0750 /etc/autoqa
touch /etc/autoqa/explorer.env
chown root:autoqa /etc/autoqa/explorer.env
chmod 0640 /etc/autoqa/explorer.env
```

Contenido mínimo (`/etc/autoqa/explorer.env`):

```ini
# Conexión a la MISMA base que usa la API.
# En producción con Neon: la URL con ?sslmode=require.
DATABASE_URL=postgresql://usuario:password@host:5432/autoqa?sslmode=require

# EXACTAMENTE la misma clave que la API (AES-256-GCM, 64 hex o 32 bytes en
# base64). El worker la usa para descifrar el storageState de Playwright de
# los entornos con sesión reusable. Si falta, el worker NO falla: registra
# "sesión reusable ignorada" y corre el escenario sin sesión, con lo que la
# prueba falla como si la aplicación del cliente estuviera rota. Es un falso
# positivo caro y difícil de atribuir, así que ponla desde el principio.
AUTOQA_SECRET_KEY=<la misma que en el .env del API>

# Almacenamiento de capturas. Opciones:
#  - local: disco local (lo que ya pone systemd en AUTOQA_EXPLORATIONS_DIR).
#           Requiere que API y worker vivan en la misma máquina.
#  - s3:    bucket S3-compatible. Permite worker en VPS + API en Hostinger.
AUTOQA_EXPLORATIONS_BACKEND=local
```

Si eliges `s3`, añade (reemplazando con los valores reales):

```ini
AUTOQA_EXPLORATIONS_BACKEND=s3
AUTOQA_S3_ENDPOINT=https://s3.eu-central-1.wasabisys.com
AUTOQA_S3_REGION=auto
AUTOQA_S3_BUCKET=autoqa-screenshots
AUTOQA_S3_ACCESS_KEY=<access-key>
AUTOQA_S3_SECRET_KEY=<secret-key>
# Opcional: segrega entornos dentro del mismo bucket.
# AUTOQA_S3_PREFIX=prod/
# Activar para R2, B2, Hostinger Object Storage, MinIO (no AWS real).
AUTOQA_S3_FORCE_PATH_STYLE=true
```

El MISMO archivo debe existir junto al API. Los dos procesos deben leer el
mismo bucket (y, si lo usas, el mismo `AUTOQA_S3_PREFIX`). Si solo configuras
S3 en un lado, el otro no verá las capturas.

Políticas recomendadas del bucket:
- Acceso privado (nunca public-read). La UI ya pasa por el endpoint
  autenticado `/projects/:id/explorations/:id/pages/:id/screenshot`.
- Usuario con permisos mínimos: `s3:PutObject`, `s3:GetObject`,
  `s3:DeleteObject` sobre el bucket (y el prefix si lo usas).
- Expiración automática a 30–90 días si las capturas no se necesitan
  después (hoy no hay rotación en el código).

#### Variables opcionales del worker

Ninguna hace falta para arrancar. Todas aplican solo donde corre el worker:

| Variable | Default | Efecto |
|---|---|---|
| `AUTOQA_ANTHROPIC_API_KEY` / `AUTOQA_OPENAI_API_KEY` | — | Sin ninguna, la generación y las auditorías UX degradan al proveedor por reglas. Es una opción válida, no un error: cambia la calidad del resultado, no su disponibilidad. Ver [docs/AI.md](AI.md). |
| `AUTOQA_VISUAL_MAX_DIFF_RATIO` | `0.01` | Ratio de píxeles distintos a partir del cual una comparación visual se marca `changed`. Súbelo si el sitio tiene animaciones o publicidad. |
| `AUTOQA_AUTO_RETRY` | `0` | Reintento con reparación automática para los runs que no la piden. **Déjalo en 0.** El roadmap lo mantiene bloqueado hasta medir que una reparación no deja en verde un bug real. |
| `AUTOQA_BROWSERSTACK_USERNAME` / `_ACCESS_KEY` / `_BUILD` | — | Habilita los runs con `targetProvider=BROWSERSTACK`. Sin ellas, esos runs informan `provider-not-configured`. Ver [docs/DEVICE_CLOUD.md](DEVICE_CLOUD.md). |

`PLAYWRIGHT_BROWSERS_PATH`, `AUTOQA_EXPLORATIONS_DIR` y `NODE_ENV` no van en
este archivo: los pone la unidad systemd.

Nunca metas este archivo en Git ni lo copies a /tmp.

### 5. Comprobar el entorno antes de arrancar

Casi todo lo que sale mal en este despliegue es configuración, y se manifiesta
tarde: una exploración que se queda en `RUNNING`, una prueba de carga que
nunca arranca, un escenario que falla por una sesión que no se pudo descifrar.
El script de comprobación previa lo dice antes:

```bash
sudo systemd-run --pipe --wait --quiet --collect --uid=autoqa \
  -p WorkingDirectory=/opt/autoqa \
  -p EnvironmentFile=/etc/autoqa/explorer.env \
  -p Environment=PLAYWRIGHT_BROWSERS_PATH=/var/lib/autoqa/playwright-browsers \
  /usr/bin/node /opt/autoqa/scripts/explorer-preflight.cjs
```

Comprueba la versión de Node, `DATABASE_URL`, que la configuración de S3 esté
completa si elegiste ese backend, el formato de `AUTOQA_SECRET_KEY`, k6 en el
PATH, los motores de Playwright, `pixelmatch`/`pngjs` y las API keys de IA.
Clasifica cada hallazgo en `ok`, `aviso` (funciona, con una parte del producto
apagada) o `FALLO` (no va a funcionar), y sale con código 1 si hay algún
fallo. No imprime ningún valor de secreto, así que su salida se puede pegar en
un ticket.

Se usa `systemd-run` con el mismo `EnvironmentFile` que la unidad a
propósito: comprueba el entorno **tal y como lo va a montar systemd**, no una
aproximación.

No lo sustituyas por `bash -c 'set -a; . /etc/autoqa/explorer.env; ...'`. systemd
trata cada línea del fichero como `CLAVE=valor` literal, pero el `.` de bash la
interpreta como código: un `&` en el valor separa comandos, y la URL de Neon
lleva varios (`?sslmode=require&channel_binding=require`). El resultado es que
`DATABASE_URL` queda **vacía** y el preflight informa de un fallo que no existe.
Falla en silencio, sin error de sintaxis. Un valor con espacios da el mismo
problema por otra vía: `command not found` con la segunda palabra.
(Verificado en el VPS el 2026-12-04.)

### 6. Instalar la unidad systemd

```bash
install -m 0644 /opt/autoqa/scripts/explorer.service /etc/systemd/system/autoqa-explorer.service
systemctl daemon-reload
systemctl enable autoqa-explorer.service
systemctl start autoqa-explorer.service
```

Verificar:

```bash
systemctl status autoqa-explorer.service
journalctl -u autoqa-explorer.service -f
```

Lo esperado en journal con la cola vacía: silencio (el loop duerme 5 s entre
ticks). Con un trabajo encolado desde la UI, aparecen las entradas de
`exploration.log` en la base.

### 7. Comprobar end-to-end

1. En la UI de AutoQA, en un proyecto con plan que incluya `BROWSER_TESTS`,
   encolar una exploración de una URL dentro de `allowedHosts`.
2. `journalctl -u autoqa-explorer -f` debe mostrar actividad.
3. En la vista de la exploración debe aparecer la miniatura (capturas servidas
   desde el endpoint `GET /projects/:id/explorations/:id/pages/:id/screenshot`).
4. Encolar además **una ejecución de escenario y una prueba de carga**. La
   exploración es la cola más fácil: pasa aunque falten k6, los motores de
   Firefox/WebKit y `AUTOQA_SECRET_KEY`. Si solo pruebas eso, te llevas a
   producción un worker que solo sabe explorar.

## Almacenamiento de capturas y el API

Hay dos topologías soportadas:

- **Backend `local`**: worker y API en el mismo host. El worker escribe en
  `AUTOQA_EXPLORATIONS_DIR`, el API lo lee del mismo directorio. Lo más
  simple para empezar.
- **Backend `s3`**: worker en un VPS y API en Hostinger. Ambos
  procesos apuntan al mismo bucket S3-compatible (Hostinger Object Storage,
  Cloudflare R2, Backblaze B2, Spaces, AWS, MinIO). El API nunca expone URLs
  públicas: el endpoint autenticado sigue siendo el que sirve el PNG; S3 es
  almacenamiento interno, privado.

Para cambiar entre backends solo toca las variables `AUTOQA_EXPLORATIONS_*` y
reinicia los procesos. No hay migración automática de capturas viejas; si
tienes capturas en el disco local y pasas a S3, esas imágenes dejarán de
mostrarse (el endpoint devolverá 404). Las nuevas se guardarán en S3.

## Actualizaciones

Para desplegar una versión nueva:

```bash
ssh root@tu-vps
cd /opt/autoqa
sudo -u autoqa git pull
sudo -u autoqa npx prisma generate
sudo -u autoqa npm --workspace apps/explorer run build
systemctl restart autoqa-explorer.service
```

Si cambian las dependencias, instala las versiones del archivo de bloqueo con `sudo -u autoqa npm ci --include=dev` antes de compilar. Si cambia Playwright o faltan motores, instala los binarios con el CLI de esa misma versión desde la raíz del repositorio.

```bash
sudo -u autoqa env PLAYWRIGHT_BROWSERS_PATH=/var/lib/autoqa/playwright-browsers \
  node node_modules/@playwright/test/cli.js install chromium firefox webkit
```

Después de una actualización, vuelve a correr la comprobación previa del paso 5
antes de `systemctl restart`: es donde se ven las variables nuevas que pida una
versión reciente.

Explorer usa ese CLI desde el repositorio para las pruebas que prepara en un directorio temporal. Las migraciones de Prisma las corre el que despliega el API, no el worker.

## Escalado horizontal

**El patrón de cola ya soporta varios workers sin cambios de código.** Cada
tipo de trabajo (`Exploration`, `TestRun`, `AutomationJob`, `PerformanceAudit`,
`LoadTest`, `UxAudit`) se reclama con `FOR UPDATE SKIP LOCKED` sobre
PostgreSQL — ver `claimNext*` en `apps/explorer/src/worker.ts`. Los monitores
no son una cola sino chequeos programados, pero se reclaman igual de seguro:
`claimRequestedChecks` y `claimDueMonitors` en `monitor-runner.ts` usan el
mismo `SKIP LOCKED`, por lotes en vez de uno en uno. Ese lock
pesimista es justamente para esto: si dos procesos intentan reclamar la misma
fila `QUEUED` al mismo tiempo, Postgres le da la fila a uno solo y el otro
pasa a la siguiente sin bloquearse ni duplicar trabajo. No hace falta Redis,
BullMQ ni ningún broker externo — la base de datos ya hace de cola.

El comentario en el propio código lo confirma: *"Un solo worker a la vez por
diseño en fase 5.3 (sin Redis); el lock pesimista garantiza que si hay varios
workers no se pisan."* Hoy corre un solo worker por elección de capacidad
(`MemoryMax=2G`, `CPUQuota=150%` en la unidad systemd), no por una limitación
del diseño.

### Cómo agregar un segundo worker

1. Repite los pasos 1–6 de esta guía en **otro VPS**, con el mismo
   `/etc/autoqa/explorer.env` apuntando a la **misma** `DATABASE_URL`.
2. **Usa backend `s3` para las capturas**, no `local`. Con dos VPS, si uno
   escribe una captura en su disco local, el API (o el otro worker) no la va
   a encontrar — el backend `local` asume que todos los procesos comparten
   filesystem. Ver "Almacenamiento de capturas y el API" arriba.
3. No hace falta tocar `AUTOQA_INLINE_WORKER` en Hostinger ni ningún código:
   los dos `autoqa-explorer.service` van a reclamar trabajos de la misma cola
   de forma independiente.

### Cuándo agregar capacidad

No lo decidas por número de clientes contratados — decide por cuánto tiempo
espera un trabajo antes de ser reclamado. Una señal simple y barata: comparar
`queuedAt`/`createdAt` contra `startedAt` en las filas recientes de cada
tabla de cola; si el promedio empieza a superar unos pocos segundos de forma
sostenida (más allá del intervalo de poll, hoy 5 s en `runLoop`), es momento
de sumar un worker.

### Limitación actual: no hay separación por tipo de trabajo

El loop (`tick()` en `worker.ts`) revisa **todas** las colas en cada vuelta,
en este orden: exploración, ejecución de escenarios, auditorías de
performance, pruebas de carga, automatización, auditorías UX, monitores. Hoy
no existe una variable de entorno para que un worker solo atienda, por
ejemplo, `UxAudit` (la más pesada por abrir Chrome) y otro solo atienda
`AutomationJob`. Separar por tipo de trabajo —útil cuando un tipo de carga
satura a los demás— requiere un cambio de código: filtrar qué `claimNext*` se
llama según una variable de entorno nueva. No está implementado todavía.

## Observabilidad y troubleshooting

- `journalctl -u autoqa-explorer -n 200 --no-pager` — últimas 200 líneas.
- `systemctl status autoqa-explorer` — estado y último exit code.
- `ls -la /var/lib/autoqa/explorations | wc -l` — número de capturas guardadas.
- Ante cualquier duda, el primer comando es el del paso 5
  (`scripts/explorer-preflight.cjs`): cubre casi todo lo que sale mal aquí.
- Si el worker reinicia en bucle: casi siempre `DATABASE_URL` mal o el host
  Postgres no acepta conexiones desde la IP del VPS (whitelist en Neon).
- Si Chromium falla con `Failed to move to new namespace`: **no** toques los
  sysctl del kernel. El worker ya pasa `--no-sandbox`, así que ese error
  significa que algo está lanzando Chromium con el sandbox activado — revisa
  si hay una unidad systemd vieja o un `ExecStart` modificado a mano.
- Si una prueba de carga se queda en `QUEUED` sin error: falta k6 en el PATH
  del usuario `autoqa`.
- Si un escenario falla en los pasos que dependen de estar autenticado y el
  journal dice `sesión reusable ignorada`: `AUTOQA_SECRET_KEY` no coincide con
  la del API, o no está.
- Si un `TestRun` con `targetBrowser` Firefox o WebKit falla al arrancar el
  navegador: falta ese motor. Reinstala los tres (ver "Actualizaciones").

## Limpieza

Capturas y binarios de Playwright viven en `/var/lib/autoqa`. Rotación
pendiente: hoy no hay job que borre capturas viejas. Hasta que lo agreguemos,
vigilar `du -sh /var/lib/autoqa/explorations`.

## Seguridad

- `/etc/autoqa/explorer.env` tiene `DATABASE_URL` y `AUTOQA_SECRET_KEY`: modo
  0640, grupo `autoqa`. Nunca lo pegues en logs ni lo versiones. Esa clave
  descifra credenciales de los entornos de los clientes; si se filtra, hay que
  rotarla en el API y aquí a la vez (procedimiento en [DEPLOY.md](DEPLOY.md)).
- El worker corre como usuario no privilegiado con capacidades vacías y
  `ProtectSystem=strict`.
- **Chromium corre sin sandbox**, a propósito, y visita sitios que no
  controlamos. Es el riesgo abierto más grande de esta máquina: un escape del
  navegador llega directo al usuario `autoqa`, y de ahí a `DATABASE_URL` y a
  `AUTOQA_SECRET_KEY`. Lo que lo acota es que el VPS esté dedicado a esto —
  nada más corriendo en él, ningún otro dato — más la unidad systemd. No
  instales aquí la API, ni la base, ni nada que no sea el worker.
- La red de salida no está filtrada por el firewall del VPS: el worker podría
  alcanzar hosts internos de la nube del proveedor. `url-guard` ya bloquea
  rangos privados y metadatos cloud, pero vale la pena añadir reglas de
  salida con `ufw` o nftables si el proveedor expone una red interna
  compartida.

## Checklist de aceptación

- [ ] `scripts/explorer-preflight.cjs` termina sin ningún `FALLO`, y cada
      `aviso` que quede es una decisión tomada, no un olvido.
- [ ] `systemctl is-enabled autoqa-explorer` → `enabled`.
- [ ] `systemctl is-active autoqa-explorer` → `active (running)`.
- [ ] Encolar una exploración desde la UI → pasa a `COMPLETED` en < 2 min.
- [ ] En la vista de la exploración aparecen páginas con capturas.
- [ ] Encolar una ejecución de escenario sobre un entorno **con sesión
      reusable** → pasa, y el journal no dice `sesión reusable ignorada`.
- [ ] Encolar una prueba de carga → pasa a `COMPLETED`, no se queda en
      `QUEUED`.
- [ ] Encolar una auditoría de performance y una UX → ambas completan.
- [ ] `journalctl -u autoqa-explorer` no muestra errores recurrentes.
