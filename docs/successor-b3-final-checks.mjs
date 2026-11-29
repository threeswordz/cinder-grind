// B3 exact observed schema pins and bounded semantic proof; no generic SQL normalization.
import {localizeChecks,checkCatalog,names} from './successor-b3-schema-proof.mjs';
export const sourcePin='3d6ddcccb3464cce719c644d95becab39586bdea58a1c090590157cfabddcd00';
export const restoredPin='79ebaf7d0ad915f596619944fb9f23f8abe7b621385f43b84fa995391f1dd8c2';
const need=(v,c)=>{if(!v)throw Error(c);};
const counts=[1,1,0,3,1,1,1];
const array=/\(\(ARRAY\[('[A-Za-z0-9_]+'::character varying(?:, '[A-Za-z0-9_]+'::character varying)*)\]\)::text\[\]\)/g;
function andGroups(s){
 function split(x){
  let depth=0,parts=[],start=0;
  for(let i=0;i<x.length;i++){
   if(x[i]==='(')depth++;else if(x[i]===')')depth--;
   need(depth>=0,'AND_SHAPE');
   if(depth===0&&x.slice(i,i+5)===' AND '){parts.push(x.slice(start,i));start=i+5;i+=4;}
  }
  need(depth===0,'AND_SHAPE');parts.push(x.slice(start));return parts;
 }
 const unwrap=x=>{if(!x.startsWith('(')||!x.endsWith(')'))return null;let d=0;for(let i=0;i<x.length;i++){if(x[i]==='(')d++;if(x[i]===')')d--;if(d===0&&i!==x.length-1)return null;}return x.slice(1,-1);};
 const body=s.slice(6);need(s.startsWith('CHECK ')&&unwrap(body)!==null&&!/['"]/.test(body),'AND_SHAPE');
 let top=split(unwrap(body));if(top.length===1&&unwrap(top[0])!==null)top=split(unwrap(top[0]));
 const group=unwrap(top[0]);return {top,inner:group===null?[]:split(group)};
}
export function checkPair(name,source,restored){
 const i=names.indexOf(name);need(i>=0&&source!==restored,'PAIR_SCOPE');
 if(i===2){
  const a=andGroups(source),b=andGroups(restored),g=a.inner.length===2?a:b,f=g===a?b:a;
  need(g.inner.length===2&&f.inner.length!==2&&g.top.length>=2&&JSON.stringify([...g.inner,...g.top.slice(1)])===JSON.stringify(f.top)&&Math.abs(source.length-restored.length)===2,'OVERTIME_GROUP');
  return;
 }
 let n=0;
 const out=source.replace(array,(_,literals)=>{n++;return '(ARRAY['+literals.split(', ').map(x=>'('+x+')::text').join(', ')+'])';});
 need(n===counts[i]&&out===restored,'ARRAY_VARIANT');
}
function ddl(name,line){const prefix='    CONSTRAINT '+name+' ';need(line.startsWith(prefix),'DDL_PREFIX');return line.slice(prefix.length).replace(/,$/,'');}
export function verifyPairs(pairs,a,b){
 need(pairs.length===names.length,'PAIR_COUNT');checkCatalog(a);checkCatalog(b);
 for(let i=0;i<names.length;i++){
  const p=pairs[i],x=a[i],y=b[i];need(p.name===names[i]&&typeof x.definition==='string'&&typeof y.definition==='string','DIRECT_DEFINITION');
  const {definition:ad,...am}=x,{definition:bd,...bm}=y;
  need(JSON.stringify(am)===JSON.stringify(bm)&&ddl(p.name,p.source)===ad&&ddl(p.name,p.restored)===bd,'DIRECT_DDL_MISMATCH');
  checkPair(p.name,ad,bd);
 }
 return true;
}
export function verifySchema(a,b,ownerA,ownerB,ca,cb,digest){
 need(digest(a,ownerA)===sourcePin&&digest(b,ownerB)===restoredPin,'OBSERVED_SCHEMA_PIN');
 const pairs=localizeChecks(a,b,ownerB,sourcePin,digest);
 verifyPairs(pairs,ca,cb);return {schema:sourcePin,pairs};
}
