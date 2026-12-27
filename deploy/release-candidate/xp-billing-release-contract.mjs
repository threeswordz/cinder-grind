// Exact held XP/ACC03 source contract. Classification is not native admission.
// The historical classifier still receives and validates the exact predecessor bytes.
import assert from 'node:assert/strict';
import {admittedBusinessChanges} from './business-functions-release-contract.mjs';
import {admittedGlOperationalChanges} from './gl-operational-release-contract.mjs';
import {admittedProjectAccessChanges} from './project-access-release-contract.mjs';
import {admittedSiteChangeMigrations} from './site-change-release-contract.mjs';
import {allowanceMigration,stripHrAllowanceSchema,verifyAllowanceCandidateSource} from './hr-allowance-release-contract.mjs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
export const xpBillingPredecessor='2424f872344f226ed7fa02e185a6b230d9e22a35';
export const xpBillingPriorSchemaBlob='894865ba6bde1fe5f0bb1648783306de5a79af00';
export const xpBillingSchemaBlob='aa49c4c724d47cddab37a8dd70085cfaee0febca';
export const xpBillingChangedModels=Object.freeze(["Company","Supplier","UnitOfMeasure","Material","User","AuditLog","Project","Document","Warehouse","GoodsReceipt","GoodsReceiptItem","PurchaseOrder","PurchaseOrderLine","ClientInvoice","ReceivingDelivery","ReceivingDeliveryLine"]);
export const xpBillingAddedModels=Object.freeze(["XpCompanyAuthorityEpoch","XpReceivingCheckOrigin","XpReceivingCheckInvalidation","XpDeliveryRoot","XpDeliveryRootLine","XpRootDocumentOwner","XpDeliveryRootEvidence","XpRootCheck","XpChildVerifiedBinding","XpPoOperation","XpPoDispatchEvent","XpGrOriginalUnitPin","XpPoDispatchAttachment","ClientBillingConfirmation","ClientBillingIssuance"]);
export const xpBillingMigrationBlobs=Object.freeze({
  "20261130010000_xp_authority_epoch_foundation": "c1291f12603249b9d140d8911e00c1bd26bc8580",
  "20261130020000_xp_receiving_check_origin": "cb792c56f613b66513235e50394153638e46c21f",
  "20261130030000_xp_authority_writer_guards": "eff29169281319255f8b9a1c46a31f340cd2cd6f",
  "20261130040000_xp_authority_commit_proof": "579530ddf9bfc2e4ef176d32cfb8998787c1af90",
  "20261130050000_xp_finance_legacy_scope_hold": "d1c0efc0194b0ff7cfe6a78fd0ad290d436b1263",
  "20261130060000_xp_finance_payment_source_hold": "a7e375b2910dbfb6111b907cf53f29163cfae24d",
  "20261130070000_xp_receiving_root_identity": "7abdb3de3acbf662ea2c49ac175f07987b1b49d9",
  "20261130080000_xp_preserve_legacy_receiving_snapshot": "12e8d201b8629379d68583f6a5b81bb50daff4b3",
  "20261130090000_xp_allocation_identity_pins": "33e0051d8abb0243b4fa722a60251b1cd2a72202",
  "20261130100000_xp_root_document_proof": "bde384bf7ece1547d215cfe19699860b08105a2b",
  "20261130110000_xp_root_check_operation_receipt": "7f23d7a16be1341960b97752d224b8fb3671632f",
  "20261130120000_xp_root_check_final_proof": "d365c483f078d2088f49c47c03917bf777afe502",
  "20261130130000_xp_root_capture_immutability": "c6a470c64cf8fd584b22bc511e2880f56442a6c6",
  "20261130140000_xp_gr_ledger_final_proof": "0fa8a5977f57b71514f6decf23415c234e129a47",
  "20261130150000_xp_po_operation_receipt": "31a1d6deb03ab539ee047cf2af9532cbcc9572fa",
  "20261130160000_xp_po_lifecycle_receipts": "59ed88d4592ca6625c2df8277029f503f54af727",
  "20261130170000_xp_po_dispatch_evidence": "1789c113999d841c93cd9a044b3bbd7733692e8f",
  "20261130180000_xp_po_integrity_proof": "728c913b8eaabffc622aae79c3c8c3638b354be9",
  "20261130190000_xp_root_capture_receipt": "7d2ebf93832bd9fa990bb567d9a4a3129972d2eb",
  "20261130200000_xp_root_evidence_receipt": "ed54cf094f8e7829a5fb26ec2d3ab8f37b0c1b51",
  "20261130210000_xp_legacy_guard_compatibility": "f51c396cd657bd40365d2423ef8b9e9ad8438be5",
  "20261130220000_xp_nullable_header_held": "46d07dd0d03286bd43da99d8935904498f3e7c6a",
  "20261130223000_xp_legacy_acl_branch_isolation": "b25d84cff99d1039cccaad9d2f3b8a6a02413e26",
  "20261130230000_xp_gr_mixed_uom_proof": "f1b48b532f247e0e262b4ac65703ea16aa01bb30",
  "20261130231000_xp_gr_original_unit_pin": "5ee1b4cf24d89baeca7e9c2ba9245aea0d168a6e",
  "20261130232000_xp_gr_terminal_replay": "4c522b6ec291f867cbf903c941d022f80cf3cb88",
  "20261130233000_xp_dispatch_hold_trigger_order": "a8791e346855b2207f3990ddb9c1339e923524c8",
  "20261201001000_xp_po_edit_receipts": "196d453367172e6b2f6ed25c6d19ef3e31824a32",
  "20261201002000_xp_po_dispatch_attachments": "c42af61e478588eb6673d3737d09407c9ed6d958",
  "20261201003000_xp_root_lifecycle_receipts": "decf4b99c7d6d9a18c039939afbfc69a73be9c52",
  "20261201004000_xp_po_scope_guard_order": "35c233160d5a56d33db757544b60973ddc31e1d2",
  "20261201005000_xp_incomplete_draft_minimum": "5c21901bd156339e1cc8fc0ba65e5f9b37c8637c",
  "20261201010000_xp_receiving_snapshot_scope": "21c669b6a58649da42fa42d6ffb9f23b3d314b68",
  "20261201120000_xp_check_origin_provenance": "4cfe1fd66fcd308c046367edd18d68ddf17eb744",
  "20261202120000_xp_private_check_capability": "cafbead5f5f0a5c392a4220655d5e052b635801b",
  "20261203130000_client_billing_confirmation_evidence": "297ff47d6181a5b5c6c4ff9c2f82b7f848444eb1",
  "20261203220000_client_billing_issuance_held": "28e711e66a182e8e54139ff56762516f50ecfe3e",
  "20261204030000_client_billing_issuance_apply_search_path": "ba631ac9542fe7081ee0835515f84d47daa99b8c",
  "20261204140500_client_receipt_issuance_transition_guard": "dddfad3aceb4925ef457b5965793446facd0ec87",
  "20261205014000_client_receipt_selected_confirmation_integrity": "66c685e35ed30b4857ec124f2acdf55fea7c55aa"
});
const schemaPath='apps/api/prisma/schema.prisma';
const pattern=/^model (\w+) \{[\s\S]*?^\}/gm;
const blob=input=>{const bytes=Buffer.isBuffer(input)?input:Buffer.from(input);return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');};
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'});
const modelMap=text=>new Map([...text.matchAll(pattern)].map(m=>[m[1],m[0]]));
export function stripXpBillingSchema(schema){
 if(!/\b(?:Xp[A-Z][A-Za-z]+|ClientBillingConfirmation|ClientBillingIssuance)\b/.test(schema))return {text:schema,present:false};
 assert.equal(blob(schema),xpBillingSchemaBlob,'Unknown/partial XP and billing schema layer');
 const old=git('show',xpBillingPredecessor+':'+schemaPath);
 assert.equal(blob(old),xpBillingPriorSchemaBlob,'Frozen predecessor schema drift');
 const before=modelMap(old),after=modelMap(schema);
 assert.deepEqual([...before.keys()].filter(k=>before.get(k)!==after.get(k)),xpBillingChangedModels);
 assert.deepEqual([...after.keys()].filter(k=>!before.has(k)),xpBillingAddedModels);
 assert.ok([...before.keys()].every(k=>after.has(k)),'Historical model removal');
 const boundary='\n// XP-D01 dormant authority-fence storage.';
 const cut=schema.indexOf(boundary);
 assert.ok(cut>0&&schema.indexOf(boundary,cut+1)<0,'Exact XP suffix boundary');
 const restored=schema.slice(0,cut).replace(pattern,(block,name)=>xpBillingChangedModels.includes(name)?before.get(name):block);
 assert.equal(restored,old,'Non-XP/billing predecessor bytes changed');
 return {text:restored,present:true};
}
export function verifyXpBillingMigrationSource(names,expectedNew,read=readFileSync){
 const present=names.filter(n=>Object.hasOwn(xpBillingMigrationBlobs,n));
 assert.equal(new Set(present).size,present.length,'Duplicate XP/billing migration');
 assert.equal(present.length,expectedNew?Object.keys(xpBillingMigrationBlobs).length:0,'Partial/unapproved XP/billing migration group');
 if(expectedNew)for(const [name,expected] of Object.entries(xpBillingMigrationBlobs)){
   const path='apps/api/prisma/migrations/'+name+'/migration.sql';
   assert.equal(blob(read(path)),expected,'Changed XP/billing migration '+name);
 }
}
// Source-delta proof for the exact R16 candidate. Never substitutes for installed
// catalog, historical row/permission preservation, rollback, restricted runtime
// or systemd-signer proof.
export function verifyXpBillingCandidateSource(){
 const changes=git('diff','--name-status','--no-renames',xpBillingPredecessor,'HEAD','--','apps/api/prisma/migrations').trim().split('\n');
 const expected=Object.keys(xpBillingMigrationBlobs).sort().map(n=>'A\tapps/api/prisma/migrations/'+n+'/migration.sql');
 const allowance=stripHrAllowanceSchema(readFileSync(schemaPath,'utf8'));
 if(allowance.present)verifyAllowanceCandidateSource();
 assert.deepEqual(changes.sort(),[...expected,...(allowance.present?['A\tapps/api/prisma/migrations/'+allowanceMigration+'/migration.sql']:[]),...admittedGlOperationalChanges(changes),...admittedBusinessChanges(changes),...admittedProjectAccessChanges(changes),...admittedSiteChangeMigrations(changes)].sort(),'Only exact XP and separately verified HR allowance, operational GL and Project access and Site change migration additions are admitted');
 verifyXpBillingMigrationSource(Object.keys(xpBillingMigrationBlobs),true);
 assert.equal(stripXpBillingSchema(allowance.text).present,true);
 return {sourceContract:'PASS',historicalPreservation:false,releaseAdmission:false,migrations:expected.length};
}

// The original rehearsal mode continues to describe the historical schema
// layers. Match the companion XP/billing receipt to the actual candidate tree.
export function assertXpBillingRehearsalEvidence(evidence, expectedTree, requiresLayer) {
 const names=evidence.migrationNames?.filter(name=>Object.hasOwn(xpBillingMigrationBlobs,name))??[];
 if(!requiresLayer){
  assert.equal(names.length,0,'Unexpected XP/billing rehearsal migrations');
  assert.equal(evidence.xpBilling,undefined,'Unexpected XP/billing rehearsal receipt');
  return;
 }
 assert.deepEqual(names.sort(),Object.keys(xpBillingMigrationBlobs).sort(),'Incomplete XP/billing rehearsal migrations');
 assert.match(expectedTree,/^[a-f0-9]{40}$/,'Missing exact XP/billing release tree');
 assert.deepEqual(evidence.xpBilling,{
  releaseTree:expectedTree,historicalPreservation:'PASS',rollbackPreservation:'PASS',restrictedRuntimeAcceptance:'PASS',
 },'Missing exact XP/billing historical or restricted runtime receipt');
}
