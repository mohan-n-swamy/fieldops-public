#!/usr/bin/env bash
# Apply the backend/src/db/migrations/*.sql files this database has not had yet, in name order. Stops at the first error.
# Applied file names are kept in fo_meta.migration (its own schema, so the public table count stays the schema's).
# Each file and its record commit together (psql --single-transaction), so a failed file leaves no trace.
# A database that already has tables but no record is refused, unless BASELINE=<file name> says which file it is at:
#   BASELINE=0008_s1_gaps.sql  records 0001..0008 as applied without running them, then applies the rest.
# The connecting role must be a superuser or hold CREATEROLE: 0001 creates the module roles and the btree_gist extension.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required. Set DATABASE_URL to the target PostgreSQL connection string before running migrations.}"
q() { psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -Atqc "$1"; }
dir="$(dirname "$0")/migrations"
tracked=$(q "select count(*) from information_schema.tables where table_schema = 'fo_meta' and table_name = 'migration'")
if [ "$tracked" = "0" ]; then
  n=$(q "select count(*) from information_schema.tables where table_schema = 'public'")
  if [ "$n" != "0" ] && [ -z "${BASELINE:-}" ]; then echo "STOP: database has $n tables and no migration record. Use a fresh database, or set BASELINE=<last applied file>." >&2; exit 2; fi
  if [ -n "${BASELINE:-}" ] && [ ! -f "$dir/$BASELINE" ]; then echo "STOP: BASELINE=$BASELINE is not a migration file." >&2; exit 2; fi
  q "create schema fo_meta; create table fo_meta.migration (name text primary key, applied_at timestamptz not null default now())"
  if [ -n "${BASELINE:-}" ]; then
    for f in "$dir"/*.sql; do b=$(basename "$f"); [[ "$b" > "$BASELINE" ]] && break; q "insert into fo_meta.migration (name) values ('$b')"; echo "baseline $b"; done
  fi
elif [ -n "${BASELINE:-}" ]; then echo "STOP: BASELINE given but this database already has a migration record." >&2; exit 2
fi
for f in "$dir"/*.sql; do
  b=$(basename "$f")
  [ "$(q "select count(*) from fo_meta.migration where name = '$b'")" = "1" ] && continue
  echo "applying $f"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q --single-transaction -f "$f" -c "insert into fo_meta.migration (name) values ('$b')"
done
