// D-KYC (2026-11-12): KYC is PAN and bank account only, checked by a person. No screen source may name Aadhaar, EPFO, DigiLocker or a KYC vendor.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const walk = (d: string): string[] => readdirSync(d).flatMap(f => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
describe('web source', () => {
  it('never names a service the product does not use', () => {
    const files = walk(path.resolve(__dirname, '..')).filter(f => /\.(tsx?|css)$/.test(f) && !/\.test\./.test(f));
    const hits = files.flatMap(f => (readFileSync(f, 'utf8').match(/aadhaar|epfo|digilocker|kyc vendor|identity vendor/gi) ?? []).map(m => `${path.relative(process.cwd(), f)}: ${m}`));
    expect(hits).toEqual([]);
    expect(files.length).toBeGreaterThan(40);
  });
});
