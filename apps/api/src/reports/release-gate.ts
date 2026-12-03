// Evaluador determinista de release gates. Toma los umbrales del proyecto y
// las señales actuales (IPA, ICSP, flakiness, tasa de fallos, axe crítico) y
// decide si el release pasa. Pensado para que un CI lo consulte como gate.
//
// Separa "umbral no definido" de "métrica no evaluable": si el umbral es
// null, el check se salta; si el umbral existe y la métrica no se puede
// calcular (p. ej. ICSP sin ejecuciones), el check queda en 'inconclusive'
// y NO rompe el gate por default.

export type ReleaseGateThresholds = {
  minIpa: number | null;
  minIcsp: number | null;
  maxQuarantinedScenarios: number | null;
  maxFailureRate: number | null;  // 0..1
  maxCriticalAxe: number | null;
};

export type ReleaseGateSignals = {
  ipaScore: number | null;
  icspScore: number | null;
  quarantinedScenarios: number;
  failureRate: number | null;     // 0..1 sobre la ventana reciente
  criticalAxeFindings: number;
};

export type GateCheckStatus = 'ok' | 'fail' | 'inconclusive' | 'skipped';

export type GateCheck = {
  name: string;
  status: GateCheckStatus;
  actual: number | null;
  threshold: number | null;
  message?: string;
};

export type ReleaseGateReport = {
  pass: boolean;
  checks: GateCheck[];
  summary: { failed: number; inconclusive: number; evaluated: number };
};

export function evaluateReleaseGate(
  thresholds: ReleaseGateThresholds,
  signals: ReleaseGateSignals,
): ReleaseGateReport {
  const checks: GateCheck[] = [];

  checks.push(minimumCheck('IPA', signals.ipaScore, thresholds.minIpa, 'IPA mínimo'));
  checks.push(minimumCheck('ICSP', signals.icspScore, thresholds.minIcsp, 'ICSP mínimo'));
  checks.push(maximumCheck('Cuarentena', signals.quarantinedScenarios, thresholds.maxQuarantinedScenarios, 'Máx. escenarios en cuarentena'));
  checks.push(maximumCheck('Tasa de fallo', signals.failureRate, thresholds.maxFailureRate, 'Máx. tasa de fallo (0..1)'));
  checks.push(maximumCheck('axe críticos', signals.criticalAxeFindings, thresholds.maxCriticalAxe, 'Máx. hallazgos critical de axe'));

  const failed = checks.filter(c => c.status === 'fail').length;
  const inconclusive = checks.filter(c => c.status === 'inconclusive').length;
  const evaluated = checks.filter(c => c.status === 'ok' || c.status === 'fail').length;
  return { pass: failed === 0, checks, summary: { failed, inconclusive, evaluated } };
}

function minimumCheck(name: string, actual: number | null, threshold: number | null, label: string): GateCheck {
  if (threshold === null || threshold === undefined) return { name, status: 'skipped', actual, threshold: null };
  if (actual === null) return { name, status: 'inconclusive', actual: null, threshold, message: label + ' no evaluable' };
  const ok = actual >= threshold;
  return {
    name, actual, threshold,
    status: ok ? 'ok' : 'fail',
    message: ok ? undefined : `${actual} < ${threshold}`,
  };
}

function maximumCheck(name: string, actual: number | null, threshold: number | null, label: string): GateCheck {
  if (threshold === null || threshold === undefined) return { name, status: 'skipped', actual, threshold: null };
  if (actual === null) return { name, status: 'inconclusive', actual: null, threshold, message: label + ' no evaluable' };
  const ok = actual <= threshold;
  return {
    name, actual, threshold,
    status: ok ? 'ok' : 'fail',
    message: ok ? undefined : `${actual} > ${threshold}`,
  };
}
