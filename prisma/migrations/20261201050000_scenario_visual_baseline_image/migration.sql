-- Clave opaca al blob del baseline visual en el ScreenshotStorage (S3 o
-- almacenamiento local, mismo que screenshots por paso). Permite que el
-- modal muestre el baseline y el run actual lado a lado en vez de comparar
-- solo hashes. Opcional: baselines antiguos se quedan sin imagen hasta el
-- próximo run que los repueble.
ALTER TABLE "ScenarioVisualBaseline"
  ADD COLUMN "imageKey" TEXT;
