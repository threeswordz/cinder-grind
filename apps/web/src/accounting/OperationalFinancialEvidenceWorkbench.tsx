import {useEffect,useRef,useState} from 'react';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import type {CloseScope} from './operational-close-workbench';
import {financialCapabilities,pinWht,pinAsset,pinPayroll,type FinancialPeriod,type FinancialEvidencePort,type WhtInput,type AssetInput,type PayrollInput} from './operational-financial-workbench';
type Props=Readonly<{scope:CloseScope;period:FinancialPeriod;permissions:readonly string[];port:FinancialEvidencePort}>;
type Result=Readonly<{reviewPin:string;sourcePin:string;summary:string;allocationPin?:string}>;
type Field<T>=readonly [keyof T,string];
function ReviewForm<T extends object>({title,initial,fields,selectField,validate,request}:Readonly<{title:string;initial:T;fields:readonly Field<T>[];selectField?:Readonly<{key:keyof T;label:string;options:readonly (readonly [string,string])[]}>;validate:(v:T)=>unknown;request:(v:T,pin:string|null)=>Promise<Result>}>){
 const [input,setInput]=useState(initial),[result,setResult]=useState<Result|null>(null),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[rechecked,setRechecked]=useState(false);
 const lock=useRef(false),mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const edit=(k:keyof T,v:string)=>{if(lock.current)return;setInput(i=>({...i,[k]:v}));setResult(null);setFailed(false);setRechecked(false);};
 const load=async(recheck:boolean)=>{if(lock.current||recheck&&!result)return;lock.current=true;setBusy(true);setFailed(false);setRechecked(false);const pin=recheck?result!.reviewPin:null;setResult(null);
  try{validate(input);const r=await request(input,pin);if(mounted.current){setResult(r);setRechecked(recheck);}}catch{if(mounted.current)setFailed(true);}finally{lock.current=false;if(mounted.current)setBusy(false);}};
 let valid=false;try{validate(input);valid=true;}catch{/* Held until all declared fields valid. */}
 return <Paper variant="outlined" sx={{p:2,overflowWrap:'anywhere'}}><Stack spacing={1}>
  <Typography variant="subtitle1">{title}</Typography>
  {selectField&&<TextField select label={selectField.label} value={String(input[selectField.key])} disabled={busy} onChange={e=>edit(selectField.key,e.target.value)}>{selectField.options.map(([v,l])=><MenuItem key={v} value={v}>{l}</MenuItem>)}</TextField>}
  {fields.map(([k,label])=><TextField key={String(k)} label={label} value={String(input[k])} disabled={busy} onChange={e=>edit(k,e.target.value)}/>)}
  <Button disabled={busy||!valid} onClick={()=>void load(false)}>Review {title}</Button>
  {failed&&<Alert severity="error">Evidence unavailable or changed. Review fresh evidence; no posting confirmed.</Alert>}
  {result&&<><Typography>{result.summary}</Typography><Typography>Source evidence pin: {result.sourcePin}</Typography>{result.allocationPin&&<Typography>Payment allocation pin: {result.allocationPin}</Typography>}<Typography>Review pin: {result.reviewPin}</Typography>
   <Button disabled={busy} onClick={()=>void load(true)}>Recheck {title}</Button>
   {rechecked&&<Alert severity="success">{title} exact evidence rechecked; approval and posting remain held.</Alert>}</>}
 </Stack></Paper>;
}
const whtFields:readonly Field<WhtInput>[]=[['projectId','WHT project ID'],['sourceId','WHT approved payment ID'],['documentReference','WHT declared document reference'],['documentDate','WHT document date'],['recordedAmount','WHT recorded payment (THB)'],['proposedTaxBase','WHT declared base (THB)'],['proposedTaxAmount','WHT declared amount (THB)']];
const assetFields:readonly Field<AssetInput>[]=[['projectId','Asset project ID'],['proposedPostingDate','Asset proposed posting date'],['equipmentId','Asset equipment ID'],['registerVersionId','Asset register version ID'],['recordedCost','Asset recorded cost (THB)'],['proposedResidual','Asset declared residual (THB)'],['declaredPriorDepreciation','Asset declared prior depreciation (THB)'],['proposedDepreciation','Asset proposed depreciation (THB)'],['basisReference','Asset proposed basis reference'],['debitAccountId','Asset debit account ID'],['creditAccountId','Asset credit account ID']];
const payrollFields:readonly Field<PayrollInput>[]=[['earnedMonth','Payroll earned month (YYYY-MM-01)'],['statementReference','Payroll aggregate statement reference'],['gross','Payroll declared gross (THB)'],['deductions','Payroll declared deductions (THB)'],['net','Payroll declared net (THB)'],['employerCharges','Payroll declared employer charges (THB)'],['employerCost','Payroll declared employer cost (THB)']];
export function OperationalFinancialEvidenceWorkbench(props:Props){
 const cap=financialCapabilities(props.permissions);if(!cap.outbound&&!cap.inbound&&!cap.asset&&!cap.payroll)return null;
 return <Inner key={JSON.stringify([props.scope,props.period,[...props.permissions].sort()])} {...props}/>;
}
function Inner({scope,period,permissions,port}:Props){
 const cap=financialCapabilities(permissions);
 return <Stack spacing={2}><Typography variant="h6">Statutory, asset and payroll close evidence</Typography>
 <Alert severity="warning">Selected period {period.from} to {period.through}. These are scoped declared-evidence reviews only. They do not clear the period-close blocker, verify recognition or authorize journals, employee payment or filing.</Alert>
 {(cap.outbound||cap.inbound)&&<ReviewForm<WhtInput> title="WHT allocation" initial={{projectId:'',sourceId:'',treatment:cap.outbound?'WHT_OUTBOUND':'WHT_INBOUND',documentDate:'',documentReference:'',recordedAmount:'',proposedTaxBase:'',proposedTaxAmount:''}} fields={whtFields} selectField={{key:'treatment',label:'WHT direction',options:[...(cap.outbound?[['WHT_OUTBOUND','Outbound payment'] as const]:[]),...(cap.inbound?[['WHT_INBOUND','Inbound receipt'] as const]:[])]}}
 validate={i=>pinWht(scope,period,i,null)} request={(i,pin)=>port.wht(scope,period,i,pin)}/>}
 {cap.asset&&(period.closedAt?<Alert severity="info">Asset proposal unavailable for recorded locked period.</Alert>:<ReviewForm<AssetInput> title="asset depreciation" initial={{projectId:'',proposedPostingDate:'',equipmentId:'',registerVersionId:'',recordedCost:'',proposedResidual:'',declaredPriorDepreciation:'',proposedDepreciation:'',basisReference:'',debitAccountId:'',creditAccountId:''}} fields={assetFields}
 validate={i=>pinAsset(scope,period,i,null)} request={(i,pin)=>port.asset(scope,period,i,pin)}/>)}
 {cap.payroll&&<ReviewForm<PayrollInput> title="payroll aggregate" initial={{earnedMonth:'',statementReference:'',gross:'',deductions:'',net:'',employerCharges:'',employerCost:''}} fields={payrollFields}
 validate={i=>pinPayroll(scope,period,i,null)} request={(i,pin)=>port.payroll(scope,period,i,pin)}/>}
 </Stack>;
}
