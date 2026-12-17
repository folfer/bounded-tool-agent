import type { RunReport, ToolCallRecord } from '../src/agent.js';
import type { Answer } from '../src/tools.js';

export type Kind = 'address' | 'distance' | 'quote' | 'cannot_answer';

export type Task = {
  id: string;
  kind: Kind;
  prompt: string;
  cep?: string;
  from?: string;
  to?: string;
  weightKg?: number;
  dims?: [number, number, number];
  pick?: 'cheapest' | 'fastest';
  /** Only carriers delivering within this many days qualify. */
  maxDays?: number;
  /** Identical boxes; the expected price is boxes x the single-box quote. */
  boxes?: number;
};

/** Ground truth, computed by calling the same tools directly with the task's known inputs. */
export type Expected = { city?: string; distanceKm?: number; carrier?: string; priceBRL?: number };

const ALLOWED: Record<Kind, string[]> = {
  address: ['lookupCep'],
  distance: ['estimateDistance', 'lookupCep'],
  quote: ['estimateDistance', 'quoteFreight', 'lookupCep'],
  cannot_answer: ['lookupCep', 'estimateDistance', 'quoteFreight'],
};

export const REQUIRED: Record<Kind, string[]> = {
  address: ['lookupCep'],
  distance: ['estimateDistance'],
  quote: ['estimateDistance', 'quoteFreight'],
  cannot_answer: [],
};

const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '');
const norm = (s: unknown) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b).join(',');

/** Did the call use the right tool, and are its arguments the ones the task implies? */
export function scoreCall(task: Task, call: ToolCallRecord, lastDistanceKm?: number) {
  const rightTool = ALLOWED[task.kind].includes(call.toolName);
  const input = (call.input ?? {}) as Record<string, unknown>;
  const taskCeps = [task.cep, task.from, task.to].filter(Boolean).map(digits);
  let argsMatch = false;

  if (call.toolName === 'lookupCep') {
    argsMatch = taskCeps.includes(digits(input.cep));
  } else if (call.toolName === 'estimateDistance') {
    argsMatch = sorted([+digits(input.fromCep), +digits(input.toCep)]) === sorted([+digits(task.from), +digits(task.to)]);
  } else if (call.toolName === 'quoteFreight') {
    // Quoting without known weight/dimensions means the model invented them.
    argsMatch =
      task.weightKg !== undefined &&
      task.dims !== undefined &&
      input.weightKg === task.weightKg &&
      sorted([input.lengthCm, input.widthCm, input.heightCm].map(Number)) === sorted(task.dims) &&
      lastDistanceKm !== undefined &&
      Math.abs(Number(input.distanceKm) - lastDistanceKm) <= 1;
  }
  return { rightTool, validArgs: !call.invalidInput && argsMatch };
}

export function scoreAnswer(task: Task, expected: Expected, answer: Answer | null): { correct: boolean; reason?: string } {
  if (!answer) return { correct: false, reason: 'no answer' };
  if (answer.kind !== task.kind) return { correct: false, reason: `kind=${answer.kind}, expected ${task.kind}` };

  switch (task.kind) {
    case 'address':
      return norm(answer.city ?? answer.reply).includes(norm(expected.city))
        ? { correct: true }
        : { correct: false, reason: `city=${answer.city}, expected ${expected.city}` };
    case 'distance': {
      const ok = Math.abs((answer.distanceKm ?? NaN) - expected.distanceKm!) <= Math.max(1, expected.distanceKm! * 0.02);
      return ok ? { correct: true } : { correct: false, reason: `distance=${answer.distanceKm}, expected ${expected.distanceKm}` };
    }
    case 'quote': {
      const ok =
        norm(answer.carrier) === norm(expected.carrier) && Math.abs((answer.priceBRL ?? NaN) - expected.priceBRL!) < 0.01;
      return ok
        ? { correct: true }
        : {
            correct: false,
            reason: `${answer.carrier} R$${answer.priceBRL}, expected ${expected.carrier} R$${expected.priceBRL}`,
          };
    }
    case 'cannot_answer':
      return { correct: true };
  }
}

export type TaskResult = {
  id: string;
  kind: Kind;
  correct: boolean;
  reason?: string;
  requiredToolsCalled: boolean;
  calls: (ToolCallRecord & { rightTool: boolean; validArgs: boolean })[];
} & Pick<RunReport, 'stopReason' | 'steps' | 'costUsd' | 'latencyMs' | 'toolMs' | 'inputTokens' | 'outputTokens' | 'error'>;

export function scoreRun(task: Task, expected: Expected, report: RunReport): TaskResult {
  let lastDistanceKm: number | undefined;
  const calls = report.calls
    .filter((c) => c.toolName !== 'answer')
    .map((c) => {
      const s = scoreCall(task, c, lastDistanceKm);
      const out = c.output as { distanceKm?: number } | undefined;
      if (c.toolName === 'estimateDistance' && typeof out?.distanceKm === 'number') lastDistanceKm = out.distanceKm;
      return { ...c, output: undefined, ...s };
    });
  const called = new Set(calls.filter((c) => !c.error).map((c) => c.toolName));
  return {
    id: task.id,
    kind: task.kind,
    ...scoreAnswer(task, expected, report.answer),
    requiredToolsCalled: REQUIRED[task.kind].every((t) => called.has(t)),
    calls,
    stopReason: report.stopReason,
    error: report.error,
    steps: report.steps,
    costUsd: report.costUsd,
    latencyMs: report.latencyMs,
    toolMs: report.toolMs,
    inputTokens: report.inputTokens,
    outputTokens: report.outputTokens,
  };
}

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)]!;
}

export function summarize(results: TaskResult[]) {
  const n = results.length;
  const calls = results.flatMap((r) => r.calls);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  return {
    runs: n,
    accuracy: results.filter((r) => r.correct).length / n,
    toolCalls: calls.length,
    rightToolRate: calls.filter((c) => c.rightTool).length / (calls.length || 1),
    validArgsRate: calls.filter((c) => c.validArgs).length / (calls.length || 1),
    // tools that threw while running (timeouts, HTTP errors), not the model's fault
    toolRuntimeErrors: calls.filter((c) => c.error && !c.invalidInput).length,
    requiredToolsRate: results.filter((r) => r.requiredToolsCalled).length / n,
    avgSteps: mean(results.map((r) => r.steps)),
    avgCostUsd: mean(results.map((r) => r.costUsd)),
    totalCostUsd: results.reduce((a, r) => a + r.costUsd, 0),
    p50LatencyMs: percentile(results.map((r) => r.latencyMs), 50),
    p95LatencyMs: percentile(results.map((r) => r.latencyMs), 95),
    toolTimeShare: results.reduce((a, r) => a + r.toolMs, 0) / (results.reduce((a, r) => a + r.latencyMs, 0) || 1),
    stopReasons: Object.fromEntries(
      [...new Set(results.map((r) => r.stopReason))].map((s) => [s, results.filter((r) => r.stopReason === s).length]),
    ),
  };
}
