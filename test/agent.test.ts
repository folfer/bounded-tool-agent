import { afterEach, describe, expect, it, vi } from 'vitest';
import { costUsd, createFreightAgent, PRICES, priceFor } from '../src/agent.js';
import { call, mockBrasilApi, scriptedModel, usage } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

const price = PRICES['deepseek-flash']!;
const box = { weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 10 };

describe('bounded freight agent (mock model, mock fetch)', () => {
  it('chains distance -> quote -> answer', async () => {
    mockBrasilApi();
    const model = scriptedModel([
      call('estimateDistance', { fromCep: '01310-100', toCep: '20040-020' }),
      call('quoteFreight', { distanceKm: 468, ...box }),
      call('answer', { kind: 'quote', reply: 'Expresso Ipê, R$ 28,30', carrier: 'Expresso Ipê', priceBRL: 28.3 }),
    ]);
    const report = await createFreightAgent({ model, price }).run('frete?');

    expect(report.stopReason).toBe('answered');
    expect(report.steps).toBe(3);
    expect(report.calls.map((c) => c.toolName)).toEqual(['estimateDistance', 'quoteFreight', 'answer']);
    expect((report.calls[1]!.output as { quotes: unknown[] }).quotes[0]).toMatchObject({ carrier: 'Expresso Ipê', priceBRL: 28.3 });
    expect(report.answer?.carrier).toBe('Expresso Ipê');
    expect(report.costUsd).toBeCloseTo(3 * costUsd({ inputTokens: 1000, outputTokens: 100 } as never, price));
  });

  it('stops at the step limit when the model loops', async () => {
    mockBrasilApi();
    const model = scriptedModel([call('lookupCep', { cep: '01310-100' })]);
    const report = await createFreightAgent({ model, price, maxSteps: 3 }).run('loop');

    expect(report.stopReason).toBe('max-steps');
    expect(model.doGenerateCalls).toHaveLength(3);
    expect(report.answer).toBeNull();
  });

  it('stops when the estimated cost exceeds the budget', async () => {
    mockBrasilApi();
    // 50k fresh input tokens = $0.015 at deepseek-flash peak price, over the $0.01 budget.
    const model = scriptedModel([call('lookupCep', { cep: '01310-100' }, usage(50_000, 10))]);
    const report = await createFreightAgent({ model, price, budgetUsd: 0.01 }).run('expensive');

    expect(report.stopReason).toBe('budget');
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(report.costUsd).toBeGreaterThan(0.01);
  });

  it('rejects invalid tool input with Zod and lets the model recover', async () => {
    mockBrasilApi();
    const model = scriptedModel([
      call('quoteFreight', { distanceKm: 468, ...box, weightKg: -2 }),
      call('answer', { kind: 'cannot_answer', reply: 'Peso inválido.' }),
    ]);
    const report = await createFreightAgent({ model, price }).run('peso negativo');

    expect(report.calls[0]!.error).toMatch(/weightKg|Invalid/i);
    expect(report.calls[0]!.invalidInput).toBe(true);
    expect(report.stopReason).toBe('answered');
  });

  it('turns a slow tool into a tool error instead of hanging', async () => {
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason))),
    );
    const model = scriptedModel([
      call('lookupCep', { cep: '01310-100' }),
      call('answer', { kind: 'cannot_answer', reply: 'Serviço indisponível.' }),
    ]);
    const timeout = { totalMs: 5_000, stepMs: 5_000, toolMs: 50 };
    const report = await createFreightAgent({ model, price, timeout }).run('cep');

    expect(report.calls[0]!.error).toBeDefined();
    expect(report.stopReason).toBe('answered');
  });

  it('needs a price for unknown models', () => {
    expect(() => priceFor('some-model', {})).toThrow(/LLM_PRICE_PER_MTOK/);
    expect(priceFor('some-model', { LLM_PRICE_PER_MTOK: '0,0,0' })).toEqual({ input: 0, cachedInput: 0, output: 0 });
  });
});
