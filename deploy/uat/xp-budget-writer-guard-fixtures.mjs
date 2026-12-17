// Representative native fixture: exact table/column names from pinned Prisma,
// with synthetic payload only. Not the migrated ERP and not a data importer.
const direct=['id','company_id','project_id'];
const sub=[...direct,'agreement_id'];
export const guardedTables=Object.freeze({
 budget_revisions:{model:'BudgetRevision',columns:direct},
 budget_revision_lines:{model:'BudgetRevisionLine',columns:['id','budget_revision_id']},
 purchase_orders:{model:'PurchaseOrder',columns:[...direct,'po_number','scope_kind']},
 purchase_order_lines:{model:'PurchaseOrderLine',columns:['id','purchase_order_id','allocation_company_id','allocation_project_id']},
 subcontract_agreements:{model:'SubcontractAgreement',columns:direct},
 subcontract_agreement_versions:{model:'SubcontractAgreementVersion',columns:sub},
 subcontract_work_orders:{model:'SubcontractWorkOrder',columns:sub},
 subcontract_variations:{model:'SubcontractVariation',columns:sub},
 subcontract_certifications:{model:'SubcontractCertification',columns:sub},
 direct_cost_postings:{model:'DirectCostPosting',columns:direct},
 cost_forecasts:{model:'CostForecast',columns:direct},
 cost_forecast_lines:{model:'CostForecastLine',columns:[...direct,'forecast_id']},
 project_variations:{model:'ProjectVariation',columns:direct},
 supplier_invoices:{model:'SupplierInvoice',columns:direct},
 supplier_invoice_items:{model:'SupplierInvoiceItem',columns:[...direct,'supplier_invoice_id','purchase_order_line_id']},
 client_invoices:{model:'ClientInvoice',columns:direct},
 client_invoice_items:{model:'ClientInvoiceItem',columns:[...direct,'client_invoice_id']},
 payments:{model:'Payment',columns:direct},
 supplier_payment_allocations:{model:'SupplierPaymentAllocation',columns:['id','payment_id','supplier_invoice_id']},
 client_receipt_allocations:{model:'ClientReceiptAllocation',columns:['id','payment_id','client_invoice_id']},
 subcontract_payment_allocations:{model:'SubcontractPaymentAllocation',columns:['id','payment_id','subcontract_certification_id']},
 approval_instances:{model:'ApprovalInstance',columns:['id','company_id','entity_type','entity_id']},
 approval_actions:{model:'ApprovalAction',columns:['id','approval_instance_id']},
});
export const tables=Object.keys(guardedTables);
export const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
export const [company,a,b,c,foreign,other]=[1,2,3,4,5,6].map(uuid);
export const ids=Object.fromEntries(tables.map((t,i)=>[t,uuid(100+i)]));
export const quote=v=>v===null?'NULL':"'"+String(v).replaceAll("'","''")+"'";
export const row=(table,id=ids[table],overrides={})=>{
 const data={id,company_id:company,project_id:a,agreement_id:ids.subcontract_agreements,forecast_id:ids.cost_forecasts,
 budget_revision_id:ids.budget_revisions,purchase_order_id:ids.purchase_orders,allocation_company_id:null,
 allocation_project_id:null,scope_kind:'SINGLE_PROJECT',po_number:'SINGLE',supplier_invoice_id:ids.supplier_invoices,
 purchase_order_line_id:ids.purchase_order_lines,client_invoice_id:ids.client_invoices,payment_id:ids.payments,
 subcontract_certification_id:ids.subcontract_certifications,entity_type:'PAYMENT',entity_id:ids.payments,
 approval_instance_id:ids.approval_instances,...overrides};
 return Object.fromEntries(guardedTables[table].columns.map(col=>[col,data[col]]));
};
export function insert(table,data){
 const cols=Object.keys(data); return `INSERT INTO public.${table}(${cols.join(',')}) VALUES (${cols.map(c=>quote(data[c])).join(',')});`;
}
export const ddl=tables.map(t=>`CREATE TABLE public.${t} (${guardedTables[t].columns.map(c=>
 c==='id'?'id uuid PRIMARY KEY':`${c} ${['scope_kind','po_number','entity_type'].includes(c)?'text':'uuid'}`).join(',')},payload integer NOT NULL DEFAULT 0);`).join('\n');
export const fixtureSeed=tables.map(t=>insert(t,row(t))).join('\n');
export const extras={
 current:uuid(500),historical:uuid(501),aLine:uuid(502),bLine:uuid(503),cLine:uuid(504),histA:uuid(505),
 otherPayment:uuid(506),bInvoice:uuid(507),foreignInvoice:uuid(508),otherApproval:uuid(509),bBudget:uuid(510),
};
export const extraSeed=[
 insert('purchase_orders',row('purchase_orders',extras.current,{project_id:null,scope_kind:'CONSOLIDATED',po_number:'MULTI'})),
 insert('purchase_orders',row('purchase_orders',extras.historical,{project_id:null,scope_kind:'CONSOLIDATED',po_number:'MULTI'})),
 ...[[extras.aLine,extras.current,a],[extras.bLine,extras.current,b],[extras.cLine,extras.historical,c],[extras.histA,extras.historical,a]].map(([id,po,p])=>
 insert('purchase_order_lines',row('purchase_order_lines',id,{purchase_order_id:po,allocation_company_id:company,allocation_project_id:p}))),
 insert('payments',row('payments',extras.otherPayment,{project_id:b})),
 insert('supplier_invoices',row('supplier_invoices',extras.bInvoice,{project_id:b})),
 insert('supplier_invoices',row('supplier_invoices',extras.foreignInvoice,{company_id:foreign,project_id:other})),
 insert('approval_instances',row('approval_instances',extras.otherApproval,{entity_id:extras.otherPayment})),
 insert('budget_revisions',row('budget_revisions',extras.bBudget,{project_id:b})),
].join('\n');
