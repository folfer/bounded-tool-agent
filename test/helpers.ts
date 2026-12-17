import { MockLanguageModelV4 } from 'ai/test';
import { vi } from 'vitest';

export const usage = (input = 1000, output = 100) => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: output, text: output, reasoning: undefined },
});

export const call = (toolName: string, input: object, tokens = usage()) => ({
  content: [{ type: 'tool-call' as const, toolCallId: '', toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls' as const, raw: undefined },
  usage: tokens,
  warnings: [],
});

/** A model that replays the given steps, one per call; the last one repeats forever. */
export function scriptedModel(steps: ReturnType<typeof call>[]) {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const s = steps[Math.min(i++, steps.length - 1)]!;
      return { ...s, content: s.content.map((c) => ({ ...c, toolCallId: `call-${i}` })) };
    },
  });
}

export const CEPS: Record<string, object> = {
  '01310100': {
    cep: '01310100', state: 'SP', city: 'São Paulo', neighborhood: 'Bela Vista', street: 'Avenida Paulista',
    location: { type: 'Point', coordinates: { longitude: '-46.63611', latitude: '-23.5475' } },
  },
  '20040020': {
    cep: '20040020', state: 'RJ', city: 'Rio de Janeiro', neighborhood: 'Centro', street: 'Praça Pio X',
    location: { type: 'Point', coordinates: { longitude: '-43.18223', latitude: '-22.90642' } },
  },
  // No coordinates: exercises the state-capital fallback.
  '69005040': { cep: '69005040', state: 'AM', city: 'Manaus', location: { type: 'Point', coordinates: {} } },
};

/** Stubs global fetch with a fake BrasilAPI that knows only CEPS. */
export function mockBrasilApi() {
  const fetchMock = vi.fn(async (url: string | URL) => {
    const cep = String(url).split('/').pop()!;
    const body = CEPS[cep];
    return new Response(JSON.stringify(body ?? { message: 'CEP não encontrado' }), { status: body ? 200 : 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
