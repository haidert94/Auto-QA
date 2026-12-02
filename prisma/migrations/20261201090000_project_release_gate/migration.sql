-- Umbrales por proyecto para que el CI decida si corta un merge. Una sola
-- fila por proyecto; un PUT la crea o actualiza. Todos los umbrales son
-- opcionales: un NULL significa "no se evalúa".
CREATE TABLE "ProjectReleaseGate" (
  "projectId"               TEXT NOT NULL PRIMARY KEY,
  "minIpa"                  INTEGER,
  "minIcsp"                 INTEGER,
  "maxQuarantinedScenarios" INTEGER,
  "maxFailureRate"          DOUBLE PRECISION,
  "maxCriticalAxe"          INTEGER,
  "updatedAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectReleaseGate_project_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);
