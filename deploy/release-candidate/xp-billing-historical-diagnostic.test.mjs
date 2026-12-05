import test from 'node:test';
import assert from 'node:assert/strict';
import {safeHistoricalDiagnostic} from './xp-billing-historical-diagnostic.mjs';
test('allowlisted migration and SQLSTATE diagnostics never expose raw private values',()=>{
 const r=safeHistoricalDiagnostic({status:1,stderr:'postgresql://private:secret@127.0.0.1/db\nError: P3018\nMigration name: 20261130010000_xp_authority_epoch_foundation\nDatabase error code: 23514\nprivate row'});
 assert.deepEqual(r,['XP_BILLING_HISTORICAL_PRISMA_CODE=P3018','XP_BILLING_HISTORICAL_SQLSTATE=23514','XP_BILLING_HISTORICAL_MIGRATION=20261130010000_xp_authority_epoch_foundation','XP_BILLING_HISTORICAL_CHILD_EXIT=1']);
 assert.deepEqual(safeHistoricalDiagnostic({code:'P2010',meta:{code:'42P01',message:'secret'}}),['XP_BILLING_HISTORICAL_PRISMA_CODE=P2010','XP_BILLING_HISTORICAL_SQLSTATE=42P01']);
 assert.deepEqual(safeHistoricalDiagnostic({message:'postgresql://private:secret',stderr:'ERROR: 23502: private SQL'}),['XP_BILLING_HISTORICAL_SQLSTATE=23502']);
 assert.deepEqual(safeHistoricalDiagnostic({code:'ENOENT',path:'/secret'}),['XP_BILLING_HISTORICAL_OS_CODE=ENOENT']);
 assert.deepEqual(safeHistoricalDiagnostic({stderr:'arbitrary private row'}),[]);
});

test('only exact known invoice guard diagnostics are emitted',()=>{
 assert.deepEqual(safeHistoricalDiagnostic({stderr:'ERROR: P0001: CLIENT_INVOICE_NUMBER_PERIOD_MISMATCH\nprivate row'}),['XP_BILLING_HISTORICAL_SQLSTATE=P0001','XP_BILLING_HISTORICAL_SEED_GUARD=CLIENT_INVOICE_NUMBER_PERIOD_MISMATCH']);
});
