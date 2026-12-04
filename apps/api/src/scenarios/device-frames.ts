// Metadatos de presentación de los dispositivos soportados: qué chasis dibujar
// alrededor de una captura de evidencia y qué decir debajo.
//
// Las medidas son una COPIA de los descriptores de playwright-core, no una
// lectura en caliente. Dos razones: playwright-core es devDependency de la raíz
// (el worker la necesita, el bundle de la web no debe arrastrarla), y un
// descriptor puede cambiar entre versiones sin avisar. device-frames.test.cjs
// compara esta tabla contra el paquete real y falla si se mueve un viewport.
//
// Por qué el chasis necesita el viewport: las capturas por paso se toman con
// fullPage:false (ver screenshotAfter en playwright-generator), así que la
// imagen tiene la proporción del viewport y encaja en el marco sin recortes.

import { SUPPORTED_DEVICES } from './playwright-generator';

export type DeviceChassis = 'phone' | 'tablet' | 'desktop';
export type DeviceName = typeof SUPPORTED_DEVICES[number];

export type DeviceFrame = {
  width: number;
  height: number;
  deviceScaleFactor: number;
  isMobile: boolean;
};

export const DEVICE_FRAMES: Record<DeviceName, DeviceFrame> = {
  'Desktop Chrome':  { width: 1280, height: 720,  deviceScaleFactor: 1,     isMobile: false },
  'Desktop Firefox': { width: 1280, height: 720,  deviceScaleFactor: 1,     isMobile: false },
  'Desktop Safari':  { width: 1280, height: 720,  deviceScaleFactor: 2,     isMobile: false },
  'Desktop Edge':    { width: 1280, height: 720,  deviceScaleFactor: 1,     isMobile: false },
  'iPhone 13':       { width: 390,  height: 664,  deviceScaleFactor: 3,     isMobile: true },
  'iPhone 14':       { width: 390,  height: 664,  deviceScaleFactor: 3,     isMobile: true },
  'iPhone 15':       { width: 393,  height: 659,  deviceScaleFactor: 3,     isMobile: true },
  'iPhone SE':       { width: 320,  height: 568,  deviceScaleFactor: 2,     isMobile: true },
  'Pixel 5':         { width: 393,  height: 727,  deviceScaleFactor: 2.75,  isMobile: true },
  'Pixel 7':         { width: 412,  height: 839,  deviceScaleFactor: 2.625, isMobile: true },
  'Galaxy S9+':      { width: 320,  height: 658,  deviceScaleFactor: 4.5,   isMobile: true },
  'iPad (gen 7)':    { width: 810,  height: 1080, deviceScaleFactor: 2,     isMobile: true },
  'iPad Pro 11':     { width: 834,  height: 1194, deviceScaleFactor: 2,     isMobile: true },
};

// isMobile no distingue tablet de teléfono: los iPad lo traen en true. El ancho
// del viewport sí, y es lo que decide el chasis que se dibuja.
const TABLET_MIN_WIDTH = 600;

export function chassisFor(frame: DeviceFrame): DeviceChassis {
  if (!frame.isMobile) return 'desktop';
  return frame.width >= TABLET_MIN_WIDTH ? 'tablet' : 'phone';
}

export function isSupportedDevice(value: string | null | undefined): value is DeviceName {
  return !!value && Object.hasOwn(DEVICE_FRAMES, value);
}

const BROWSER_LABEL: Record<string, string> = {
  CHROMIUM: 'Chromium', FIREFOX: 'Firefox', WEBKIT: 'WebKit',
};

export type RunTarget = {
  targetDevice?: string | null;
  targetBrowser?: string | null;
  targetProvider?: string | null;
};

export type TargetDescription = {
  chassis: DeviceChassis;
  // Proporción del viewport, para que el marco tenga la forma del aparato
  // aunque la captura venga vacía o falle al cargar.
  aspectRatio: number;
  title: string;
  // Lo que va DENTRO del chasis, donde un navegador de verdad pone su
  // identidad: 'iPhone 15 · WebKit'. Solo hechos —aparato y motor—, nunca
  // si fue real o emulado: eso lo dice origin, que no se puede confundir con
  // parte de la captura.
  badge: string;
  // '412 × 839 · 2.625x'. Vacío cuando el run no registró dispositivo.
  metrics: string;
  // De dónde salió la captura. Nunca promete más de lo que hubo: ver abajo.
  origin: string;
};

// Describe el objetivo de un run para pintarlo junto a la captura.
// Devuelve null cuando no hay nada honesto que dibujar: ejecuciones manuales
// (las sube una persona, no un navegador) y runs sin navegador registrado.
export function describeRunTarget(run: RunTarget): TargetDescription | null {
  const provider = (run.targetProvider ?? '').toUpperCase();
  if (provider === 'MANUAL' || (run.targetBrowser ?? '').toLowerCase() === 'manual') return null;

  const device = isSupportedDevice(run.targetDevice) ? run.targetDevice : null;
  const frame = device ? DEVICE_FRAMES[device] : null;
  const browser = BROWSER_LABEL[(run.targetBrowser ?? '').toUpperCase()] ?? null;
  if (!frame && !browser) return null;

  const chassis = frame ? chassisFor(frame) : 'desktop';
  return {
    chassis,
    aspectRatio: frame ? frame.width / frame.height : 16 / 9,
    title: device ?? browser ?? 'Sin registrar',
    badge: describeBadge(chassis, device, browser),
    metrics: frame ? `${frame.width} × ${frame.height} · ${frame.deviceScaleFactor}x` : '',
    origin: describeOrigin(provider, chassis, browser),
  };
}

// Los presets 'Desktop *' de Playwright son VIEWPORTS con una marca pegada,
// no navegadores: el motor lo decide targetBrowser, y la lista blanca valida
// los dos por separado (isSupportedDevice / isSupportedBrowser en
// playwright-generator). O sea que 'Desktop Safari' + CHROMIUM es una
// combinación alcanzable, y 'Desktop Chrome' y 'Desktop Edge' son el mismo
// 1280x720 sobre el mismo motor. Dentro del chasis, donde lo escrito se lee
// como un hecho del aparato, un escritorio se nombra por su MOTOR y nada más.
// El preset configurado no se pierde: sigue en title, bajo el marco.
function describeBadge(chassis: DeviceChassis, device: string | null, browser: string | null): string {
  if (chassis === 'desktop') return browser ?? 'Motor sin registrar';
  return [device, browser].filter(Boolean).join(' · ') || 'Sin registrar';
}

// El pie es lo que impide que el chasis mienta. Un marco de iPhone sugiere
// Safari sobre iOS; si la captura la tomó Chromium emulando el viewport, eso
// tiene que decirlo. Y el WebKit de Playwright no es Safari: por eso un
// escritorio local se nombra por su MOTOR, nunca por la marca del navegador.
function describeOrigin(provider: string, chassis: DeviceChassis, browser: string | null): string {
  if (provider === 'BROWSERSTACK') return 'dispositivo real · BrowserStack';
  const engine = browser ?? 'motor sin registrar';
  return chassis === 'desktop'
    ? `${engine} · worker local`
    : `emulado en ${engine} · worker local`;
}
