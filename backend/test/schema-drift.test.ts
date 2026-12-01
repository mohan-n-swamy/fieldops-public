import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Client } from 'pg';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { TABLES } from '../src/db/schema';
import { connect } from './helpers';

// schema.ts is the frozen contract C02 to C12 read. It must match the migrations: same tables, same columns, same nullability.
const TYPE: Record<string, string> = {
  PgUUID: 'uuid', PgText: 'text', PgInteger: 'integer', PgSmallInt: 'smallint', PgBigInt53: 'bigint', PgBoolean: 'boolean',
  PgDateString: 'date', PgTime: 'time without time zone', PgJsonb: 'jsonb', PgTimestampString: 'timestamp with time zone', PgCustomColumn: 'bytea',
};
let db: Client;
beforeAll(async () => { db = await connect(); });
afterAll(async () => { await db.end(); });

describe('schema.ts matches the database', () => {
  it('covers all 54 tables with the same columns, types and nullability', async () => {
    const r = await db.query(`select table_name, column_name, data_type, is_nullable from information_schema.columns where table_schema = 'public'`);
    const dbCols = new Map(r.rows.map((x) => [`${x.table_name}.${x.column_name}`, x]));
    expect(Object.keys(TABLES).length).toBe(54);
    let count = 0;
    for (const t of Object.values(TABLES)) {
      const cfg = getTableConfig(t);
      for (const c of cfg.columns) {
        const row = dbCols.get(`${cfg.name}.${c.name}`);
        expect(row, `${cfg.name}.${c.name} missing in database`).toBeDefined();
        const want = c.columnType === 'PgArray' ? 'ARRAY' : TYPE[c.columnType];
        expect(want, `${cfg.name}.${c.name} unmapped type ${c.columnType}`).toBeDefined();
        expect(row!.data_type, `${cfg.name}.${c.name} type`).toBe(want);
        expect(row!.is_nullable === 'NO', `${cfg.name}.${c.name} notNull`).toBe(c.notNull);
        dbCols.delete(`${cfg.name}.${c.name}`);
        count++;
      }
    }
    expect([...dbCols.keys()], 'database columns missing from schema.ts').toEqual([]);
    expect(count).toBeGreaterThan(400);
  });
});
