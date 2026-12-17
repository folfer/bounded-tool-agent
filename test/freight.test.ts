import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatBRL, haversineKm, quote } from '../src/freight.js';
import { estimateDistance, fetchCep } from '../src/tools.js';
import { mockBrasilApi } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

describe('freight math', () => {
  it('computes great-circle distance São Paulo -> Rio (~360 km)', () => {
    const km = haversineKm({ lat: -23.5475, lon: -46.63611 }, { lat: -22.90642, lon: -43.18223 });
    expect(km).toBeGreaterThan(350);
    expect(km).toBeLessThan(365);
  });

  it('charges the cubic weight when the box is light but big', () => {
    // 50x40x40 cm = 0.08 m3 -> 24 kg at 300 kg/m3 (Ipê), 20 kg at 250 kg/m3 (RodoSul)
    const { quotes, unavailable } = quote({ distanceKm: 100, weightKg: 15, lengthCm: 50, widthCm: 40, heightCm: 40 });
    expect(quotes.find((q) => q.carrier === 'Expresso Ipê')?.chargeableWeightKg).toBe(24);
    expect(quotes.find((q) => q.carrier === 'RodoSul Cargas')?.chargeableWeightKg).toBe(20);
    expect(unavailable.map((u) => u.carrier)).toEqual(['Jacaré Express']); // 13.4 kg > 10 kg limit
  });

  it('sorts quotes by price and picks the distance band', () => {
    const { quotes } = quote({ distanceKm: 468, weightKg: 2, lengthCm: 30, widthCm: 20, heightCm: 10 });
    expect(quotes.map((q) => [q.carrier, q.priceBRL, q.days])).toEqual([
      ['Expresso Ipê', 28.3, 2],
      ['Jacaré Express', 36.9, 1],
      ['RodoSul Cargas', 43.9, 3],
    ]);
  });

  it('returns no quotes when nobody can take the parcel', () => {
    const { quotes, unavailable } = quote({ distanceKm: 500, weightKg: 350, lengthCm: 120, widthCm: 80, heightCm: 80 });
    expect(quotes).toEqual([]);
    expect(unavailable).toHaveLength(3);
  });

  it('formats BRL the Brazilian way', () => {
    expect(formatBRL(1234.5).replace(/\s/g, ' ')).toBe('R$ 1.234,50');
  });
});

describe('BrasilAPI tools (mocked fetch)', () => {
  it('normalizes the CEP and returns coordinates', async () => {
    const fetchMock = mockBrasilApi();
    const info = await fetchCep('01310-100');
    expect(fetchMock).toHaveBeenCalledWith('https://brasilapi.com.br/api/cep/v2/01310100', expect.anything());
    expect(info).toMatchObject({ city: 'São Paulo', coords: { lat: -23.5475, lon: -46.63611 } });
  });

  it('returns null for unknown CEPs', async () => {
    mockBrasilApi();
    expect(await fetchCep('00000-000')).toBeNull();
  });

  it('applies the road factor to the straight-line distance', async () => {
    mockBrasilApi();
    expect(await estimateDistance('01310100', '20040020')).toEqual({
      from: 'São Paulo/SP',
      to: 'Rio de Janeiro/RJ',
      distanceKm: 468,
      method: 'cep-coordinates',
    });
  });

  it('falls back to the state capital when coordinates are missing', async () => {
    mockBrasilApi();
    const d = await estimateDistance('01310100', '69005040');
    expect(d).toMatchObject({ method: 'state-capital-fallback' });
  });

  it('reports unknown CEPs instead of throwing', async () => {
    mockBrasilApi();
    expect(await estimateDistance('00000000', '01310100')).toEqual({ error: 'CEP not found: 00000000' });
  });
});
