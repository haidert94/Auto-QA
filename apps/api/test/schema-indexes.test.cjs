// Guarda contra la única deriva que Prisma no puede resolver por sí misma.
//
// ScenarioVisualBaseline garantiza un baseline por (escenario, entorno) con
// dos índices únicos PARCIALES, porque PostgreSQL considera distintos los
// NULL y un UNIQUE normal dejaría colar varios baselines sin entorno para el
// mismo escenario. Prisma no sabe expresar la cláusula WHERE en
// schema.prisma, así que esos dos índices no están declarados y
// `prisma migrate dev` los ve como sobrantes: genera un DROP para ambos.
//
// Si alguien acepta ese diff, la base deja de impedir baselines duplicados y
// nada más lo nota, porque el código nunca comprueba la unicidad por su
// cuenta. Esta prueba sí lo nota.

const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const database = process.env.AUTOQA_TEST_DATABASE_URL;
if (!database) throw new Error('Configura AUTOQA_TEST_DATABASE_URL con una base PostgreSQL de pruebas migrada.');

let db;

before(() => {
  process.env.DATABASE_URL = database;
  db = new PrismaClient();
});

after(async () => {
  await db?.$disconnect();
});

async function indexDefinition(name) {
  const rows = await db.$queryRaw`SELECT indexdef FROM pg_indexes WHERE indexname = ${name}`;
  return rows[0]?.indexdef ?? null;
}

test('sobrevive el unique parcial de los baselines sin entorno', async () => {
  const definition = await indexDefinition('ScenarioVisualBaseline_scenario_env_null_key');
  assert.ok(definition, 'el índice no existe: ¿lo borró una migración generada por Prisma?');
  assert.match(definition, /CREATE UNIQUE INDEX/);
  assert.match(definition, /"environmentId" IS NULL/);
});

test('sobrevive el unique parcial de los baselines con entorno', async () => {
  const definition = await indexDefinition('ScenarioVisualBaseline_scenario_env_key');
  assert.ok(definition, 'el índice no existe: ¿lo borró una migración generada por Prisma?');
  assert.match(definition, /CREATE UNIQUE INDEX/);
  assert.match(definition, /"environmentId" IS NOT NULL/);
});
