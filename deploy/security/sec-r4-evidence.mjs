import assert from 'node:assert/strict';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function assertTarget(env){
 let u;try{u=new URL(env.DATABASE_URL??'');}catch{throw Error('TARGET_HOLD');}
 assert.ok(env.NODE_ENV==='test'&&env.SECURITY_DISPOSABLE_ACK==='YES'&&['postgresql:','postgres:'].includes(u.protocol)&&u.hostname==='127.0.0.1'&&u.port&&u.username&&/^\/erp_security_r4_[a-f0-9]{12}$/.test(u.pathname)&&!u.hash&&[...u.searchParams].length===1&&u.searchParams.get('schema')==='public','TARGET_HOLD');
 assert.ok(!Object.keys(env).some(k=>k.startsWith('HR_PRIVATE_')||k.startsWith('XP_CHECK_')||k==='XP_MIGRATION_DATABASE_URL'),'CREDENTIAL_ENV_HOLD');
 return u.pathname.slice(1);
}
export function assertCatalog(rows,name){assert.ok(rows.length===1&&rows[0].name===name&&rows[0].owned===true&&rows[0].version===170011,'CATALOG_HOLD');}
const csvHeader='Invoice,Reference,Supplier code,Supplier,Invoice date,Due date,Currency,Invoice amount,Approved allocated amount,Outstanding amount';
function quoted(s){return '"'+s.replaceAll('"','""')+'"';}
function cents(s){assert.ok(typeof s==='string'&&/^\d+(?:\.\d{1,2})?$/.test(s),'AMOUNT_INVALID');const [a,b='']=s.split('.');return BigInt(a)*100n+BigInt(b.padEnd(2,'0'));}
export function verifyPopulatedAp(json,csv,expected){
 assert.ok(Array.isArray(json?.data)&&json.data.length===1,'AP_ROW_COUNT');const x=json.data[0],e=expected;
 assert.ok(x.id===e.id&&x.supplierInvoiceNumber===e.number&&x.supplierReference===e.reference&&x.supplier?.id===e.supplierId&&x.supplier?.supplierCode===e.supplierCode&&x.supplier?.supplierName===e.supplierName&&x.invoiceDate===e.date+'T00:00:00.000Z'&&x.dueDate===null&&x.currencyCode==='THB','AP_BINDING');
 assert.ok(cents(x.totalAmount)===cents(e.amount)&&cents(x.allocatedAmount)===0n&&cents(x.outstandingAmount)===cents(e.amount),'AP_AMOUNT');
 assert.ok(Object.keys(x).sort().join(',')==='allocatedAmount,currencyCode,dueDate,id,invoiceDate,outstandingAmount,supplier,supplierInvoiceNumber,supplierReference,totalAmount'&&Object.keys(x.supplier).sort().join(',')==='id,supplierCode,supplierName','AP_EXTRA_FIELDS');
 const exact='\uFEFF'+csvHeader+'\r\n'+[e.number,e.reference,e.supplierCode,e.supplierName,e.date,'','THB'].map(quoted).join(',')+','+e.amount+',0.00,'+e.amount+'\r\n';
 assert.ok(Buffer.from(csv).equals(Buffer.from(exact)),'AP_CSV_MISMATCH');return true;
}
export function verifyAuditPair({receipt,logs,audits,expected}){
 const {correlationId,method,path,status}=receipt;
 assert.ok(uuid.test(correlationId)&&expected.method===method&&expected.path===path&&expected.status===status,'HTTP_RECEIPT_HOLD');
 const match=logs.filter(x=>x.correlationId===correlationId);
 assert.ok(match.length===1&&match[0].method===method&&match[0].path===path&&match[0].status===status&&match[0].event==='http.request','COMPLETION_LOG_HOLD');
 assert.ok(Object.keys(match[0]).sort().join(',')==='correlationId,durationMs,event,method,path,status,timestamp','LOG_FIELDS_HOLD');
 const rows=audits.filter(x=>x.correlationId===correlationId&&x.action===expected.action);
 assert.ok(rows.length===1,'AUDIT_ACTION_HOLD');const row=rows[0];
 assert.ok(row.companyId===expected.companyId&&row.actorUserId===expected.actorUserId&&row.entityId===expected.entityId&&row.entityType===expected.entityType&&JSON.stringify(row.newValues)===JSON.stringify(expected.newValues)&&row.oldValues===null,'AUDIT_BINDING_HOLD');return true;
}
