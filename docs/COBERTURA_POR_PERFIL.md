# Cobertura por perfil de automatizador

Snapshot al 2026-12-02. Estima cuánto del trabajo de un automatizador QA cubre AutoQA hoy
y qué falta por nivel. Son estimaciones de **capacidad instalada** (código presente y con
tests unitarios verdes), no de **capacidad demostrada**: a esta fecha no se ha corrido un
escenario end-to-end real con navegador contra un sitio, lo que mantiene todos los
porcentajes como potenciales hasta esa verificación.

Las capacidades referidas (diagnóstico, flakiness, reparación, diff semántico, visual,
accesibilidad, fábrica de datos, riesgo, PR impact, release gate y observabilidad) están en
[REQUIREMENTS.md](REQUIREMENTS.md#autoreparación-y-observabilidad) (RF-19 a RF-28).

## Junior — hoy ~85-90%. Para ~100%
Casi todo lo ejecutor está. Lo que impide cerrar:
1. **Verificación e2e real**: nunca se corrió un escenario con Chromium contra un sitio. Hasta que eso pase, el "junior digital" es teórico, no probado.
2. **Dependencia sin instalar**: `@axe-core/playwright` está declarada pero no instalada; la auditoría de accesibilidad no corre hasta `npm install`.
3. **Flags apagados**: el auto-retry (`AUTOQA_AUTO_RETRY=1`) no está encendido por defecto; sin él, el loop solo recomienda, no repara.

## Semi-senior — hoy ~55-65%. Para subir
1. **Pruebas de API / contratos** — es el hueco grande que queda. No hay validación OpenAPI contra respuestas reales, ni chaining de requests, ni mocking de dependencias. Un semi pasa mucho tiempo aquí.
2. **Datos de prueba con dependencias** — la fábrica (`DataFixture`) ejecuta pasos HTTP planos; no resuelve orden topológico (crear usuario → crear orden → verificar) ni reserva/libera datos entre runs concurrentes.
3. **Mobile nativo (Appium/BrowserStack App)** — hoy solo mobile emulado en navegador.
4. **Editor visual de fixtures y de escenarios por pasos** — hoy el JSON se edita a mano.

## Senior — hoy ~25-30%. Para subir (y es techo bajo por diseño)
1. **Estrategia derivable real** — el ranking de riesgo es heurístico (pesos fijos). Un senior pondera por contexto de negocio, no por fórmula.
2. **Facilitación con PO/negocio** — ningún agente lee criterios de aceptación en conversación y propone cobertura. Es lo único que mordería de verdad el rol, y no existe.
3. **Decisiones de release** — el release gate ya da el veredicto mecánico (pass/fail), pero el juicio de "esto se va igual con riesgo aceptado" sigue siendo humano.
4. **Mentoría, arquitectura de framework, negociación de alcance** — no automatizable; no cuenta.
