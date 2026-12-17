import rates from './rates.json' with { type: 'json' };

export type Coords = { lat: number; lon: number };

export function haversineKm(a: Coords, b: Coords): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

// ponytail: straight line x 1.3 approximates road distance in Brazil; swap for a routing API if precision matters.
export const ROAD_FACTOR = 1.3;

/** Fallback when BrasilAPI has no coordinates for a CEP: the state capital. */
export const UF_CAPITALS: Record<string, Coords> = {
  AC: { lat: -9.97, lon: -67.81 }, AL: { lat: -9.67, lon: -35.74 }, AM: { lat: -3.1, lon: -60.03 },
  AP: { lat: 0.03, lon: -51.07 }, BA: { lat: -12.97, lon: -38.5 }, CE: { lat: -3.72, lon: -38.54 },
  DF: { lat: -15.78, lon: -47.93 }, ES: { lat: -20.32, lon: -40.34 }, GO: { lat: -16.69, lon: -49.26 },
  MA: { lat: -2.53, lon: -44.3 }, MG: { lat: -19.92, lon: -43.94 }, MS: { lat: -20.44, lon: -54.65 },
  MT: { lat: -15.6, lon: -56.1 }, PA: { lat: -1.46, lon: -48.5 }, PB: { lat: -7.12, lon: -34.86 },
  PE: { lat: -8.05, lon: -34.88 }, PI: { lat: -5.09, lon: -42.8 }, PR: { lat: -25.43, lon: -49.27 },
  RJ: { lat: -22.91, lon: -43.18 }, RN: { lat: -5.79, lon: -35.21 }, RO: { lat: -8.76, lon: -63.9 },
  RR: { lat: 2.82, lon: -60.67 }, RS: { lat: -30.03, lon: -51.23 }, SC: { lat: -27.6, lon: -48.55 },
  SE: { lat: -10.91, lon: -37.07 }, SP: { lat: -23.55, lon: -46.63 }, TO: { lat: -10.18, lon: -48.33 },
};

export type Parcel = { distanceKm: number; weightKg: number; lengthCm: number; widthCm: number; heightCm: number };

export type Quote = {
  carrier: string;
  priceBRL: number;
  formatted: string;
  days: number;
  chargeableWeightKg: number;
};

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const formatBRL = (v: number) => brl.format(v);

/** Prices a parcel against every carrier. Chargeable weight = max(real, cubic). */
export function quote(p: Parcel): { quotes: Quote[]; unavailable: { carrier: string; reason: string }[] } {
  const quotes: Quote[] = [];
  const unavailable: { carrier: string; reason: string }[] = [];
  const m3 = (p.lengthCm * p.widthCm * p.heightCm) / 1e6;

  for (const c of rates.carriers) {
    const chargeable = Math.ceil(Math.max(p.weightKg, m3 * c.cubicFactorKgM3) * 10) / 10;
    const band = c.bands.find((b) => p.distanceKm <= b.upToKm);
    if (chargeable > c.maxWeightKg) {
      unavailable.push({ carrier: c.name, reason: `chargeable weight ${chargeable} kg exceeds ${c.maxWeightKg} kg` });
    } else if (!band) {
      unavailable.push({ carrier: c.name, reason: `does not serve ${Math.round(p.distanceKm)} km` });
    } else {
      const priceBRL = Math.round((band.baseBRL + band.perKgBRL * chargeable) * 100) / 100;
      quotes.push({ carrier: c.name, priceBRL, formatted: formatBRL(priceBRL), days: band.days, chargeableWeightKg: chargeable });
    }
  }
  quotes.sort((a, b) => a.priceBRL - b.priceBRL);
  return { quotes, unavailable };
}
