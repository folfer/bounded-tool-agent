import { isStepCount, type LanguageModel, type LanguageModelUsage, type StopCondition, ToolLoopAgent } from 'ai';
import { type Answer, tools } from './tools.js';

export const INSTRUCTIONS = `You are the freight-quote assistant of a Brazilian online store.
- Use the tools. Never invent addresses, distances or prices.
- For a quote: call estimateDistance with the origin and destination CEPs, then quoteFreight with that distanceKm and the box weight (kg) and dimensions (cm).
- "Cheapest" means the lowest price. "Fastest" means the fewest days, cheapest on ties. With no preference, pick the cheapest.
- If data is missing (e.g. no dimensions), a CEP does not exist, or no carrier can take the parcel, answer with kind "cannot_answer" and say why.
- Finish by calling the answer tool exactly once. Write the reply in Brazilian Portuguese.`;

/** USD per 1M tokens. */
export type Price = { input: number; cachedInput: number; output: number };

// Peak-hour list prices from api-docs.deepseek.com/quick_start/pricing (checked 2026-12-17).
// Off-peak is half, so these estimates are an upper bound.
export const PRICES: Record<string, Price> = {
  'deepseek-flash': { input: 0.3, cachedInput: 0.006, output: 1.2 },
  'deepseek-v4-pro': { input: 1.32, cachedInput: 0.044, output: 3.96 },
};

export function priceFor(modelId: string, env = process.env): Price {
  const custom = env.LLM_PRICE_PER_MTOK?.split(',').map(Number);
  if (custom?.length === 3 && custom.every(Number.isFinite)) {
    return { input: custom[0]!, cachedInput: custom[1]!, output: custom[2]! };
  }
  const price = PRICES[modelId];
  if (!price) throw new Error(`No price for ${modelId}: set LLM_PRICE_PER_MTOK=input,cachedInput,output (USD per 1M tokens)`);
  return price;
}

export function costUsd(u: LanguageModelUsage, p: Price): number {
  const cached = u.inputTokenDetails?.cacheReadTokens ?? 0;
  const fresh = (u.inputTokens ?? 0) - cached;
  return (fresh * p.input + cached * p.cachedInput + (u.outputTokens ?? 0) * p.output) / 1e6;
}

export type ToolCallRecord = {
  step: number;
  toolName: string;
  input: unknown;
  output?: unknown;
  error?: string;
  /** The arguments failed the tool's Zod schema (as opposed to the tool failing while running). */
  invalidInput?: boolean;
};

export type RunReport = {
  answer: Answer | null;
  stopReason: 'answered' | 'max-steps' | 'budget' | 'no-answer' | 'error';
  error?: string;
  steps: number;
  calls: ToolCallRecord[];
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
  /** Wall time spent inside tool execute functions (the rest is model time). */
  toolMs: number;
};

export type AgentOptions = {
  model: LanguageModel;
  price: Price;
  maxSteps?: number;
  budgetUsd?: number;
  timeout?: { totalMs: number; stepMs: number; toolMs: number };
};

export function createFreightAgent({
  model,
  price,
  maxSteps = 8,
  budgetUsd = 0.01,
  timeout = { totalMs: 120_000, stepMs: 60_000, toolMs: 8_000 },
}: AgentOptions) {
  const spent = (steps: { usage: LanguageModelUsage }[]) => steps.reduce((sum, s) => sum + costUsd(s.usage, price), 0);
  // Checked after every step: one step can overshoot the budget, but no new model call starts after it.
  const overBudget: StopCondition<typeof tools> = ({ steps }) => spent(steps) > budgetUsd;

  const agent = new ToolLoopAgent({
    model,
    instructions: INSTRUCTIONS,
    tools,
    toolChoice: 'required',
    stopWhen: [isStepCount(maxSteps), overBudget],
    maxRetries: 1,
  });

  async function run(prompt: string): Promise<RunReport> {
    const t0 = performance.now();
    let toolMs = 0;
    try {
      const result = await agent.generate({
        prompt,
        timeout,
        onToolExecutionEnd: (e) => {
          toolMs += e.toolExecutionMs;
        },
      });
      const calls: ToolCallRecord[] = result.steps.flatMap((s, i) => {
        const outcome = new Map<string, { output?: unknown; error?: string }>();
        for (const p of s.content) {
          if (p.type === 'tool-result') outcome.set(p.toolCallId, { output: p.output });
          if (p.type === 'tool-error') outcome.set(p.toolCallId, { error: String(p.error) });
        }
        return s.toolCalls.map((c) => ({
          step: i + 1,
          toolName: c.toolName,
          input: c.input,
          ...(c.invalid ? { error: String(c.error), invalidInput: true } : outcome.get(c.toolCallId)),
        }));
      });
      const answerCall = calls.findLast((c) => c.toolName === 'answer' && !c.error);
      const cost = spent(result.steps);
      let stopReason: RunReport['stopReason'] = 'no-answer';
      if (answerCall) stopReason = 'answered';
      else if (result.stoppedBy === 'stop-condition') stopReason = cost > budgetUsd ? 'budget' : 'max-steps';
      return {
        answer: (answerCall?.input as Answer | undefined) ?? null,
        stopReason,
        steps: result.steps.length,
        calls,
        inputTokens: result.totalUsage.inputTokens ?? 0,
        outputTokens: result.totalUsage.outputTokens ?? 0,
        costUsd: cost,
        latencyMs: performance.now() - t0,
        toolMs,
      };
    } catch (err) {
      return {
        answer: null,
        stopReason: 'error',
        error: err instanceof Error ? err.message : String(err),
        steps: 0,
        calls: [],
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        latencyMs: performance.now() - t0,
        toolMs,
      };
    }
  }

  return { agent, run };
}
