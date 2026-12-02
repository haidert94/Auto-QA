import type { FrameRepair } from '../scenarios/frame-repair-agent';

export type { FailureDiagnosis, FailureCategory, FailureDiagnosisSignal } from './failure-diagnosis';

export type AxeNode = {
  target: string[];
  failureSummary: string | null;
};

export type AxeViolation = {
  id: string;
  impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  help: string;
  helpUrl?: string;
  nodes: AxeNode[];
};

export type AxeAudit = {
  engine: 'autoqa-axe@1';
  capturedAt: string;
  url?: string;
  violations: AxeViolation[];
};

export type VisualAudit = {
  status: 'first-baseline' | 'unchanged' | 'changed';
  hash: string;
  previousHash?: string;
  // Clave opaca de 32 hex en el ScreenshotStorage. Se sirve con el mismo
  // endpoint de screenshots porque viaja dentro del manifest del result.
  imageKey?: string;
  // Comparación con tolerancia (pixelmatch) cuando hay baseline y deps: ratio
  // 0..1 de píxeles distintos y la imagen de diff. Si no hay, status usa hash.
  diffRatio?: number;
  diffImageKey?: string;
  capturedAt: string;
};

export type EvidenceManifest = {
  trace: string | null;
  frameRepair?: FrameRepair | null;
  video: string | null;
  screenshots: Array<{ step: number; action: string; key: string; status: 'pass' | 'fail' }>;
  axe?: AxeAudit | null;
  visual?: VisualAudit | null;
};

export type ManualEvidence = {
  notes: string | null;
  screenshots: Array<{ filename: string; data: string }>;
};
