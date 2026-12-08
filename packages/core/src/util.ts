/** Remove control characters the panel puts into its JSON, then parse. Returns the input text if it is not JSON. */
export function parseLupusecJson(text: unknown): unknown {
  if (typeof text !== 'string') return text;
  const cleaned = text.replace(/\r/g, '').replace(/\n/g, '').replace(/\t/g, ' ').replace(/\f/g, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    return text;
  }
}

export function toBool(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  const n = Number(value);
  return Number.isNaN(n) ? undefined : n !== 0;
}

export function toNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isNaN(n) ? undefined : n;
}

/** Extract the number following a `{WEB_MSG_<key>}` token in a status string. */
export function msgNumber(status: unknown, key: string): number | undefined {
  if (typeof status !== 'string') return undefined;
  const m = new RegExp(`\\{WEB_MSG_${key}\\}\\s*(-?[\\d.]+)`).exec(status);
  return m ? Number(m[1]) : undefined;
}

export function round(value: number, step: number): number {
  const inv = 1 / step;
  return Math.round(value * inv) / inv;
}

/** Lupusec 0..254 to 0..360 degrees. */
export const hueToDegree = (v: number): number => Math.floor((360 * v) / 254);
/** Lupusec 0..254 to 0..100 percent. */
export const satToPercent = (v: number): number => Math.floor((100 * v) / 254);
/** Lupusec colour temperature value (169..500) to Kelvin (as in iobroker.lupusec). */
export function ctempToKelvin(v: number): number {
  const m = (2200 - 6500) / (500 - 169);
  const b = 6500 - m * 169;
  return Math.floor(m * v + b);
}

/** 0..360 degrees to Lupusec 0..254. */
export const degreeToHue = (v: number): number => Math.floor((254 * v) / 360);
/** 0..100 percent to Lupusec 0..254. */
export const percentToSat = (v: number): number => Math.floor((254 * v) / 100);
/** Kelvin (2200..6500) to the Lupusec colour temperature value (169..500, as in iobroker.lupusec). */
export function kelvinToCtemp(k: number): number {
  const m = (500 - 169) / (2200 - 6500);
  const b = 500 - m * 2200;
  return Math.min(500, Math.max(169, Math.floor(m * k + b)));
}
