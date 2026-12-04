// Emit fixed categories and allowlisted shapes only. Never emit raw child
// commands, connection strings, SQL statements, paths or synthetic row values.
export function safeHistoricalDiagnostic(error){
 const out=[];
 const raw=String(error?.stderr??'')+'\n'+String(error?.stdout??'');
 const prisma=String(error?.code??'').match(/^P[0-9]{4}$/)?.[0]??raw.match(/(?:Error:|Error code:)\s*(P[0-9]{4})\b/)?.[1];
 const state=String(error?.meta?.code??'').match(/^[0-9A-Z]{5}$/)?.[0]??raw.match(/Database error code:\s*([0-9A-Z]{5})\b/)?.[1]??raw.match(/ERROR:\s*([0-9A-Z]{5}):/)?.[1];
 const migration=raw.match(/Migration name:\s*([0-9]{14}_[a-z0-9_]{1,100})\b/)?.[1];
 if(prisma)out.push('XP_BILLING_HISTORICAL_PRISMA_CODE='+prisma);
 if(state)out.push('XP_BILLING_HISTORICAL_SQLSTATE='+state);
 if(migration)out.push('XP_BILLING_HISTORICAL_MIGRATION='+migration);
 const seedGuard=raw.match(/\b(CLIENT_INVOICE_NUMBER_PERIOD_MISMATCH|CLIENT_INVOICE_INITIAL_STATE_INVALID)\b/)?.[1];
 if(seedGuard)out.push('XP_BILLING_HISTORICAL_SEED_GUARD='+seedGuard);
 if(Number.isInteger(error?.status)&&error.status>=0&&error.status<=255)out.push('XP_BILLING_HISTORICAL_CHILD_EXIT='+error.status);
 if(error?.code==='ENOENT'||error?.code==='EACCES'||error?.code==='ETIMEDOUT')out.push('XP_BILLING_HISTORICAL_OS_CODE='+error.code);
 return out;
}
