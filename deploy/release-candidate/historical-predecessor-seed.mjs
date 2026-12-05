// Seed only the exact historical columns, before applying successor migrations.
// Fixed SQL and bound values; no current-client model writes or trigger bypass.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {safeHistoricalDiagnostic} from './xp-billing-historical-diagnostic.mjs';
export async function seedHistoricalPredecessor(db,kind){
 assert.ok(['receiving','fm03'].includes(kind));
 const receiving=kind==='receiving';
 const [{name}]=await db.$queryRawUnsafe('SELECT current_database() AS name');
 assert.match(name,new RegExp('^'+kind+'_[a-f0-9]{32}$'));
 const ids=Object.fromEntries(['company','customer','supplier','user','project','warehouse','po','gr','report','issue'].map(k=>[k,randomUUID()]));
 const code=(receiving?'RC-PRE-':'FM3-PRE-')+ids.company;
 const companyName=receiving?'Synthetic populated receiving predecessor':'Synthetic populated predecessor';
 const observation=receiving?'Retained issue observation before receiving':'Retained issue observation before FM03';
 let phase='TRANSACTION';
 try{
  await db.$transaction(async tx=>{
   async function insert(stage,sql,...args){phase=stage;assert.equal(await tx.$executeRawUnsafe(sql,...args),1);}
   await insert('COMPANY',"INSERT INTO companies(id,company_code,company_name,base_currency_code,updated_at) VALUES ($1::uuid,$2,$3,'THB',now())",ids.company,code,companyName);
   await insert('CUSTOMER',"INSERT INTO customers(id,company_id,customer_code,customer_name,updated_at) VALUES ($1::uuid,$2::uuid,'PRE','Synthetic predecessor customer',now())",ids.customer,ids.company);
   if(receiving)await insert('SUPPLIER',"INSERT INTO suppliers(id,company_id,supplier_code,supplier_name,updated_at) VALUES ($1::uuid,$2::uuid,'PRE','Synthetic predecessor supplier',now())",ids.supplier,ids.company);
   await insert('USER',"INSERT INTO users(id,company_id,email,display_name,password_hash,updated_at) VALUES ($1::uuid,$2::uuid,$3,'Synthetic predecessor','unusable-synthetic-fixture',now())",ids.user,ids.company,ids.user+'@example.invalid');
   await insert('PROJECT',"INSERT INTO projects(id,company_id,customer_id,project_code,project_name,contract_value,contract_currency_code,planned_start_date,planned_completion_date,updated_at) VALUES ($1::uuid,$2::uuid,$3::uuid,'PRE','Preserved predecessor',0,'THB','2026-01-01'::date,'2026-12-31'::date,now())",ids.project,ids.company,ids.customer);
   if(receiving){
    await insert('WAREHOUSE',"INSERT INTO warehouses(id,company_id,project_id,warehouse_code,warehouse_name,is_site_warehouse,updated_at) VALUES ($1::uuid,$2::uuid,$3::uuid,'PRE','Predecessor store',true,now())",ids.warehouse,ids.company,ids.project);
    await insert('PO',"INSERT INTO purchase_orders(id,company_id,project_id,supplier_id,po_number,currency_code,created_by_user_id,updated_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'PRE-PO','THB',$5::uuid,now())",ids.po,ids.company,ids.project,ids.supplier,ids.user);
    await insert('GR',"INSERT INTO goods_receipts(id,company_id,project_id,supplier_id,purchase_order_id,warehouse_id,receipt_number,created_by_user_id,updated_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::uuid,'PRE-GR',$7::uuid,now())",ids.gr,ids.company,ids.project,ids.supplier,ids.po,ids.warehouse,ids.user);
   }
   await insert('REPORT',"INSERT INTO daily_site_reports(id,company_id,project_id,created_by_user_id,report_date,updated_at) VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,'2026-11-14'::date,now())",ids.report,ids.company,ids.project,ids.user);
   await insert('ISSUE','INSERT INTO daily_site_report_issues(id,report_id,issue_text) VALUES ($1::uuid,$2::uuid,$3)',ids.issue,ids.report,observation);
   phase='COMMIT';
  });
 }catch(e){
  console.error(kind.toUpperCase()+'_PREDECESSOR_SEED_FAILED_PHASE='+phase);
  for(const line of safeHistoricalDiagnostic(e))console.error(line);
  throw e;
 }
}
