import assert from 'node:assert/strict';
import test from 'node:test';
import {Prisma} from '@prisma/client';
import {xpPdfMoney} from './xp-po-pdf';
const d=(x:string)=>new Prisma.Decimal(x);
test('consolidated PDF preserves precise line sums and counts header charges once',()=>{
 assert.deepEqual(xpPdfMoney({discountAmount:d('20'),freightAmount:d('10'),additionalChargeAmount:d('5'),vatRatePercent:d('7')},[d('1800'),d('200')]),
 {subtotal:'2000.00',discount:'20.00',freight:'10.00',charges:'5.00',vatPercent:'7.00',total:'2134.65'});
 assert.equal(xpPdfMoney({discountAmount:null,freightAmount:d('0'),additionalChargeAmount:d('0'),vatRatePercent:d('7')},[d('1.2345')]).total,null);
});
