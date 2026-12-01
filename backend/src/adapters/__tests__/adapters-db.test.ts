// Needs DATABASE_URL: an EMPTY scratch Postgres with every C01 migration (0001 to 0008) applied. STOP if unset. Every test rolls back.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { connect, fixtures, type Fx } from '../../../test/helpers';
import { loadSettings, pgConsentGate } from '../index';

let db: Client; let f: Fx;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });
beforeEach(async () => { await db.query('begin'); f = await fixtures(db); });
afterEach(async () => { await db.query('rollback'); });

// Test-input numbers only. They live in this file and are rolled back.
const put = (key: string, value: unknown, from: string, to: string | null, o: { branch?: string; state?: number } = {}) =>
  db.query(
    `insert into setting (setting_id, org_ref, scope_kind, branch_ref, key, value, unit, provenance, effective_from, effective_to, created_at, created_by, state)
     values ($1, $2, $3, $4, $5, $6::jsonb, 'm', 2, $7, $8, now(), $9, $10)`,
    [randomUUID(), f.org, o.branch ? 2 : 1, o.branch ?? null, key, JSON.stringify(value), from, to, f.actor, o.state ?? 6302]);

describe('loadSettings', () => {
  it('binds the row effective at the asked instant', async () => {
    await put('geo_accuracy_max_m', 50, '2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z', { state: 6303 });
    await put('geo_accuracy_max_m', 80, '2026-06-01T00:00:00Z', null);
    expect((await loadSettings(db, f.org, null, '2026-03-01T00:00:00Z')).num('geo_accuracy_max_m')).toBe(50);
    expect((await loadSettings(db, f.org, null, '2026-07-01T00:00:00Z')).num('geo_accuracy_max_m')).toBe(80);
  });
  it('before the first row: undefined', async () => {
    await put('geo_accuracy_max_m', 50, '2026-01-01T00:00:00Z', null);
    expect((await loadSettings(db, f.org, null, '2025-12-31T00:00:00Z')).num('geo_accuracy_max_m')).toBeUndefined();
  });
  it('unset key: undefined', async () => expect((await loadSettings(db, f.org, null, '2026-07-01T00:00:00Z')).num('face_match_min')).toBeUndefined());
  it('a branch row beats the org row; another branch does not', async () => {
    await put('geo_tolerance_m', 20, '2026-01-01T00:00:00Z', null);
    await put('geo_tolerance_m', 35, '2026-01-01T00:00:00Z', null, { branch: f.branch });
    expect((await loadSettings(db, f.org, f.branch, '2026-02-01T00:00:00Z')).num('geo_tolerance_m')).toBe(35);
    expect((await loadSettings(db, f.org, randomUUID(), '2026-02-01T00:00:00Z')).num('geo_tolerance_m')).toBe(20);
  });
  it('a list key reads as a string list; a number key rejects a non-integer', async () => {
    await put('name_noise_tokens', ['mr', 'shri'], '2026-01-01T00:00:00Z', null);
    await put('geo_max_speed_mps', 1.5, '2026-01-01T00:00:00Z', null);
    const s = await loadSettings(db, f.org, null, '2026-02-01T00:00:00Z');
    expect(s.list('name_noise_tokens')).toEqual(['mr', 'shri']);
    expect(s.num('geo_max_speed_mps')).toBeUndefined();
  });
});

describe('pgConsentGate', () => {
  const NOW = '2026-02-01T00:00:00Z';
  const consent = async (o: { purpose?: number; state?: number; decision?: number | null; expires?: string | null; staff?: string } = {}) => {
    const id = randomUUID(); const state = o.state ?? 2302; const decision = o.decision === undefined ? 1 : o.decision;
    await db.query(
      `insert into consent_record (consent_id, staff_ref, purpose, notice_ref, language, decision, decided_at, expires_at, request_id, state, created_at, created_by)
       values ($1, $2, $3, $4, 'en', $5, $6, $7, $8, $9, now(), $10)`,
      [id, o.staff ?? f.staff, o.purpose ?? 1, randomUUID(), decision, decision === null ? null : NOW, o.expires ?? null, randomUUID(), state, f.actor]);
    return id;
  };
  const gate = () => pgConsentGate(db, () => NOW);
  it('granted, right staff, right purpose: true', async () => expect(await gate().isGranted(f.staff, await consent(), 'identity')).toBe(true));
  it('purpose face needs a face_match consent', async () => {
    const id = await consent({ purpose: 1 });
    expect(await gate().isGranted(f.staff, id, 'face')).toBe(false);
  });
  it('another staff member is refused', async () => expect(await gate().isGranted(randomUUID(), await consent(), 'identity')).toBe(false));
  it('declined (2303) is refused', async () => expect(await gate().isGranted(f.staff, await consent({ state: 2303, decision: 2 }), 'identity')).toBe(false));
  it('expired is refused', async () => expect(await gate().isGranted(f.staff, await consent({ expires: '2026-01-15T00:00:00Z' }), 'identity')).toBe(false));
  it('unknown consent id is refused', async () => expect(await gate().isGranted(f.staff, randomUUID(), 'identity')).toBe(false));
});
