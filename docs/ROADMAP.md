# Roadmap incremental para Codex
0. Auditar starter: instalar, compilar, validar Prisma y endpoints, añadir tests básicos. No declarar éxito sin ejecución.
1. Onboarding completo: URL, entorno, autorización, alcance, modos de acceso, roles declarados, prioridades, restricciones y borradores. Criterios: validación backend, persistencia, endpoints y pruebas.
2. Seguridad base: autenticación, organizaciones/tenants, permisos, auditoría y protección de datos.
3. Documentos: subida controlada, almacenamiento, parsing, requisitos, criterios, ambigüedades y preguntas.
4. IPA: cálculo explicable, evidencia, bloqueos, historial de evaluaciones.
5. Exploración Playwright: workers aislados, allowlists, protección SSRF, límites y modo lectura.
6. Escenarios y ejecución: generación Playwright TypeScript, aserciones, almacenamiento, colas, resultados y traces.
7. ICSP: cobertura real, estabilidad, trazabilidad, reportes y exportación.
8. Optimización: tests persistentes, diff, caché, enrutamiento IA híbrida, presupuestos internos.
9. Comercial: facturación, planes y cuotas de capacidad, despliegue seguro, monitoreo.

La entrega local disponible incluye onboarding, documentación e IPA. La clave documental protege la API local mientras se desarrolla la seguridad por usuario y tenant.

## Definición de terminado por entrega
Código revisable; migración reproducible; pruebas automatizadas relevantes; controles de seguridad para el alcance; documentación y comandos de ejecución; limitaciones explícitas.

## Loop de autoreparación y observabilidad
Capas construidas sobre el runner Playwright:
1. **Diagnóstico determinista** de fallos en categorías `product | test | environment | data | infra | unknown` con confianza y señales (ver `apps/api/src/runs/failure-diagnosis.ts`).
2. **Flakiness tracker** con estados ACTIVE / QUARANTINED / RECOVERING y bloqueo opt-in en suites.
3. **Repair registry** con estrategias por categoría (`retry-with-longer-timeout`, `retry-with-backoff`, `retry-once-fresh-worker`, `dismiss-dialogs-and-retry`, `regenerate-data`). Hoy opera en modo **recomendación**: marca `automatable=false` y la auto-reparación queda **apagada** aunque se fije `AUTOQA_AUTO_RETRY`. No se habilitará la ejecución en caliente hasta medir el enmascaramiento (ver "Estado honesto").
4. **Diff semántico de UI** (árbol de accesibilidad) por (scenario, environment) con marca `uiReviewRequiredAt` y botón de reconocimiento.
5. **Visual regression** con baseline por par (hash SHA-256 + imagen en storage) y aprobación manual con comparación lado a lado.
6. **Auditoría axe-core** opcional (`@axe-core/playwright`) con panel de deuda técnica y reglas ignorables.
7. **Fábrica de datos declarativa** (`DataFixture`) con provisioner que respeta el url-guard; el runner la invoca antes de `regenerate-data`.
8. **Riesgo por módulo** y **PR impact** por `caseCode` y `affectedSteps` para que el CI corra solo los escenarios impactados.
9. **Release gate** por umbrales (IPA, ICSP, cuarentena, tasa de fallo, axe críticos) con endpoint JSON para el CI.
10. **Observabilidad** del propio loop: diagnósticos por categoría, tasa de recovery por retry, estrategias dominantes, counts de flakiness.

## Estado honesto: hecho / pendiente / bloqueado
Separación de estados según `AGENTS.md` (no se declara éxito sin ejecución sobre datos reales).

### Hecho (existe en código, rama `feat/calidad-reportes-datafixtures`)
- Diagnóstico determinista de fallos; tracker de flakiness con estados ACTIVE / QUARANTINED / RECOVERING y cuarentena; repair registry en modo recomendación (`automatable=false`; auto-reparación apagada tras `AUTOQA_AUTO_RETRY`).
- Snapshots semánticos de UI y baselines visuales con aprobación manual.
- Panel de reportes: auto-reparación, riesgo, accesibilidad (axe), métricas, release gate, grafo de trabajo y export CSV.
- `data-fixtures` con provisión segura (guard async anti-SSRF); invocado antes de `regenerate-data`.
- UI web + route handlers de proxy.
- Esquema y migraciones aplicadas a la BD de prueba (Neon): `TestResult.createdAt` e índices FK.
- Harness de medición en `scripts/medicion/`: Exp 1 (generación/emisión y el runner L2/L3), Exp 2 (diagnóstico/flakiness), Exp 3 (reparación).

### Pendiente
- Medir con **datos reales**: los motores solo se han corrido sobre seeds de 6-8 casos; nada está validado todavía.
- Decisiones abiertas: granularidad de flakiness por entorno/navegador; si los reportes deben requerir capability de plan.

### Bloqueado (requiere medición antes de avanzar)
- **Bloqueo principal:** correr Exp 1 L3 (specs generados que atrapan bugs sembrados, sin edición humana) sobre una app objetivo con ≥30 flujos. El runner ya está (`npm.cmd run medicion:l3`); lo que falta es la app objetivo, con código modificable para sembrar un defecto por flujo, y una API key de IA para el pipeline de generación.
- No encender `AUTOQA_AUTO_RETRY` hasta medir el enmascaramiento (que una reparación no ponga en verde un bug real).
