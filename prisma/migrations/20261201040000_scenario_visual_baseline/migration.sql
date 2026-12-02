-- Baseline visual por (scenarioId, environmentId). Guarda el hash SHA-256 del
-- screenshot a página completa que cada run captura (ver test.afterEach del
-- spec harness). Un run cuyo hash difiere marca "visual-changed" en la
-- evidencia; actualizar el baseline requiere acción manual (se añadirá en una
-- vuelta posterior) para no ocultar regresiones involuntariamente.
CREATE TABLE "ScenarioVisualBaseline" (
  "id"            TEXT NOT NULL PRIMARY KEY,
  "scenarioId"    TEXT NOT NULL,
  "environmentId" TEXT,
  "hash"          CHAR(64) NOT NULL,
  "capturedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScenarioVisualBaseline_scenario_fkey"
    FOREIGN KEY ("scenarioId") REFERENCES "TestScenario"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ScenarioVisualBaseline_environment_fkey"
    FOREIGN KEY ("environmentId") REFERENCES "Environment"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

-- Dos índices únicos parciales porque Postgres no permite UNIQUE sobre NULL
-- directamente: uno cubre los baselines sin entorno y otro los que lo tienen.
CREATE UNIQUE INDEX "ScenarioVisualBaseline_scenario_env_null_key"
  ON "ScenarioVisualBaseline" ("scenarioId") WHERE "environmentId" IS NULL;
CREATE UNIQUE INDEX "ScenarioVisualBaseline_scenario_env_key"
  ON "ScenarioVisualBaseline" ("scenarioId", "environmentId") WHERE "environmentId" IS NOT NULL;
