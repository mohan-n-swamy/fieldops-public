// Browser WebCrypto adapter + RFC 9562 UUIDv7 generator (replaces expo-crypto and uuid).

export const CryptoDigestAlgorithm = { SHA256: 'SHA-256' } as const;

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, '0');
  return out;
}

export async function digest(_algo: string, data: ArrayBuffer): Promise<ArrayBuffer> {
  return globalThis.crypto.subtle.digest('SHA-256', data);
}

export async function digestStringAsync(_algo: string, text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  return toHex(await globalThis.crypto.subtle.digest('SHA-256', bytes));
}

export function getRandomBytes(size: number): Uint8Array {
  const out = new Uint8Array(size);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function randomUUID(): string {
  return globalThis.crypto.randomUUID();
}

/** RFC 9562 UUIDv7: 48-bit Unix ms timestamp + version 7 + 12-bit rand_a + variant 10 + 62-bit rand_b. */
export function uuidv7(nowMs: number = Date.now()): string {
  const b = getRandomBytes(16);
  let ts = BigInt(Math.max(0, Math.floor(nowMs)));
  for (let i = 5; i >= 0; i--) {
    b[i] = Number(ts & 0xffn);
    ts >>= 8n;
  }
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = toHex(b.buffer as ArrayBuffer);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
