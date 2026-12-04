import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, NotFound, NoSuchKey,
  PutObjectCommand, S3Client, S3ServiceException,
} from '@aws-sdk/client-s3';
import { Injectable, Logger } from '@nestjs/common';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  createS3ClientFromConfig, KEY_PATTERN, readS3Config, type S3Config,
} from '../exploration/s3-config';

export const DOCUMENT_STORAGE = Symbol('DOCUMENT_STORAGE');

export interface DocumentStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

@Injectable()
export class LocalDocumentStorage implements DocumentStorage {
  private readonly root = resolve(process.env.AUTOQA_DOCUMENTS_DIR || join(__dirname, '../../../../.autoqa/documents'));

  constructor() {
    const web = resolve(__dirname, '../../../../apps/web');
    const insideWeb = relative(web, this.root);
    if (!insideWeb || (!insideWeb.startsWith('..' + sep) && insideWeb !== '..' && !isAbsolute(insideWeb))) {
      throw new Error('El almacenamiento de documentos debe quedar fuera de la aplicación web.');
    }
  }

  private path(key: string) {
    if (!/^[0-9a-f]{32}$/.test(key)) throw new Error('Clave de almacenamiento no válida.');
    return join(this.root, key);
  }

  async put(key: string, data: Buffer) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const path = this.path(key);
    try {
      await writeFile(path, data, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await this.remove(key).catch(() => undefined);
      throw error;
    }
  }

  // async a propósito: `this.path` lanza con una clave inválida y, sin async,
  // lo hacía de forma síncrona, así que un `storage.get(k).catch(...)` no lo
  // atrapaba. El adaptador S3 siempre rechaza la promesa; los dos backends
  // tienen que comportarse igual para ser intercambiables.
  async get(key: string) {
    return readFile(this.path(key));
  }

  async remove(key: string) {
    try {
      await unlink(this.path(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

// Los documentos viven bajo su propio espacio dentro del bucket. Comparten
// formato de clave (32 hex) con las capturas de exploración, así que sin este
// segmento un documento y una captura podrían apuntar al mismo objeto si se
// reutiliza el bucket. Las capturas conservan su disposición original: aquí
// solo se añade un espacio nuevo, no se mueve nada de lo ya almacenado.
export const DOCUMENT_NAMESPACE = 'documents/';

export function isDocumentsS3Enabled(): boolean {
  return (process.env.AUTOQA_DOCUMENTS_BACKEND ?? 'local').toLowerCase() === 's3';
}

export function resolveDocumentObjectKey(config: Pick<S3Config, 'prefix'>, key: string): string | null {
  if (!KEY_PATTERN.test(key)) return null;
  return config.prefix + DOCUMENT_NAMESPACE + key;
}

function isMissing(error: unknown): boolean {
  if (error instanceof NoSuchKey || error instanceof NotFound) return true;
  return error instanceof S3ServiceException && error.$metadata?.httpStatusCode === 404;
}

// Equivalente S3 de LocalDocumentStorage. Mantiene su contrato: `get` lanza si
// el objeto no está (los llamadores ya hacen .catch), `remove` es idempotente
// y `put` se niega a sobrescribir una clave existente.
export class S3DocumentStorage implements DocumentStorage {
  private readonly logger = new Logger(S3DocumentStorage.name);

  constructor(private readonly client: S3Client, private readonly config: S3Config) {}

  private objectKey(key: string): string {
    const objectKey = resolveDocumentObjectKey(this.config, key);
    if (!objectKey) throw new Error('Clave de almacenamiento no válida.');
    return objectKey;
  }

  async put(key: string, data: Buffer) {
    const objectKey = this.objectKey(key);
    // El backend local usa flag 'wx'. Aquí se comprueba antes de escribir: es
    // una llamada de más, pero las subidas son poco frecuentes y así el
    // contrato no depende de cabeceras condicionales que no todos los
    // proveedores compatibles con S3 implementan.
    if (await this.exists(objectKey)) {
      const error: NodeJS.ErrnoException = new Error('Ya existe un documento con esa clave.');
      error.code = 'EEXIST';
      throw error;
    }
    await this.client.send(new PutObjectCommand({
      Bucket: this.config.bucket, Key: objectKey, Body: data,
    }));
  }

  async get(key: string): Promise<Buffer> {
    const objectKey = this.objectKey(key);
    const response = await this.client.send(new GetObjectCommand({
      Bucket: this.config.bucket, Key: objectKey,
    }));
    if (!response.Body) throw new Error('El documento no tiene contenido en el almacenamiento.');
    return Buffer.from(await response.Body.transformToByteArray());
  }

  async remove(key: string) {
    const objectKey = this.objectKey(key);
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: objectKey }));
    } catch (error) {
      if (isMissing(error)) return;
      this.logger.error('No se pudo borrar el documento en S3',
        error instanceof Error ? error.stack : String(error));
      throw error;
    }
  }

  private async exists(objectKey: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: objectKey }));
      return true;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }
}

// AUTOQA_DOCUMENTS_BACKEND es independiente de AUTOQA_EXPLORATIONS_BACKEND:
// las capturas las escribe el worker y los documentos la API, y pueden vivir
// en sitios distintos. La configuración de conexión (AUTOQA_S3_*) sí es común.
export function createDocumentStorage(): DocumentStorage {
  if (!isDocumentsS3Enabled()) return new LocalDocumentStorage();
  const config = readS3Config();
  return new S3DocumentStorage(createS3ClientFromConfig(config), config);
}
