-- Elimina la columna huérfana Project.modulesLayout. La creó la migración
-- 20261125120000_project_modules_layout, cuya feature se revirtió (commit
-- e4affb6) sin deshacer la columna en la BD. Esto reconcilia el drift: la BD
-- vuelve a coincidir con schema.prisma, que ya no declara el campo. La columna
-- no participa en QA y está sin uso desde el revert.
ALTER TABLE "Project"
  DROP COLUMN IF EXISTS "modulesLayout";
