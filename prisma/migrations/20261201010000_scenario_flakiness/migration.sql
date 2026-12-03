-- Agregado de inestabilidad por escenario. Lo escribe el Explorer al cerrar
-- cada TestResult (apps/explorer/src/execution-runner.ts) a partir de las
-- últimas N ejecuciones persistidas en TestResult. Mantener el histórico vive
-- en TestResult; aquí solo guardamos el estado derivado.
--
-- state = ACTIVE | QUARANTINED | RECOVERING. La cuarentena no bloquea aún al
-- runner (consumo real en una entrega posterior); por ahora la expone a la
-- UI y a las suites automáticas que quieran filtrarla.
CREATE TABLE "ScenarioFlakiness" (
  "scenarioId"              TEXT NOT NULL PRIMARY KEY,
  "state"                   TEXT NOT NULL DEFAULT 'ACTIVE',
  "score"                   DOUBLE PRECISION NOT NULL DEFAULT 0,
  "flips"                   INTEGER NOT NULL DEFAULT 0,
  "consecutivePasses"       INTEGER NOT NULL DEFAULT 0,
  "windowSize"              INTEGER NOT NULL DEFAULT 0,
  "lastResultStatus"        TEXT,
  "lastDiagnosisCategory"   TEXT,
  "updatedAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "quarantinedAt"           TIMESTAMP(3),
  "promotedAt"              TIMESTAMP(3),
  CONSTRAINT "ScenarioFlakiness_scenario_fkey"
    FOREIGN KEY ("scenarioId") REFERENCES "TestScenario"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ScenarioFlakiness_state_idx" ON "ScenarioFlakiness" ("state");
