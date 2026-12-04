#!/usr/bin/env node
'use strict';

// Rotación de AUTOQA_SECRET_KEY: recifra los blobs de Environment con una clave
// nueva. Es el script que docs/DEPLOY.md daba por pendiente.
//
// Campos que recifra (los dos únicos cifrados con esta clave, ver
// prisma/schema.prisma): Environment.credentialCipher y
// Environment.storageStateCipher.
//
// POR QUÉ ES REANUDABLE, que es la decisión de diseño que importa:
// si el script muere a mitad, unas filas quedan con la clave nueva y otras con
// la vieja. Un script que solo supiera descifrar con la vieja dejaría la base
// en un estado del que no se sale sin trabajo manual. Así que para cada blob
// prueba la vieja y, si falla, prueba la nueva: si la nueva funciona, esa fila
// ya estaba rotada y se salta. Se puede volver a correr tantas veces como haga
// falta, y correrlo dos veces seguidas no cifra dos veces.
//
// Qué NO hace, a propósito:
//   - No escribe nada sin --apply. Por defecto es un ensayo.
//   - No imprime ni un byte de material de clave, de contraseña ni de sesión.
//   - No toca AUTOQA_SECRET_KEY en el entorno: cambiarla es el paso que haces
//     tú después, con el despliegue, y hasta ese momento la base ya recifrada
//     NO se puede leer con la clave vieja. Lee el orden de pasos de abajo.
//
// ORDEN DE PASOS (importa: en medio hay una ventana de indisponibilidad)
//   1. node scripts/rotate-secret-key.cjs              → ensayo, no escribe
//   2. Para la API y el worker. Desde aquí y hasta el paso 5, guardar o usar
//      credenciales falla; es la ventana. En un proyecto pequeño son segundos.
//   3. node scripts/rotate-secret-key.cjs --apply
//   4. Reemplaza AUTOQA_SECRET_KEY por la nueva en hPanel y en
//      /etc/autoqa/explorer.env del worker. Las DOS a la vez: si quedan
//      distintas, el worker corre los escenarios sin sesión y las pruebas
//      fallan como si la app del cliente estuviera rota.
//   5. Rebuild y arranca. Comprueba con scripts/explorer-preflight.cjs.
//
// Uso:
//   AUTOQA_SECRET_KEY=<vieja> AUTOQA_SECRET_KEY_NEW=<nueva> \
//     node scripts/rotate-secret-key.cjs [--apply] [--batch 50]
//
// DATABASE_URL sale del entorno, como en el resto del proyecto. Comprueba a
// qué base apunta ANTES de usar --apply: el script la nombra sin credenciales
// y pide confirmación escrita.

const { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } = require('node:crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

// --- Núcleo puro -------------------------------------------------------------

/** Acepta los mismos dos formatos que SecretCipher: 64 hex o 32 bytes base64. */
function parseKey(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, 'hex');
  const decoded = Buffer.from(value, 'base64');
  return decoded.length === 32 ? decoded : null;
}

function decryptWith(key, blob) {
  const buffer = Buffer.from(String(blob), 'base64');
  if (buffer.length < IV_LENGTH + TAG_LENGTH) throw new Error('formato inválido');
  const decipher = createDecipheriv(ALGORITHM, key,
    buffer.subarray(0, IV_LENGTH));
  decipher.setAuthTag(buffer.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
  return Buffer.concat([
    decipher.update(buffer.subarray(IV_LENGTH + TAG_LENGTH)),
    decipher.final(),
  ]).toString('utf8');
}

function encryptWith(key, plaintext) {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

/**
 * Decide qué hacer con UN blob. Nunca devuelve el texto en claro: solo el
 * veredicto y, si toca, el blob nuevo.
 *
 * @returns {{action:'rotar'|'ya-rotado'|'ilegible', cipher?:string, detail?:string}}
 */
function rotateBlob(blob, oldKey, newKey) {
  if (blob === null || blob === undefined || blob === '') return { action: 'ya-rotado', detail: 'vacío' };

  let plaintext = null;
  try {
    plaintext = decryptWith(oldKey, blob);
  } catch {
    // No abre con la vieja. Si abre con la nueva, esta fila ya está rotada
    // (corrida anterior interrumpida). Si no abre con ninguna, está perdida.
    try {
      decryptWith(newKey, blob);
      return { action: 'ya-rotado', detail: 'abre con la clave nueva' };
    } catch {
      return { action: 'ilegible', detail: 'no abre con ninguna de las dos claves' };
    }
  }

  const cipher = encryptWith(newKey, plaintext);
  // Verificación de ida y vuelta antes de escribir. Si esto falla, el blob
  // nuevo no sirve y escribirlo destruiría el dato.
  let check;
  try {
    check = decryptWith(newKey, cipher);
  } catch (err) {
    return { action: 'ilegible', detail: 'el blob recifrado no se pudo releer: ' + err.message };
  }
  const a = Buffer.from(check, 'utf8');
  const b = Buffer.from(plaintext, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { action: 'ilegible', detail: 'el blob recifrado no coincide con el original' };
  }
  return { action: 'rotar', cipher };
}

/**
 * Recorre las filas y devuelve el plan. Puro: recibe las filas, no consulta.
 * @param {Array<{id:string, projectId?:string, credentialCipher:string|null, storageStateCipher:string|null}>} rows
 */
function planRotation(rows, oldKey, newKey) {
  const updates = [];
  const problemas = [];
  const totals = { filas: rows.length, rotar: 0, yaRotados: 0, ilegibles: 0 };

  for (const row of rows) {
    const data = {};
    for (const field of ['credentialCipher', 'storageStateCipher']) {
      const outcome = rotateBlob(row[field], oldKey, newKey);
      if (outcome.action === 'rotar') {
        data[field] = outcome.cipher;
        totals.rotar += 1;
      } else if (outcome.action === 'ilegible') {
        totals.ilegibles += 1;
        problemas.push({ id: row.id, field, detail: outcome.detail });
      } else if (outcome.detail !== 'vacío') {
        totals.yaRotados += 1;
      }
    }
    if (Object.keys(data).length) updates.push({ id: row.id, data });
  }
  return { updates, problemas, totals };
}

/** Oculta credenciales de la URL de la base para poder nombrarla en pantalla. */
function describeDatabase(url) {
  if (!url) return '(DATABASE_URL sin definir)';
  try {
    const parsed = new URL(url);
    const db = parsed.pathname.replace(/^\//, '') || '(sin nombre)';
    return `${parsed.protocol}//${parsed.hostname}/${db}`;
  } catch {
    return '(DATABASE_URL con formato no reconocible)';
  }
}

function parseArgs(argv) {
  const args = { apply: false, batch: 50, yes: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') args.apply = true;
    else if (argv[i] === '--yes') args.yes = true;
    else if (argv[i] === '--batch') {
      // Explícito en vez de caer al default en silencio: un --batch mal escrito
      // cambiaría el tamaño de la transacción sin avisar.
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1) {
        throw new Error('--batch necesita un entero mayor o igual que 1.');
      }
      args.batch = value;
    }
    else throw new Error(`Argumento no reconocido: ${argv[i]}`);
  }
  return args;
}

// --- Ejecución ---------------------------------------------------------------

async function confirm(question) {
  if (!process.stdin.isTTY) {
    throw new Error('--apply necesita una terminal interactiva para confirmar, o --yes si ya sabes lo que haces.');
  }
  const readline = require('node:readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise(resolve => rl.question(question, resolve));
  rl.close();
  return answer.trim();
}

async function main(argv) {
  const args = parseArgs(argv);

  const oldKey = parseKey(process.env.AUTOQA_SECRET_KEY);
  const newKey = parseKey(process.env.AUTOQA_SECRET_KEY_NEW);
  if (!oldKey) throw new Error('AUTOQA_SECRET_KEY no está o no son 64 hex ni 32 bytes en base64.');
  if (!newKey) throw new Error('AUTOQA_SECRET_KEY_NEW no está o no son 64 hex ni 32 bytes en base64.');
  if (oldKey.length === newKey.length && timingSafeEqual(oldKey, newKey)) {
    throw new Error('La clave nueva es igual a la vieja. No hay nada que rotar.');
  }

  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  const dbLabel = describeDatabase(process.env.DATABASE_URL);

  try {
    const rows = await prisma.environment.findMany({
      where: { OR: [{ NOT: { credentialCipher: null } }, { NOT: { storageStateCipher: null } }] },
      select: { id: true, projectId: true, credentialCipher: true, storageStateCipher: true },
      orderBy: { id: 'asc' },
    });

    const { updates, problemas, totals } = planRotation(rows, oldKey, newKey);

    console.log('════════ Rotación de AUTOQA_SECRET_KEY ════════');
    console.log(`base: ${dbLabel}`);
    console.log(`modo: ${args.apply ? 'APLICAR (escribe)' : 'ENSAYO (no escribe nada)'}`);
    console.log('');
    console.log(`entornos con algún blob: ${totals.filas}`);
    console.log(`blobs a recifrar:        ${totals.rotar}`);
    console.log(`blobs ya rotados:        ${totals.yaRotados}`);
    console.log(`blobs ilegibles:         ${totals.ilegibles}`);
    console.log('');

    if (problemas.length) {
      console.log('ILEGIBLES — no abren con ninguna de las dos claves:');
      for (const p of problemas) console.log(`  · entorno ${p.id} · ${p.field} · ${p.detail}`);
      console.log('');
      console.log('Esos blobs se quedan como están; el script no los borra. Suele significar');
      console.log('que se cifraron con una clave anterior ya perdida. Según docs/DEPLOY.md no');
      console.log('hay recuperación: el cliente tendrá que volver a capturar esa credencial o');
      console.log('a subir esa sesión. La API ya lo trata como "hasCredentials: false".');
      console.log('');
    }

    if (totals.rotar === 0) {
      console.log('Nada que hacer.');
      return { totals, applied: 0 };
    }

    if (!args.apply) {
      console.log('Ensayo terminado. Para escribir: vuelve a correrlo con --apply,');
      console.log('con la API y el worker PARADOS (ver el orden de pasos en la cabecera).');
      return { totals, applied: 0 };
    }

    if (!args.yes) {
      const answer = await confirm(
        `Vas a reescribir ${totals.rotar} blobs en ${dbLabel}.\n` +
        'Esto deja esos datos ilegibles con la clave vieja. Escribe "rotar" para seguir: ');
      if (answer !== 'rotar') {
        console.log('Cancelado. No se escribió nada.');
        return { totals, applied: 0 };
      }
    }

    // Por lotes y en transacción: si un lote falla, ese lote no se escribe a
    // medias. Los lotes anteriores quedan rotados, y por eso el script es
    // reanudable: basta volver a correrlo.
    let applied = 0;
    for (let i = 0; i < updates.length; i += args.batch) {
      const batch = updates.slice(i, i + args.batch);
      await prisma.$transaction(batch.map(u =>
        prisma.environment.update({ where: { id: u.id }, data: u.data })));
      applied += batch.length;
      console.log(`  escritos ${applied}/${updates.length} entornos`);
    }

    console.log('');
    console.log(`Listo: ${applied} entornos recifrados.`);
    console.log('AHORA reemplaza AUTOQA_SECRET_KEY por la nueva en hPanel Y en');
    console.log('/etc/autoqa/explorer.env del worker, y haz rebuild. Hasta que lo hagas,');
    console.log('la API no puede leer estos datos.');
    return { totals, applied };
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(err => {
    console.error('ERROR:', err.message);
    process.exit(1);
  });
}

module.exports = { parseKey, rotateBlob, planRotation, describeDatabase, parseArgs, encryptWith, decryptWith };
