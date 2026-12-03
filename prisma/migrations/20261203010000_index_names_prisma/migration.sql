-- Alinea cuatro nombres de índice con los que Prisma deriva de schema.prisma.
-- Las columnas ya eran las correctas; solo divergía el nombre, escrito a mano
-- en las migraciones originales. Mientras divergiera, `prisma migrate dev`
-- los veía como sobrantes y proponía borrarlos para crear los suyos, de modo
-- que cualquiera que generase la siguiente migración se encontraba un diff
-- que no venía de su cambio. RENAME no reconstruye el índice.
ALTER INDEX "DataFixture_scenario_idx"
  RENAME TO "DataFixture_scenarioId_idx";
ALTER INDEX "DataFixture_project_name_key"
  RENAME TO "DataFixture_projectId_name_key";
ALTER INDEX "ProjectAxeIgnore_project_rule_key"
  RENAME TO "ProjectAxeIgnore_projectId_ruleId_key";
ALTER INDEX "ScenarioSemanticSnapshot_scenario_env_idx"
  RENAME TO "ScenarioSemanticSnapshot_scenarioId_environmentId_capturedA_idx";

-- Los dos únicos parciales de ScenarioVisualBaseline NO se renombran ni se
-- declaran: Prisma no sabe expresar la cláusula WHERE, así que no hay nombre
-- "correcto" al que alinearlos. Se quedan fuera del schema a propósito y
-- apps/api/test/schema-indexes.test.cjs vigila que sigan existiendo.
