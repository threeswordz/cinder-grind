import {fetchFinancialReport,downloadAccountingReport} from './operational-accounting-report';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import type {CloseScope} from './operational-close-workbench';
import {financialCapabilities,pinWhtBatch,pinAssetBatch,pinPayroll,type FinancialPeriod,type FinancialEvidencePort,type WhtInput,type AssetInput,type PayrollInput} from './operational-financial-workbench';
type Props=Readonly<{scope:CloseScope;period:FinancialPeriod;permissions:readonly string[];port:FinancialEvidencePort}>;
type Detail=Readonly<{id:string;sourcePin:string;summary:string;allocationPin?:string}>;
type Result=Readonly<{reviewPin:string;sourcePin?:string;summary:string;allocationPin?:string;details?:readonly Detail[];coverageSummary?:string;coveragePin?:string;allocationSummary?:string;documentWindowSummary?:string;basisSummary?:string;accountSummary?:readonly string[]}>;
type Field<T>=readonly [keyof T,string];
function ReviewForm<T extends object>({title,initial,fields,selectField,maxRows=1,sharedKeys=[],validate,request,exportReport}:Readonly<{title:string;initial:T;fields:readonly Field<T>[];selectField?:Readonly<{key:keyof T;label:string;options:readonly (readonly [string,string])[]}>;maxRows?:number;sharedKeys?:readonly (keyof T)[];validate:(v:readonly T[])=>unknown;request:(v:readonly T[],pin:string|null)=>Promise<Result>;exportReport:(v:readonly T[],pin:string)=>ReturnType<typeof fetchFinancialReport>}>){
 const [inputs,setInputs]=useState<T[]>([initial]),[result,setResult]=useState<Result|null>(null),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[rechecked,setRechecked]=useState(false),[downloaded,setDownloaded]=useState(false);
 const lock=useRef(false),mounted=useRef(true);useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const invalidate=()=>{setResult(null);setFailed(false);setRechecked(false);setDownloaded(false);};
 const edit=(index:number,k:keyof T,v:string)=>{if(lock.current)return;setInputs(rows=>rows.map((i,n)=>n===index||sharedKeys.includes(k)?{...i,[k]:v}:i));invalidate();};
 const addRow=()=>{if(lock.current||inputs.length>=maxRows)return;setInputs(rows=>[...rows,{...initial,...Object.fromEntries(sharedKeys.map(k=>[k,rows[0]![k]]))}]);invalidate();};
 const removeRow=(index:number)=>{if(lock.current||index===0)return;setInputs(rows=>rows.filter((_,i)=>i!==index));invalidate();};
 const load=async(recheck:boolean)=>{if(lock.current||recheck&&!result)return;lock.current=true;setBusy(true);setFailed(false);setRechecked(false);setDownloaded(false);const pin=recheck?result!.reviewPin:null;setResult(null);
  try{validate(inputs);const r=await request(inputs,pin);if(mounted.current){setResult(r);setRechecked(recheck);}}catch{if(mounted.current)setFailed(true);}finally{lock.current=false;if(mounted.current)setBusy(false);}};
 const exportCsv=async()=>{if(lock.current||!result)return;lock.current=true;setBusy(true);setFailed(false);setDownloaded(false);
  try{validate(inputs);const csv=await exportReport(inputs,result.reviewPin);if(mounted.current){downloadAccountingReport(csv);setDownloaded(true);}}
  catch{if(mounted.current){setResult(null);setRechecked(false);setFailed(true);}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}};
 let valid=false;try{validate(inputs);valid=true;}catch{/* Held until all declared fields valid. */}
 const rowLabel=(label:string,index:number)=>index===0?label:label+' '+String(index+1);
 return <Paper variant="outlined" sx={{p:2,overflowWrap:'anywhere'}}><Stack spacing={1}>
  <Typography variant="subtitle1">{title}</Typography>
  {inputs.map((input,index)=><Stack key={index} spacing={1}>
   {maxRows>1&&<Typography variant="body2">Source {index+1}</Typography>}
   {selectField&&<TextField select label={rowLabel(selectField.label,index)} value={String(input[selectField.key])} disabled={busy} onChange={e=>edit(index,selectField.key,e.target.value)}>{selectField.options.map(([v,l])=><MenuItem key={v} value={v}>{l}</MenuItem>)}</TextField>}
   {fields.filter(([k])=>index===0||!sharedKeys.includes(k)).map(([k,label])=><TextField key={String(k)} label={rowLabel(label,index)} value={String(input[k])} disabled={busy} onChange={e=>edit(index,k,e.target.value)}/>)}
   {index>0&&<Button disabled={busy} onClick={()=>removeRow(index)}>Remove {title} source {index+1}</Button>}
  </Stack>)}
  {maxRows>1&&<Button disabled={busy||inputs.length>=maxRows} onClick={addRow}>Add {title} source</Button>}
  <Button disabled={busy||!valid} onClick={()=>void load(false)}>Review {title}</Button>
  {failed&&<Alert severity="error">Evidence unavailable or changed. Review fresh evidence; no posting confirmed.</Alert>}
  {result&&<><Typography>{result.summary}</Typography>{result.allocationSummary&&<Typography>{result.allocationSummary}</Typography>}{result.documentWindowSummary&&<Typography>{result.documentWindowSummary}</Typography>}{result.basisSummary&&<Typography>{result.basisSummary}</Typography>}{result.accountSummary?.map((x,i)=><Typography key={i}>{x}</Typography>)}{result.coverageSummary&&<Typography>{result.coverageSummary}</Typography>}{result.coveragePin&&<Typography>Employment coverage pin: {result.coveragePin}</Typography>}
   {result.sourcePin&&<Typography>Source evidence pin: {result.sourcePin}</Typography>}{result.allocationPin&&<Typography>Payment allocation pin: {result.allocationPin}</Typography>}
   {result.details?.map(d=><Paper key={d.id} variant="outlined" sx={{p:1}}><Typography>Source: {d.id} · {d.summary}</Typography><Typography>Source evidence pin: {d.sourcePin}</Typography>{d.allocationPin&&<Typography>Payment allocation pin: {d.allocationPin}</Typography>}</Paper>)}
   <Typography>Review pin: {result.reviewPin}</Typography>
   <Button disabled={busy} onClick={()=>void load(true)}>Recheck {title}</Button>
   <Button disabled={busy} onClick={()=>void exportCsv()}>Export {title} CSV</Button>
   {downloaded&&<Alert severity="success">Exact financial evidence CSV downloaded; approval and posting remain held.</Alert>}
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
 maxRows={32} sharedKeys={['projectId']} validate={i=>pinWhtBatch(scope,period,i,null)} request={(i,pin)=>port.whtBatch(scope,period,i,pin)} exportReport={(i,pin)=>fetchFinancialReport(period,pinWhtBatch(scope,period,i,pin),'STATUTORY_DECLARED')}/>}
 {cap.asset&&(period.closedAt?<Alert severity="info">Asset proposal unavailable for recorded locked period.</Alert>:<ReviewForm<AssetInput> title="asset depreciation" initial={{projectId:'',proposedPostingDate:'',equipmentId:'',registerVersionId:'',recordedCost:'',proposedResidual:'',declaredPriorDepreciation:'',proposedDepreciation:'',basisReference:'',debitAccountId:'',creditAccountId:''}} fields={assetFields}
 maxRows={100} sharedKeys={['projectId','proposedPostingDate']} validate={i=>pinAssetBatch(scope,period,i,null)} request={(i,pin)=>port.assetBatch(scope,period,i,pin)} exportReport={(i,pin)=>fetchFinancialReport(period,pinAssetBatch(scope,period,i,pin),'ASSET_PROPOSAL')}/>)}
 {cap.payroll&&<ReviewForm<PayrollInput> title="payroll aggregate" initial={{earnedMonth:'',statementReference:'',gross:'',deductions:'',net:'',employerCharges:'',employerCost:''}} fields={payrollFields}
 validate={i=>pinPayroll(scope,period,i[0]!,null)} request={(i,pin)=>port.payroll(scope,period,i[0]!,pin)} exportReport={(i,pin)=>fetchFinancialReport(period,pinPayroll(scope,period,i[0]!,pin),'PAYROLL_AGGREGATE')}/>}
 </Stack>;
}
