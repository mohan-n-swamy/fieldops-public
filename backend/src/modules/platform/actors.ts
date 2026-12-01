// System actors (rule 11 items 3 and 6). One system_actor row per background job, seeded by C01 0007 with a database-minted id.
// Code never types an actor UUID: it reads the row by name, in the caller's transaction (every module role reads through fo_reader).
import type { Tx, Uuid } from './audit';

/** The job names. C01 0007 seeds the first four; 'sync' is C02's schema request (see "Schema request to C01"). */
export type SystemActorName = 'onboarding' | 'dayledger' | 'retention' | 'reports' | 'sync';

export class SystemActorMissing extends Error {
  constructor(public actor_name: string) { super(`system_actor_missing: ${actor_name}`); this.name = 'SystemActorMissing'; }
}

/** The actor_id of the system_actor row with this name. Throws SystemActorMissing when the row does not exist (STOP: never invent one). */
export async function systemActor(tx: Tx, name: SystemActorName): Promise<Uuid> {
  const r = await tx.query<{ actor_id: Uuid }>('select actor_id from system_actor where name = $1', [name]);
  const id = r.rows[0]?.actor_id;
  if (!id) throw new SystemActorMissing(name);
  return id;
}
