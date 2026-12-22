import {apiRequest} from '../api/client';
import {createOperationalClosePort,type CloseScope} from './operational-close-workbench';
import {createOperationalPaymentPort,type PaymentScope} from './operational-payment-workbench';
import {createOperationalInvoicePort,type InvoiceScope} from './operational-invoice-workbench';
const request=(path:string,options:RequestInit)=>apiRequest<unknown>(path,options);
export const operationalCloseApiPort=(scope:CloseScope)=>createOperationalClosePort(request,scope);
export const operationalPaymentApiPort=(scope:PaymentScope)=>createOperationalPaymentPort(request,scope);
export const operationalInvoiceApiPort=(scope:InvoiceScope)=>createOperationalInvoicePort(request,scope);
