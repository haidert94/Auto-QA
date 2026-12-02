-- Columna temporal real en TestResult. Las "ventanas recientes" (flakiness,
-- tasa de fallo del release gate, score de riesgo, deuda de accesibilidad y
-- métricas) ordenaban por `id` (UUID v4, aleatorio), no por tiempo, tomando una
-- muestra arbitraria en lugar de los resultados realmente recientes.
--
-- Las filas existentes se rellenan con CURRENT_TIMESTAMP (su orden histórico
-- relativo se pierde, pero a partir de aquí la ventana es cronológica). Columna
-- aditiva con default: segura sobre datos existentes.
ALTER TABLE "TestResult"
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "TestResult_scenarioId_createdAt_idx" ON "TestResult"("scenarioId", "createdAt");
