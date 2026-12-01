/** UUID v7 (RFC 9562): 48-bit unix ms, version 7, random rest. Time-ordered, so keys sort by creation. */
export function uuidv7(now: number = Date.now(), rnd: (n: number) => Uint8Array = n => crypto.getRandomValues(new Uint8Array(n))): string {
  const b = rnd(16);
  let t = BigInt(now);
  for (let i = 5; i >= 0; i--) { b[i] = Number(t & 0xffn); t >>= 8n; }
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
