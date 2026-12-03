-- Marca un escenario cuando el diff semántico de UI detecta pasos afectados
-- entre runs. El QA la limpia con el botón "He revisado" (acknowledge-ui-review).
-- Separada de requirementReviewRequiredAt porque esa es por aclaración de
-- requisito; esta es por cambio de interfaz observado.
ALTER TABLE "TestScenario"
  ADD COLUMN "uiReviewRequiredAt" TIMESTAMP(3),
  ADD COLUMN "uiReviewSteps" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
