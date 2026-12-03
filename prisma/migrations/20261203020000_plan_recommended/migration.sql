-- El plan destacado de la página de precios pasa a ser un dato del catálogo.
--
-- Antes vivía como literal en apps/web/app/_comercial/plan-comparison.tsx, que
-- comparaba plan.code con 'pro'. La migración 20261116000016_seed_plans_v2
-- retiró ese código y sembró essentials/professional/business/enterprise, así
-- que la comparación dejó de casar con ningún plan: ninguna tarjeta recibía el
-- borde destacado y, peor, ningún botón recibía la clase 'primary', de modo
-- que la página de precios se quedó sin llamada a la acción principal. Nada
-- falló: simplemente dejó de verse. Con la bandera en la tabla, cambiar de
-- plan destacado es un UPDATE y no un despliegue.
ALTER TABLE "Plan" ADD COLUMN "recommended" BOOLEAN NOT NULL DEFAULT false;

-- Se destaca el plan intermedio del catálogo vigente. Si el criterio comercial
-- cambia, basta mover la bandera: un solo plan debe tenerla.
UPDATE "Plan" SET "recommended" = true WHERE "code" = 'professional';
