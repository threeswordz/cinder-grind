import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertShortMainTarget} from './ci-short-main-runtime.mjs';

const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'threeswordz/cinder-grind',GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/main',DATABASE_URL:'postgresql://construction_erp:construction_erp_dev_only@localhost:5432/construction_erp?schema=public',POSTGRES_SERVICE_ID:'a'.repeat(64)};

test('short main restricted role provisioning only accepts exact disposable hosted main service',()=>{
  assert.doesNotThrow(()=>assertShortMainTarget(env));
  for(const [key,value] of Object.entries({GITHUB_ACTIONS:'false',GITHUB_REPOSITORY:'other/repo',GITHUB_EVENT_NAME:'pull_request',GITHUB_REF:'refs/heads/feature',DATABASE_URL:'postgresql://owner:secret@remote.example/production',POSTGRES_SERVICE_ID:'bad',XP_MIGRATION_DATABASE_URL:'present'})){
    assert.throws(()=>assertShortMainTarget({...env,[key]:value}),/SHORT_MAIN_DISPOSABLE_RUNTIME_TARGET_REQUIRED/);
  }
  assert.throws(()=>assertShortMainTarget({...env,POSTGRES_SERVICE_ID:undefined}),/SHORT_MAIN_DISPOSABLE_RUNTIME_TARGET_REQUIRED/);
  assert.throws(()=>assertShortMainTarget({...env,DATABASE_URL:env.DATABASE_URL.replace('/construction_erp?','/retained?')}),/SHORT_MAIN_DISPOSABLE_RUNTIME_TARGET_REQUIRED/);
});
