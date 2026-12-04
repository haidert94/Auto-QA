// Interfaz común para proveedores de IA. Cada proveedor recibe un prompt,
// devuelve el texto generado y el consumo real de tokens para que el
// router pueda facturar. Los providers no deciden presupuesto ni modelo
// por defecto — eso vive en ai-router.

export type AiOperation =
  | 'document-analysis'
  | 'scenario-generation'
  // Traducir un escenario guardado a acciones de Playwright. Separada de
  // scenario-generation porque es generación de CÓDIGO: un selector mal
  // inferido no se nota al leer, se nota cuando la prueba falla en el
  // cliente. Lleva el modelo más capaz; ver MODEL_BY_OPERATION.
  | 'automation-codegen'
  | 'failure-explanation'
  | 'document-classification'
  | 'ux-analysis';

export type AiModel =
  | 'claude-haiku-5-5'
  | 'claude-sonnet-5-5'
  | 'claude-opus-5-5'
  | 'gpt-4o-mini'
  | 'gpt-4o'
  | 'rule-based';

export type AiRequest = {
  operation: AiOperation;
  prompt: string;
  systemPrompt?: string;
  maxOutputTokens?: number;
  // Timeout en milisegundos; default 60s.
  timeoutMs?: number;
};

export type AiResponse = {
  text: string;
  model: AiModel;
  inputTokens: number;
  outputTokens: number;
  // Costo estimado en COP; el router lo recalcula al final contra la
  // tarifa vigente, pero el provider sugiere un valor.
  estimatedCostCop: number;
  // Si el provider no está configurado o devuelve un fallback mecánico,
  // este flag deja que el caller sepa que "la IA no habló aquí".
  usedFallback?: boolean;
  fallbackReason?: 'ai-budget-exhausted';
};

export interface AiProvider {
  readonly model: AiModel;
  readonly isConfigured: boolean;
  complete(request: AiRequest): Promise<AiResponse>;
}

// Precios de referencia (USD por millón de tokens) convertidos a COP con
// TRM ~4100. Son aproximados; el proveedor emite factura real. Usamos esto
// solo para enforcement de cuota y mostrar al usuario lo que lleva gastado.
//
// Las tarifas de Haiku y Sonnet estaban con los precios de la generación
// anterior (Haiku 4.5 a 0.80/4.00 y Sonnet 4.5 a 3.00/15.00), de modo que el
// presupuesto mensual de la organización se consumía hasta 8x más rápido de
// lo real en las operaciones con Haiku. Corregido contra el catálogo vigente.
// Haiku cobra 0.50/2.50 por encima de 100K tokens de prompt; aquí no aplica:
// ClaudeProvider topa max_tokens en 8192 y los prompts son de pocos miles.
export const PRICING_COP_PER_MTOK: Record<AiModel, { input: number; output: number }> = {
  'claude-haiku-5-5':  { input: 410,    output: 2_050 },    // USD 0.10/0.50
  'claude-sonnet-5-5': { input: 8_200,  output: 41_000 },   // USD 2.00/10.00
  'claude-opus-5-5':   { input: 16_400, output: 82_000 },   // USD 4.00/20.00
  'gpt-4o-mini':       { input: 615,    output: 2_460 },    // ~USD 0.15/0.60
  'gpt-4o':            { input: 10_250, output: 41_000 },   // ~USD 2.50/10.00
  'rule-based':        { input: 0,      output: 0 },
};

export function estimateCost(model: AiModel, inputTokens: number, outputTokens: number): number {
  const rates = PRICING_COP_PER_MTOK[model];
  return Math.ceil((inputTokens * rates.input + outputTokens * rates.output) / 1_000_000);
}
