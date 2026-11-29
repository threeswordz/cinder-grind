-- ACC01 synthetic mapping snapshot; no invented backfill for existing revisions.
ALTER TABLE gl_rule_revisions ADD COLUMN synthetic_mapping jsonb;
ALTER TABLE gl_rule_revisions ADD CONSTRAINT gl_synthetic_mapping_shape CHECK (
 synthetic_mapping IS NULL OR (
 source_type='SYNTHETIC_GENERAL' AND evidence_reference='DISPOSABLE_NATIVE_TEST_ONLY'
 AND jsonb_typeof(synthetic_mapping)='object'
 AND synthetic_mapping ? 'debitAccountIds' AND synthetic_mapping ? 'creditAccountIds'
 AND synthetic_mapping - 'debitAccountIds' - 'creditAccountIds' = '{}'::jsonb
 AND jsonb_typeof(synthetic_mapping->'debitAccountIds')='array'
 AND jsonb_typeof(synthetic_mapping->'creditAccountIds')='array'
 ));
-- Existing immutable rule revision trigger protects this snapshot.
