// Bounded evidence parser: JSON.parse alone silently accepts duplicate members.
export function strictEvidenceJson(text, limit=65536){
 if(typeof text!=='string'||Buffer.byteLength(text)>limit)throw Error('EVIDENCE_JSON_SIZE_HOLD');
 let parsed;try{parsed=JSON.parse(text);}catch{throw Error('EVIDENCE_JSON_SYNTAX_HOLD');}
 let i=0;
 const ws=()=>{while(i<text.length&&/[ \t\r\n]/.test(text[i]))i++;};
 function string(){const start=i++;while(i<text.length){const ch=text[i++];if(ch==='\\')i++;else if(ch==='"')return JSON.parse(text.slice(start,i));}throw Error('EVIDENCE_JSON_SYNTAX_HOLD');}
 function value(depth){
  if(depth>32)throw Error('EVIDENCE_JSON_DEPTH_HOLD');ws();const ch=text[i];
  if(ch==='{'){
   i++;ws();const keys=new Set();if(text[i]==='}'){i++;return;}
   for(;;){ws();const key=string();if(keys.has(key))throw Error('EVIDENCE_JSON_DUPLICATE_HOLD');keys.add(key);ws();i++;value(depth+1);ws();if(text[i++]==='}')return;}
  }
  if(ch==='['){i++;ws();if(text[i]===']'){i++;return;}for(;;){value(depth+1);ws();if(text[i++]===']')return;}}
  if(ch==='"'){string();return;}
  while(i<text.length&&!/[ \t\r\n,\]}]/.test(text[i]))i++;
 }
 value(0);ws();if(i!==text.length)throw Error('EVIDENCE_JSON_SYNTAX_HOLD');return parsed;
}

export async function boundedEvidenceResponse(response, limit=65536){
 if(!response.body)throw Error('EVIDENCE_RESPONSE_EMPTY_HOLD');
 const reader=response.body.getReader(),chunks=[];let bytes=0;
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>limit)throw Error('EVIDENCE_RESPONSE_SIZE_HOLD');chunks.push(value);}
  const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,bytes));return strictEvidenceJson(text,limit);
 }catch{try{await reader.cancel();}catch{}throw Error('EVIDENCE_RESPONSE_HOLD');}
 finally{reader.releaseLock();}
}
