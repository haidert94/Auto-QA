-- Diagnóstico determinista por TestResult. Lo escribe el Explorer al cerrar
-- un resultado FAILED/BLOCKED (apps/explorer/src/execution-runner.ts), leyendo
-- el motor de apps/api/src/runs/failure-diagnosis.ts. Convive con `evidence`:
-- evidence es qué pasó (trace, video, screenshots); diagnosis es por qué pasó
-- (product/test/environment/data/infra/unknown) con confianza y señales.
--
-- Campo opcional: los resultados históricos quedan en NULL hasta que se
-- re-procesen o lleguen diagnósticos nuevos. No se inventa categoría.
ALTER TABLE "TestResult"
  ADD COLUMN "diagnosis" JSONB;
