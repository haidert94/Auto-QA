# Seguridad de publicación Web con Claude City

Preparación, Seguridad y Publicación trabajan con el mismo commit publicado en GitHub. Esta configuración cubre un candidato Web de AutoQA con NestJS y Next.js. El paquete contiene la compilación y el inventario CycloneDX de dependencias de producción. La instalación de dependencias y la gestión de migraciones en el destino forman parte del despliegue.

## Workflows y jobs

| Etapa | Workflow | Jobs obligatorios para Claude City |
|---|---|---|
| Preparación | `ci.yml` | `Typecheck y build, Pruebas unitarias e integración, Firmar candidato web` |
| Seguridad | `release-security.yml` | `Aprobar evidencia de Seguridad` |
| Publicación | Workflow del proveedor de hosting | Nombre exacto del job que verifica y despliega el paquete |

El CI ejecutado desde Claude City empaqueta la salida compilada, la atesta en un job separado y la publica como artefacto de Actions `release-candidate`. El archivo dentro del artefacto se llama `release-package.tgz`. Seguridad valida la huella del ZIP y la atestación del paquete antes de inspeccionarlo.

Seguridad audita las dependencias de producción con `npm audit` y consulta el catálogo KEV de CISA. Los avisos altos, críticos o explotados que afectan las dependencias bloquean el lanzamiento. CodeQL bloquea resultados de seguridad con puntuación de 7 o superior y hallazgos de seguridad sin clasificación. Ese mismo umbral se aplica desde el workflow de CodeQL en cada push y pull request, junto a un segundo control que rechaza los hallazgos de calidad con nivel error; hasta entonces el umbral solo corría al publicar y el check salía verde hubiera lo que hubiera. El control de calidad vive aparte (`codeql-quality`) para no alterar lo que atestigua la evidencia firmada, cuya política es `claude-city-release/v1`. Gitleaks revisa el código rastreado y el paquete con salida enmascarada. También pasan las pruebas existentes de roles, restricciones de URL y filtro de solicitudes. Estas pruebas cubren controles seleccionados de AutoQA. Una evaluación completa de ASVS exige evidencia adicional.

El informe firmado `release-security-evidence` identifica el repositorio, el commit, el canal, el intento de ejecución, el artefacto y la huella SHA-256 del paquete. Claude City exige que la firma corresponda al workflow de Seguridad elegido y que el informe tenga menos de 24 horas. Una falta de firma, un control omitido, un paquete distinto o un intento posterior de Seguridad dejan el ciclo bloqueado. La misma política se aplica en modo manual y automático.

## Integrar el despliegue

Protege la rama de lanzamiento y exige revisión de los cambios que afectan los workflows y sus verificadores. Configura un entorno de GitHub para producción y reserva allí las credenciales del proveedor. El workflow de despliegue debe declarar en `workflow_dispatch` las siguientes entradas de tipo `string`.

- `approved_sha`, `approved_channel`, `approved_candidate_id`, `approved_candidate_digest`, `approved_candidate_run`.
- `approved_package_sha256`, `approved_evidence_run`, `approved_evidence_sha256`, `approved_security_workflow`.

Protege el job de despliegue con la condición `github.sha == inputs.approved_sha`. En ese job, asigna las entradas a variables de entorno del mismo nombre en mayúsculas y entrega `github.token` como `GH_TOKEN`, con permisos de lectura de Actions y de atestaciones. Ejecuta la verificación después de descargar el código del commit.

```bash
bash scripts/verify-release-package.sh publish "$RUNNER_TEMP/release-package.tgz"
```

El siguiente paso del mismo job entrega ese archivo exacto al proveedor. Conserva el SHA-256 como referencia de auditoría. Las excepciones requieren revisión del responsable de seguridad y un cambio de política revisado, con motivo y vencimiento.

El despliegue actual documentado en Hostinger se construye con cada push a `main`. Para aplicar la aprobación también a producción, sustituye ese disparador por el workflow que verifica y entrega el paquete. La activación requiere acceso al entorno de hosting y confirmar cómo acepta un paquete precompilado. Véase [Despliegue en Hostinger](DEPLOY.md).

Las pruebas del analizador y del informe se ejecutan con `npm.cmd run test:release-security`, sin base de datos. El job `unit-tests` del CI las corre en cada push y pull request a `main`, de modo que una regresión en el gate se detecta antes del lanzamiento y no durante él.
