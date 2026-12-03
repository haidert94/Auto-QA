-- Fábrica de datos de prueba declarativa. Un DataFixture describe una
-- secuencia de llamadas HTTP contra el entorno autorizado que regeneran
-- los datos necesarios para un flujo (reset usuario, semillar catálogo,
-- etc.). El provisioner valida cada URL contra el url-guard del entorno
-- y nunca sale del alcance declarado. Hoy se dispara manualmente; en
-- adelante el runner podrá llamarlo antes de un reintento con la
-- estrategia regenerate-data.
CREATE TABLE "DataFixture" (
  "id"            TEXT NOT NULL PRIMARY KEY,
  "projectId"     TEXT NOT NULL,
  "environmentId" TEXT,
  "scenarioId"    TEXT,
  "name"          TEXT NOT NULL,
  "description"   TEXT,
  "steps"         JSONB NOT NULL DEFAULT '[]'::jsonb,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataFixture_project_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "DataFixture_environment_fkey"
    FOREIGN KEY ("environmentId") REFERENCES "Environment"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "DataFixture_scenario_fkey"
    FOREIGN KEY ("scenarioId") REFERENCES "TestScenario"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "DataFixture_project_name_key"
  ON "DataFixture" ("projectId", "name");
CREATE INDEX "DataFixture_scenario_idx"
  ON "DataFixture" ("scenarioId");
