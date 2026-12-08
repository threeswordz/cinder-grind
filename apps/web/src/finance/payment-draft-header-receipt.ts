type Header={paymentDate:string;amount:string;paymentMethod:string|null;reference:string|null};
type Receipt=Header & {state:string;reviewPin?:string;cancelledAt:string|null};
const minor=(value:unknown):bigint|null=>{
 if(typeof value!=='string')return null;
 const match=/^\+?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(value);
 if(!match)return null;
 const whole=match[1]??'',fraction=match[2]??'';
 const digits=(whole+fraction).replace(/^0+/,'');
 if(!digits)return null;
 const exponent=Number(match[3]??'0');
 if(!Number.isSafeInteger(exponent))return null;
 const significant=digits.replace(/0+$/,'');
 const shift=exponent-fraction.length+2+digits.length-significant.length;
 if(!Number.isSafeInteger(shift)||shift<0||significant.length+shift>18)return null;
 return BigInt(significant)*10n**BigInt(shift);
};
function day(value:unknown):string|null {
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T00:00:00\.000Z)?$/.test(value))return null;
 const date=value.slice(0,10),ms=Date.parse(date+'T00:00:00.000Z');
 return date>='0001-01-01'&&Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===date?date:null;
}
/** Validate the acknowledged header after the existing scoped identity check.
 * This is not a retry or settlement receipt. A failed check requires readback. */
export function requireDraftHeaderReceipt<T extends {data:Receipt}>(result:T,expected:Readonly<Header>):T {
 const row=result?.data,amount=minor(expected.amount),date=day(expected.paymentDate);
 if(!row||row.state!=='DRAFT'||row.cancelledAt!==null||typeof row.reviewPin!=='string'||!/^[a-f0-9]{64}$/.test(row.reviewPin)||
    amount===null||amount<=0n||minor(row.amount)!==amount||!date||day(row.paymentDate)!==date||
    row.paymentMethod!==expected.paymentMethod||row.reference!==expected.reference)
  throw Error('Payment draft save could not be confirmed. Refresh draft header and inspect the recorded values before saving again.');
 return result;
}
