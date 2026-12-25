/** Normalized CSV only; no bank-specific aliasing, rounding or date conversion. */
const COLUMNS=['id','date','direction','satang','reference'];
export type NormalizedBankRow={id:string;date:string;direction:string;satang:string;reference:string|null};
const hold=(code:string,row=0)=>({status:'HOLD' as const,issues:[{code,side:'bank',row}],writeCount:0,actualReconciliation:false,postingAuthorized:false,productionAuthorized:false});
export function parseNormalizedBankCsv(input:unknown,maxBytes=8*1024*1024,maxRows=10000){
 if(typeof input!=='string'||new TextEncoder().encode(input).length>maxBytes)return hold('BANK_CSV_TYPE_OR_SIZE');
 // Deliberately no guessed bank aliases, date/number conversion, or multiline fields.
 const csv=input.replace(/^\uFEFF/u,'');let header:string[]|undefined,cell='',line:string[]=[],state:string='start';const rows:NormalizedBankRow[]=[];
 function finishCell(){line.push(cell);cell='';state='start';}
 function finishRow(){finishCell();if(header===undefined){if(line.length!==COLUMNS.length||new Set(line).size!==COLUMNS.length||line.some(k=>!COLUMNS.includes(k)))return 'BANK_CSV_HEADER';header=line;}else{if(rows.length===maxRows)return 'BANK_CSV_ROW_LIMIT';if(line.length!==header.length)return 'BANK_CSV_ROW_WIDTH';const row=Object.fromEntries(header.map((k,i)=>[k,line[i]]));rows.push({id:row.id!,date:row.date!,direction:row.direction!,satang:row.satang!,reference:row.reference===''?null:row.reference!});}line=[];return null;}
 const rowNumber=()=>header===undefined?0:rows.length+1;
 for(let i=0;i<csv.length;i++){
  const ch=csv[i];
  if(state==='quoted'){
   if(ch==='\r'||ch==='\n')return hold('BANK_CSV_SYNTAX',rowNumber());
   if(ch!=='"')cell+=ch;else if(csv[i+1]==='"'){cell+='"';i++;}else state='closed';
  }else if(ch===',')finishCell();
  else if(ch==='\n'||(ch==='\r'&&csv[i+1]==='\n')){const n=rowNumber(),code=finishRow();if(code)return hold(code,n);if(ch==='\r')i++;}
  else if(ch==='"'&&state==='start')state='quoted';
  else if(ch==='"'||ch==='\r'||state==='closed')return hold('BANK_CSV_SYNTAX',rowNumber());
  else{cell+=ch;state='unquoted';}
  if(cell.length>200)return hold('BANK_CSV_FIELD_LIMIT',rowNumber());
  if(line.length>COLUMNS.length)return hold('BANK_CSV_ROW_WIDTH',rowNumber());
 }
 if(state==='quoted')return hold('BANK_CSV_SYNTAX',rowNumber());
 if(line.length||state!=='start'){const n=rowNumber(),code=finishRow();if(code)return hold(code,n);}
 return header===undefined?hold('BANK_CSV_HEADER'):{rows};
}
