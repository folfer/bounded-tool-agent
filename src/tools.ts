import { tool } from 'ai';
import { z } from 'zod';
import { type Coords, haversineKm, quote, ROAD_FACTOR, UF_CAPITALS } from './freight.js';

const cep = z.string().regex(/^\d{5}-?\d{3}$/, 'CEP must have 8 digits, e.g. 01310-100').describe('Brazilian CEP, e.g. 01310-100');

export type CepInfo = { cep: string; state: string; city: string; neighborhood?: string; street?: string; coords?: Coords };

/** BrasilAPI CEP v2. Returns null when the CEP does not exist. */
export async function fetchCep(raw: string, signal?: AbortSignal): Promise<CepInfo | null> {
  const digits = raw.replace(/\D/g, '');
  const res = await fetch(`https://brasilapi.com.br/api/cep/v2/${digits}`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
  });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`BrasilAPI returned HTTP ${res.status}`);
  const d = (await res.json()) as {
    cep: string; state: string; city: string; neighborhood?: string; street?: string;
    location?: { coordinates?: { latitude?: string; longitude?: string } };
  };
  const lat = Number(d.location?.coordinates?.latitude);
  const lon = Number(d.location?.coordinates?.longitude);
  const hasCoords = d.location?.coordinates?.latitude != null && Number.isFinite(lat) && Number.isFinite(lon);
  return {
    cep: d.cep, state: d.state, city: d.city, neighborhood: d.neighborhood, street: d.street,
    coords: hasCoords ? { lat, lon } : undefined,
  };
}

export async function estimateDistance(fromCep: string, toCep: string, signal?: AbortSignal) {
  const [from, to] = await Promise.all([fetchCep(fromCep, signal), fetchCep(toCep, signal)]);
  if (!from || !to) return { error: `CEP not found: ${[!from && fromCep, !to && toCep].filter(Boolean).join(', ')}` };

  const pick = (c: CepInfo) => c.coords ?? UF_CAPITALS[c.state];
  const a = pick(from);
  const b = pick(to);
  if (!a || !b) return { error: 'No coordinates available for one of the CEPs' };
  return {
    from: `${from.city}/${from.state}`,
    to: `${to.city}/${to.state}`,
    distanceKm: Math.round(haversineKm(a, b) * ROAD_FACTOR),
    method: from.coords && to.coords ? 'cep-coordinates' : 'state-capital-fallback',
  };
}

const answerSchema = z.object({
  kind: z.enum(['quote', 'address', 'distance', 'cannot_answer']),
  reply: z.string().describe('Short answer to the user in Brazilian Portuguese'),
  carrier: z.string().optional().describe('Chosen carrier name, for quotes'),
  priceBRL: z.number().optional().describe('Price of the chosen carrier, for quotes'),
  days: z.number().optional().describe('Delivery days of the chosen carrier, for quotes'),
  distanceKm: z.number().optional(),
  city: z.string().optional().describe('City of the CEP, for address lookups'),
});
export type Answer = z.infer<typeof answerSchema>;

export const tools = {
  lookupCep: tool({
    description: 'Look up the street address, city and state (UF) of a Brazilian CEP.',
    inputSchema: z.object({ cep }),
    execute: async ({ cep }, { abortSignal }) => (await fetchCep(cep, abortSignal)) ?? { error: `CEP ${cep} not found` },
  }),

  estimateDistance: tool({
    description: 'Estimate the road distance in km between two Brazilian CEPs (origin and destination).',
    inputSchema: z.object({ fromCep: cep, toCep: cep }),
    execute: async ({ fromCep, toCep }, { abortSignal }) => estimateDistance(fromCep, toCep, abortSignal),
  }),

  quoteFreight: tool({
    description:
      'Quote freight for one box with every carrier, sorted from cheapest. Needs the distance from estimateDistance. ' +
      'Returns price, delivery days and carriers that cannot take the parcel.',
    inputSchema: z.object({
      distanceKm: z.number().min(0).max(6000),
      weightKg: z.number().positive().max(1000),
      lengthCm: z.number().positive().max(300),
      widthCm: z.number().positive().max(300),
      heightCm: z.number().positive().max(300),
    }),
    execute: async (parcel) => quote(parcel),
  }),

  // No execute: calling this ends the loop and its input is the structured final answer.
  answer: tool({
    description: 'Give the final answer to the user. Always finish by calling this tool exactly once.',
    inputSchema: answerSchema,
  }),
};

