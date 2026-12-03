-- Índices sobre claves foráneas que Postgres no indexa por sí mismo. Sin ellos,
-- borrar el entorno (o el usuario) padre fuerza un seq scan + lock sobre estas
-- tablas al resolver ON DELETE SET NULL. Columnas nullable con FK SET NULL.
CREATE INDEX "DataFixture_environmentId_idx" ON "DataFixture"("environmentId");
CREATE INDEX "ProjectAxeIgnore_createdByUserId_idx" ON "ProjectAxeIgnore"("createdByUserId");
CREATE INDEX "ScenarioVisualBaseline_environmentId_idx" ON "ScenarioVisualBaseline"("environmentId");
CREATE INDEX "ScenarioSemanticSnapshot_environmentId_idx" ON "ScenarioSemanticSnapshot"("environmentId");
