-- Snapshot semántico de UI por (scenarioId, environmentId). Guarda el árbol
-- normalizado (ver apps/api/src/runs/semantic-diff.ts) y el diff contra el
-- anterior del mismo par, junto a los pasos marcados como afectados. La
-- captura real desde Playwright aún no la hace el runner; cuando llegue, su
-- hook persistirá filas aquí y las comparará contra la última fila previa.
CREATE TABLE "ScenarioSemanticSnapshot" (
  "id"             TEXT        NOT NULL PRIMARY KEY,
  "scenarioId"     TEXT        NOT NULL,
  "environmentId"  TEXT,
  "capturedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "snapshot"       JSONB       NOT NULL,
  "diff"           JSONB,
  "affectedSteps"  INTEGER[]   NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "diffScore"      DOUBLE PRECISION,
  CONSTRAINT "ScenarioSemanticSnapshot_scenario_fkey"
    FOREIGN KEY ("scenarioId") REFERENCES "TestScenario"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ScenarioSemanticSnapshot_environment_fkey"
    FOREIGN KEY ("environmentId") REFERENCES "Environment"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "ScenarioSemanticSnapshot_scenario_env_idx"
  ON "ScenarioSemanticSnapshot" ("scenarioId", "environmentId", "capturedAt");
