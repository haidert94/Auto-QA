-- Índices sobre claves foráneas de caminos calientes. Postgres no indexa las
-- FK por sí mismo; 20261201120000_fk_indexes ya cubrió las columnas nullable
-- con ON DELETE SET NULL. Estas tres se quedaron fuera.
--
-- TestResult.runId: el detalle de una ejecución carga sus resultados por esta
-- columna (include results en runs.service) y la FK es ON DELETE CASCADE, así
-- que borrar un TestRun también recorre la tabla entera sin el índice. La
-- tabla ya tenía (scenarioId, createdAt), que no sirve para filtrar por run.
CREATE INDEX "TestResult_runId_idx" ON "TestResult"("runId");

-- Environment.projectId y Requirement.projectId: toda lectura y toda
-- validación de pertenencia las acota al proyecto, y ambas tablas crecen con
-- el conjunto de organizaciones, no con el tamaño de una sola.
CREATE INDEX "Environment_projectId_idx" ON "Environment"("projectId");
CREATE INDEX "Requirement_projectId_idx" ON "Requirement"("projectId");
