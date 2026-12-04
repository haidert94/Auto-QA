'use client';

// Dibuja la captura dentro del chasis del aparato con el que se tomó, y debajo
// de qué aparato se trata. El marco es una afirmación visual —un chasis de
// teléfono dice "esto se probó en un teléfono"— así que el pie que lo acompaña
// no es decorativo: es lo que impide que esa afirmación se lea de más. Ver
// describeRunTarget en device-frames.ts.

import type { CSSProperties } from 'react';
import { describeRunTarget, type RunTarget } from '../../../../../api/src/scenarios/device-frames';

export function EvidenceFrame({ target, src, alt, caption }: {
  target: RunTarget; src: string; alt: string; caption: string;
}) {
  const device = describeRunTarget(target);
  const image = <img src={src} alt={alt} />;

  // Sin objetivo que declarar (ejecución manual, o run sin navegador) se
  // muestra la captura pelada: un chasis inventado afirmaría algo que no pasó.
  if (!device) return <figure>{image}<figcaption>{caption}</figcaption></figure>;

  return <figure className={`evidence-frame evidence-frame--${device.chassis}`}>
    <div className="evidence-frame-device">
      {device.chassis === 'desktop'
        ? <div className="evidence-frame-chrome" aria-hidden="true"><span /><span /><span /><i /></div>
        : <div className="evidence-frame-speaker" aria-hidden="true" />}
      <div className="evidence-frame-screen" style={{ '--evidence-aspect': device.aspectRatio } as CSSProperties}>
        {image}
      </div>
    </div>
    <figcaption>
      <strong>{device.title}</strong>
      {device.metrics && <span className="evidence-frame-metrics">{device.metrics}</span>}
      <small>{device.origin}</small>
      <span className="evidence-frame-step">{caption}</span>
    </figcaption>
  </figure>;
}
