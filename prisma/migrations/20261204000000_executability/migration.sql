-- Segundo eje del analisis documental: si AutoQA sabe ejecutar el requisito.
-- Aditiva y anulable a proposito: null significa "sin juicio", que es lo que
-- corresponde a todo el historico y a los analisis del motor por reglas. No
-- hay backfill ni indices tocados.
CREATE TYPE "Executability" AS ENUM ('AUTOMATABLE', 'MANUAL_ONLY', 'UNSUPPORTED');

ALTER TABLE "RequirementTraceability" ADD COLUMN "executability" "Executability";
ALTER TABLE "RequirementTraceability" ADD COLUMN "executabilityReason" TEXT;
