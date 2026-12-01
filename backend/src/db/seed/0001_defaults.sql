-- Seed the rule 6 defaults for ONE existing org. The values and the logic live in seed_org_defaults() (0007_s1_support.sql, wrapped by 0008_s1_gaps.sql).
-- Run:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -o /dev/null \
--         -c "select set_config('fieldops.org_id', '<org uuid>', false), set_config('fieldops.seed_actor', '<actor uuid>', false)" \
--         -f backend/src/db/seed/0001_defaults.sql
-- Safe to run twice. STOPs when the ids are not set or the org does not exist.
select seed_org_defaults(nullif(current_setting('fieldops.org_id', true), '')::uuid,
                         nullif(current_setting('fieldops.seed_actor', true), '')::uuid);
