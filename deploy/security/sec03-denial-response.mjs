// Match only the actual generic guard and Project denial contracts. Never echo response content.
const contracts={AUTHENTICATION_REQUIRED:[401,'Unauthorized','Authentication is required.'],INVALID_SESSION:[401,'Unauthorized','The session is invalid or has expired.'],CSRF_TOKEN_INVALID:[403,'Forbidden','A valid CSRF token is required.'],PROJECT_ACCESS_DENIED:[403,'Forbidden','You do not have access to this project.'],PROJECT_NOT_FOUND:[404,'Not found','Project not found.']};
const keys=['type','title','status','code','detail','instance','correlationId'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function assertDenialEnvelope(response,code,path){
 const spec=Object.hasOwn(contracts,code)?contracts[code]:null;
 if(!spec||response.status!==spec[0]||!/^application\/problem\+json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))throw new Error('DENIAL_TRANSPORT_INVALID');
 let body;try{body=await response.json();}catch{throw new Error('DENIAL_BODY_INVALID');}
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==keys.length||keys.some(k=>!Object.hasOwn(body,k))||body.status!==spec[0]||body.title!==spec[1]||body.code!==code||body.detail!==spec[2]||body.type!=='https://construction-erp.local/problems/'+code.toLowerCase().replaceAll('_','-')||body.instance!=='/api/v1'+path||typeof body.correlationId!=='string'||(body.correlationId!==''&&!uuid.test(body.correlationId)))throw new Error('DENIAL_DISCLOSURE_CONTRACT_INVALID');
 return true;
}
