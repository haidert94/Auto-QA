-- Reglas de axe-core que el proyecto decidió tratar como falso positivo. El
-- agregador accessibility-overview las excluye del ranking para no inflarlo
-- con hallazgos ya revisados. La relación es por project (no por scenario)
-- porque la misma regla suele reaparecer en muchos escenarios.
CREATE TABLE "ProjectAxeIgnore" (
  "id"              TEXT NOT NULL PRIMARY KEY,
  "projectId"       TEXT NOT NULL,
  "ruleId"          TEXT NOT NULL,
  "reason"          TEXT,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdByUserId" TEXT,
  CONSTRAINT "ProjectAxeIgnore_project_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ProjectAxeIgnore_user_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "User"("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ProjectAxeIgnore_project_rule_key"
  ON "ProjectAxeIgnore" ("projectId", "ruleId");
