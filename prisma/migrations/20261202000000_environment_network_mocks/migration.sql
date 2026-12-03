-- Stubs de red por entorno para el arnés Playwright. Lista JSON
-- [{ urlPattern, status, method?, contentType?, body? }] que el runner sanea
-- con readRunMocks e inyecta en el spec para aislar dependencias externas
-- (pasarelas de pago, APIs de terceros) durante los escenarios.
ALTER TABLE "Environment"
  ADD COLUMN "networkMocks" JSONB;
