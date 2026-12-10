// Owned disposable SQLite evidence store for synthetic reference-correction rehearsal only.
// No externally supplied DB path, bank account, actor grant or operational settlement.
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {projectDispositionChains,dispositionIdentity} from './bank-disposition-chain.mjs';
const key=/^[A-Za-z0-9_-]{1,120}$/;
const fail=code=>{throw Error(code);};
export function createOwnedDispositionFixture(reviewCorrection,mode='normalized'){
 if(mode!=='normalized'&&mode!=='mapped')return fail('CORRECTION_EVIDENCE_REQUIRED');
 const dir=mkdtempSync(join(tmpdir(),'erp-bank-disposition-'));
 const path=join(dir,'fixture.sqlite');
 let db;
 const open=()=>{db=new DatabaseSync(path);db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE;');};
 try{
  open();db.exec(`CREATE TABLE receipt(operation_id TEXT PRIMARY KEY, before_pin TEXT NOT NULL UNIQUE, after_pin TEXT NOT NULL UNIQUE, evidence TEXT NOT NULL);
  CREATE TRIGGER receipt_immutable_update BEFORE UPDATE ON receipt BEGIN SELECT RAISE(ABORT,'immutable'); END;
  CREATE TRIGGER receipt_immutable_delete BEFORE DELETE ON receipt BEGIN SELECT RAISE(ABORT,'immutable'); END;`);
 }catch(e){db?.close();rmSync(dir,{recursive:true,force:true});throw e;}
 let closed=false;
 const alive=()=>{if(closed)fail('FIXTURE_CLOSED');};
 const read=()=>{alive();return db.prepare('SELECT operation_id,before_pin,after_pin,evidence FROM receipt ORDER BY operation_id').all().map(r=>({operationId:r.operation_id,beforePin:r.before_pin,afterPin:r.after_pin,evidence:JSON.parse(r.evidence)}));};
 return {
  record(operationId,input){
   alive();if(typeof operationId!=='string'||!key.test(operationId))return fail('OPERATION_ID_INVALID');
   const r=reviewCorrection(input);
   let identity;try{identity=dispositionIdentity(r,mode);}catch{return fail('CORRECTION_EVIDENCE_REQUIRED');}
   const {beforePin,afterPin}=identity;
   const evidence=JSON.stringify(r);
   db.exec('BEGIN IMMEDIATE');
   try{
    const old=db.prepare('SELECT before_pin,after_pin,evidence FROM receipt WHERE operation_id=?').get(operationId);
    if(old){if(old.before_pin!==beforePin||old.after_pin!==afterPin||old.evidence!==evidence)fail('OPERATION_REPLAY_CONFLICT');projectDispositionChains(read(),mode);db.exec('COMMIT');return {replayed:true,fixtureWrites:0,actualReconciliation:false};}
    if(db.prepare('SELECT 1 FROM receipt WHERE before_pin=? OR after_pin=?').get(beforePin,afterPin))fail('CORRECTION_ALREADY_RECORDED');
    projectDispositionChains([...read(),{operationId,beforePin:beforePin,afterPin:afterPin,evidence:r}],mode);
    db.prepare('INSERT INTO receipt(operation_id,before_pin,after_pin,evidence) VALUES(?,?,?,?)').run(operationId,beforePin,afterPin,evidence);
    const persisted=db.prepare('SELECT evidence FROM receipt WHERE operation_id=?').get(operationId);
    if(persisted?.evidence!==evidence)fail('FIXTURE_READBACK_MISMATCH');
    db.exec('COMMIT');return {replayed:false,fixtureWrites:1,actualReconciliation:false};
   }catch(e){db.exec('ROLLBACK');throw e;}
  },
  read,
  chains(){return projectDispositionChains(read(),mode);},
  reopen(){alive();db.close();open();const rows=read();projectDispositionChains(rows,mode);return rows;},
  close(){if(!closed){closed=true;try{db.close();}finally{rmSync(dir,{recursive:true,force:true});}}},
 };
}
