import test from 'node:test';
import assert from 'node:assert/strict';
import {assertKeylessArchiveListing} from './xp-check-keyless-archive.mjs';
const header=';     Archive created at 2026-12-02 12:00:00 UTC';
const legacy=[';','; Archive Contents',header,'42; 1259 123 TABLE public users postgres','88; 0 123 TABLE DATA public users postgres'];
test('legacy and successor DDL-only key tables remain recoverable',async()=>{
 await assertKeylessArchiveListing(legacy);
 await assertKeylessArchiveListing([...legacy,'49; 1259 543 TABLE xp_check_private signing_keys postgres','90; 0 777 TABLE DATA public xp_receiving_check_origins postgres']);
});
test('key TABLE DATA is rejected even when empty; complete listing is consumed',async()=>{
 let consumed=false;
 async function* listing(){yield* legacy;yield '  95; 0 543 TABLE DATA xp_check_private signing_keys postgres';yield '96; 0 123 TABLE DATA public projects postgres';consumed=true;}
 await assert.rejects(assertKeylessArchiveListing(listing()),/XP_CHECK_ARCHIVE_HOLD/);
 assert.equal(consumed,true);
});
test('unrelated names are not confused with the exact private key table',async()=>{
 await assertKeylessArchiveListing([...legacy,'91; 0 1 TABLE DATA public signing_keys postgres','92; 0 2 TABLE DATA xp_check_private signing_keys_history postgres']);
});
test('empty, truncated or non-TOC input fails closed',async()=>{
 for(const lines of [[],[header],['not a dump'],['1; 0 1 TABLE DATA public users postgres']])await assert.rejects(assertKeylessArchiveListing(lines),/XP_CHECK_ARCHIVE_HOLD/);
});
