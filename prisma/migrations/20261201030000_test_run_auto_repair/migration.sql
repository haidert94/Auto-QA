-- Reintento automático guiado por diagnosis. Cuando la UI pulsa "Reintentar
-- con estrategia" en el modal de evidencia, la API crea un nuevo TestRun para
-- el mismo escenario y entorno con autoRepair=true. El Explorer lo lee al
-- reclamar y activa AUTOQA_AUTO_RETRY solo para ese run, sin tocar el flag
-- global del worker. Default false conserva el comportamiento anterior.
ALTER TABLE "TestRun"
  ADD COLUMN "autoRepair" BOOLEAN NOT NULL DEFAULT FALSE;
