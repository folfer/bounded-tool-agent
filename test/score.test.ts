import { describe, expect, it } from 'vitest';
import type { RunReport } from '../src/agent.js';
import { percentile, scoreAnswer, scoreCall, scoreRun, summarize, type Task } from '../eval/score.js';

const quoteTask: Task = {
  id: 'q', kind: 'quote', prompt: '', from: '01310-100', to: '20040-020', weightKg: 2, dims: [30, 20, 10], pick: 'cheapest',
};

const report = (over: Partial<RunReport>): RunReport => ({
  answer: null, stopReason: 'answered', steps: 3, calls: [], inputTokens: 0, outputTokens: 0, costUsd: 0.001, latencyMs: 1000, toolMs: 100,
  ...over,
});

describe('per-step scoring', () => {
  it('accepts CEPs in any format and either order', () => {
    const c = { step: 1, toolName: 'estimateDistance', input: { fromCep: '20040020', toCep: '01310-100' } };
    expect(scoreCall(quoteTask, c)).toEqual({ rightTool: true, validArgs: true });
  });

  it('accepts dimensions in any order but requires the distance the tool returned', () => {
    const input = { distanceKm: 468, weightKg: 2, lengthCm: 10, widthCm: 30, heightCm: 20 };
    expect(scoreCall(quoteTask, { step: 2, toolName: 'quoteFreight', input }, 468).validArgs).toBe(true);
    expect(scoreCall(quoteTask, { step: 2, toolName: 'quoteFreight', input }, 360).validArgs).toBe(false);
  });

  it('flags invented dimensions and wrong tools', () => {
    const noDims: Task = { id: 'c', kind: 'cannot_answer', prompt: '', from: '01310-100', to: '20040-020' };
    const input = { distanceKm: 468, weightKg: 2, lengthCm: 10, widthCm: 10, heightCm: 10 };
    expect(scoreCall(noDims, { step: 2, toolName: 'quoteFreight', input }, 468).validArgs).toBe(false);
    const addr: Task = { id: 'a', kind: 'address', prompt: '', cep: '01310-100' };
    expect(scoreCall(addr, { step: 1, toolName: 'quoteFreight', input }).rightTool).toBe(false);
  });

  it('counts schema-rejected calls as invalid, but not tools that failed while running', () => {
    const task: Task = { id: 'a', kind: 'address', prompt: '', cep: '01310-100' };
    const rejected = { step: 1, toolName: 'lookupCep', input: { cep: '1234' }, error: 'Invalid input', invalidInput: true };
    const timedOut = { step: 1, toolName: 'lookupCep', input: { cep: '01310-100' }, error: 'TimeoutError' };
    expect(scoreCall(task, rejected).validArgs).toBe(false);
    expect(scoreCall(task, timedOut).validArgs).toBe(true);
  });
});

describe('final answer scoring', () => {
  it('needs the right carrier and price to the cent', () => {
    const exp = { carrier: 'Expresso Ipê', priceBRL: 28.3 };
    expect(scoreAnswer(quoteTask, exp, { kind: 'quote', reply: '', carrier: 'expresso ipe', priceBRL: 28.3 }).correct).toBe(true);
    expect(scoreAnswer(quoteTask, exp, { kind: 'quote', reply: '', carrier: 'Expresso Ipê', priceBRL: 28.4 }).correct).toBe(false);
    expect(scoreAnswer(quoteTask, exp, { kind: 'cannot_answer', reply: '' }).reason).toMatch(/kind/);
    expect(scoreAnswer(quoteTask, exp, null).reason).toBe('no answer');
  });

  it('allows 2% tolerance on distances', () => {
    const t: Task = { id: 'd', kind: 'distance', prompt: '' };
    expect(scoreAnswer(t, { distanceKm: 100 }, { kind: 'distance', reply: '', distanceKm: 102 }).correct).toBe(true);
    expect(scoreAnswer(t, { distanceKm: 100 }, { kind: 'distance', reply: '', distanceKm: 103 }).correct).toBe(false);
  });
});

describe('aggregation', () => {
  it('computes nearest-rank percentiles', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
  });

  it('summarizes accuracy, steps, cost and tool-call quality', () => {
    const good = scoreRun(quoteTask, { carrier: 'Expresso Ipê', priceBRL: 28.3 }, report({
      answer: { kind: 'quote', reply: '', carrier: 'Expresso Ipê', priceBRL: 28.3 },
      calls: [
        { step: 1, toolName: 'estimateDistance', input: { fromCep: '01310100', toCep: '20040020' }, output: { distanceKm: 468 } },
        { step: 2, toolName: 'quoteFreight', input: { distanceKm: 468, weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 10 } },
        { step: 3, toolName: 'answer', input: {} },
      ],
    }));
    const bad = scoreRun(quoteTask, { carrier: 'Expresso Ipê', priceBRL: 28.3 }, report({ stopReason: 'max-steps', steps: 8 }));
    const s = summarize([good, bad]);

    expect(good.requiredToolsCalled).toBe(true);
    expect(s.accuracy).toBe(0.5);
    expect(s.validArgsRate).toBe(1);
    expect(s.avgSteps).toBe(5.5);
    expect(s.stopReasons).toEqual({ answered: 1, 'max-steps': 1 });
  });
});
