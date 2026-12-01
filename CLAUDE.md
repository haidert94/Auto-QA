# Proyecto: AutoQA

Registro de aplicaciones web autorizadas y su configuración de QA: onboarding, análisis documental, exploración con Playwright, generación y ejecución de pruebas, y reportes de calidad. Stack: Next.js (web), NestJS (API) y PostgreSQL con Prisma. Desarrollo local en Windows 11 con Node.js 22.13 o posterior.

## Dónde mirar
- Las reglas obligatorias del proyecto están en `AGENTS.md`. Léelo antes de modificar nada.
- Documentación: `README.md` y `docs/` (PRODUCT_VISION, REQUIREMENTS, ARCHITECTURE, QUALITY_MODEL, ROADMAP).
- Código: `apps/api`, `apps/web`, `apps/explorer`. Esquema de base de datos en `prisma/`.

## Reglas
- Sigue `AGENTS.md`: cambios pequeños y verificables, sin afirmar que algo funciona si no se probó.
- No registrar credenciales, tokens ni datos personales en logs, prompts ni Git.

## Comandos (PowerShell)
- `npm.cmd run dev:api` y `npm.cmd run dev:web`: API en 127.0.0.1:3001 y web en 127.0.0.1:3000.
- `npm.cmd run build` y `npm.cmd run db:deploy`: compilar y aplicar migraciones.
