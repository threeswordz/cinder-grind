import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError } from '../api/client';
import { DocumentTargetPanel } from '../documents/DocumentTargetPanel';
import { PaymentRunPreview } from './PaymentRunPreview';
import {paymentRunRevision,reviewedRunCommand,assertReviewedRunReceipt,formatRunSatang,type ReviewedRunMember} from './payment-run-preview';
import { PaymentRunHistoryPanel } from './PaymentRunHistoryPanel';
import {subscribeRuns,pendingRunState,retainRun,beginRunSend,finishRunSend,releaseRun,canReadPendingRun} from './payment-run-custody';
import { paymentActionContext, freshPaymentRead, scopedPaymentList, scopedListedPaymentRead, type PaymentAction } from './payment-action-context';
import { requirePaymentReceipt, subscribeCorrections, pendingCorrectionState, canRetryCorrection, discardCorrection, submitCorrection, readDraftAllocationCapacity, withinDraftAllocationCapacity, formatAllocationMinor, type CorrectionInput } from './payment-command-receipt';
import { requireDraftHeaderReceipt } from './payment-draft-header-receipt';
import { subscribeAllocationCommands, pendingAllocationCommand, canRetryAllocationCommand, discardAllocationCommand, sendAllocationCommand, type AllocationInput, type AllocationCommand } from './payment-allocation-command';
import { canRetryCancellation, discardCancellation, pendingCancellation, sendCancellation, subscribeCancellations, type CancellationCommand, type CancellationInput } from './payment-cancellation-command';
import { PaymentChequePanel } from './PaymentChequePanel';
import { PaymentProofPanel } from './PaymentProofPanel';
import { VoucherButton } from './VoucherButton';
import { paymentVoucher } from './voucher-policy';
import {reviewedSplitDraft,type SplitRow} from './payment-split-draft';
import {subscribeCreates,pendingCreateState,canSendCreate,discardCreate,submitCreate,type DraftBody,type DraftInput} from './payment-create-custody';
import {
  PaymentAllocationTarget,
  PaymentDirection,
  paymentApi,
} from '../api/finance';
import {
  canOpenSourceLink,
  consumeSourceLinkKey,
  resolveLinkedProjectId,
  resolveLinkedRecordId,
  sourceLinkTarget,
  type SourceLinkTarget,
} from '../role-ui/source-link-policy';

type Props = {
  permissions: string[];
  initialProjectId?: string | undefined;
  initialPaymentId?: string | undefined;
  onOpenSource?: ((target: SourceLinkTarget) => void) | undefined;
};

function key() {
  return crypto.randomUUID();
}

function message(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'The request could not be completed.';
}

function dateValue(value: string | null | undefined) {
  return value ? value.slice(0, 10) : '';
}

export function PaymentFinanceWorkspace({ permissions, initialProjectId, initialPaymentId, onOpenSource }: Props) {
  const queryClient = useQueryClient();
  const canView = permissions.includes('finance.payment.view');
  const canCreate = permissions.includes('finance.payment.create');
  const canEdit = permissions.includes('finance.payment.edit');
  const canSubmit = permissions.includes('finance.payment.submit');
  const canApprove = permissions.includes('finance.payment.approve');
  const canReject = permissions.includes('finance.payment.reject');
  const canCancel = permissions.includes('finance.payment.cancel');

  const [projectId, setProjectId] = useState('');
  const [paymentId, setPaymentId] = useState('');
  const [documentsForPayment, setDocumentsForPayment] = useState('');
  const appliedProjectSourceLink = useRef('');
  const appliedPaymentSourceLink = useRef('');
  const [direction, setDirection] = useState<PaymentDirection>('OUTBOUND');
  const [counterparty, setCounterparty] = useState('');
  const [paymentDate, setPaymentDate] = useState(
    new Date().toISOString().slice(0, 10),
  );
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [reference, setReference] = useState('');
  const [initialTarget, setInitialTarget] = useState('');
  const [splitRows,setSplitRows]=useState<SplitRow[]>([]);

  const [headerDate, setHeaderDate] = useState('');
  const [headerAmount, setHeaderAmount] = useState('');
  const [headerMethod, setHeaderMethod] = useState('');
  const [headerReference, setHeaderReference] = useState('');
  const [headerReview,setHeaderReview]=useState<{id:string;projectId:string;companyId:string;pin:string}|null>(null);

  const [allocationTarget, setAllocationTarget] = useState('');
  const [allocationAmount, setAllocationAmount] = useState('');
  const [allocationCorrection,setAllocationCorrection]=useState<{
    projectId:string;paymentId:string;allocationId:string;targetType:PaymentAllocationTarget;amount:string;
  }|null>(null);
  const [workflowCode, setWorkflowCode] = useState('');
  const [actionComment, setActionComment] = useState('');
  const [cancellationReason, setCancellationReason] = useState('');
  const [runMembers, setRunMembers] = useState<ReviewedRunMember[]>([]);
  const [runWorkflow, setRunWorkflow] = useState('');
  const subscribe=useCallback((fn:()=>void)=>subscribeRuns(queryClient,fn),[queryClient]);
  const snapshot=useCallback(()=>pendingRunState(queryClient,projectId),[queryClient,projectId]);
  const outstanding=useSyncExternalStore(subscribe,snapshot);
  const pending=outstanding?.command;
  const subscribeCreate=useCallback((fn:()=>void)=>subscribeCreates(queryClient,fn),[queryClient]);
  const snapshotCreate=useCallback(()=>pendingCreateState(queryClient,projectId),[queryClient,projectId]);
  const outstandingCreate=useSyncExternalStore(subscribeCreate,snapshotCreate);
  const pendingCreate=outstandingCreate?.command;

  const clearRecordInputs = () => {
    setActionComment(''); setCancellationReason(''); setAllocationTarget(''); setAllocationAmount(''); setAllocationCorrection(null);
  };
  const selectPayment = (id: string) => { clearRecordInputs(); setPaymentId(id); };

  const retryKeys = useRef(new Map<string, string>());
  const actionKey = (signature: string) => {
    const existing = retryKeys.current.get(signature);
    if (existing) return existing;
    const value = key();
    retryKeys.current.set(signature, value);
    return value;
  };
  const clearActionKey = (signature: string) => {
    retryKeys.current.delete(signature);
  };

  const projects = useQuery({
    queryKey: ['finance-payment-projects'],
    queryFn: paymentApi.projects,
    enabled: canView, retry:false, refetchOnMount:'always', refetchOnWindowFocus:'always',
  });
  const projectRows=freshPaymentRead(projects,canView);
  const projectReadable=!!projectRows?.some(p=>p.id===projectId);

  useEffect(() => {
    if (!initialProjectId || !projects.isSuccess || projects.isFetching) return;
    const sourceLinkKey = `${initialProjectId}:${initialPaymentId ?? ''}`;
    if (!consumeSourceLinkKey(appliedProjectSourceLink, sourceLinkKey)) return;
    setProjectId(
      resolveLinkedProjectId(initialProjectId, projects.data?.data ?? []),
    );
  }, [
    initialProjectId,
    initialPaymentId,
    projects.isSuccess,
    projects.isFetching,
    projects.data,
  ]);

  useEffect(() => {
    if (initialProjectId || !projectRows) return;
    const rows = projectRows;
    if (!projectId && rows[0]) setProjectId(rows[0].id);
    if (projectId && !rows.some((project) => project.id === projectId)) {
      setProjectId(rows[0]?.id ?? '');
    }
  }, [initialProjectId, projectId, projectRows]);

  useEffect(() => {
    setPaymentId('');
    setCounterparty('');
    setInitialTarget(''); setSplitRows([]);
    setRunMembers([]);
    setRunWorkflow('');
    clearRecordInputs();
  }, [projectId]);

  const options = useQuery({
    queryKey: ['finance-payment-options', projectId],
    queryFn: () => paymentApi.options(projectId),
    enabled: projectReadable, retry:false, refetchOnMount:'always', refetchOnWindowFocus:'always',
  });

  const payments = useQuery({
    queryKey: ['finance-payments', projectId],
    queryFn: () => paymentApi.list(projectId),
    enabled: projectReadable, retry:false, refetchOnMount:'always', refetchOnWindowFocus:'always',
  });

  const paymentRows=scopedPaymentList(payments,projectReadable,projectId);
  const listedPayment=paymentRows?.find(row=>row.id===paymentId);
  const optionData=freshPaymentRead(options,projectReadable);

  useEffect(() => {
    if (
      !initialProjectId ||
      projectId !== initialProjectId ||
      !initialPaymentId ||
      !paymentRows
    ) {
      return;
    }
    const sourceLinkKey = `${initialProjectId}:${initialPaymentId}`;
    if (!consumeSourceLinkKey(appliedPaymentSourceLink, sourceLinkKey)) return;
    selectPayment(
      resolveLinkedRecordId(
        initialPaymentId,
        projectId,
        paymentRows,
      ),
    );
  }, [
    initialProjectId,
    initialPaymentId,
    projectId,
    paymentRows,
  ]);

  useEffect(() => {
    if (initialPaymentId || !paymentRows) return;
    const rows = paymentRows;
    if (!paymentId && rows[0]) selectPayment(rows[0].id);
    if (paymentId && !rows.some((payment) => payment.id === paymentId)) {
      selectPayment(rows[0]?.id ?? '');
    }
  }, [initialPaymentId, paymentId, paymentRows]);

  const detail = useQuery({
    queryKey: ['finance-payment', paymentId],
    queryFn: () => paymentApi.detail(paymentId),
    enabled: projectReadable && Boolean(listedPayment), retry:false, refetchOnMount:'always', refetchOnWindowFocus:'always',
  });

  const scopedDetail = scopedListedPaymentRead(detail,projectReadable,projectId,paymentId,listedPayment);
  const freshDetail = Boolean(scopedDetail);
  const allocationCapacity=useMemo(()=>scopedDetail?readDraftAllocationCapacity(scopedDetail):null,[scopedDetail]);
  const correctionContext={companyId:scopedDetail?.companyId??'',projectId,paymentId,fresh:freshDetail,
    draft:scopedDetail?.state==='DRAFT'&&scopedDetail.cancelledAt===null,permissions};
  const subscribeCorrection=useCallback((fn:()=>void)=>subscribeCorrections(queryClient,fn),[queryClient]);
  const snapshotCorrection=useCallback(()=>pendingCorrectionState(queryClient,listedPayment?.companyId??'',projectId,paymentId),
    [queryClient,listedPayment?.companyId,projectId,paymentId]);
  const outstandingCorrection=useSyncExternalStore(subscribeCorrection,snapshotCorrection);
  const pendingCorrection=outstandingCorrection?.command;
  const subscribeAllocation=useCallback((fn:()=>void)=>subscribeAllocationCommands(queryClient,fn),[queryClient]);
  const snapshotAllocation=useCallback(()=>pendingAllocationCommand(queryClient,listedPayment?.companyId??'',projectId,paymentId),[queryClient,listedPayment?.companyId,projectId,paymentId]);
  const outstandingAllocation=useSyncExternalStore(subscribeAllocation,snapshotAllocation);
  const pendingAllocation=outstandingAllocation?.command;
  const cancellationContext = {
    companyId: scopedDetail?.companyId ?? '', projectId, paymentId, fresh: freshDetail, permissions,
    paymentState: scopedDetail?.state, cancelledAt: scopedDetail?.cancelledAt,
  };
  const subscribeCancellation = useCallback((notify: () => void) => subscribeCancellations(queryClient, notify), [queryClient]);
  const snapshotCancellation = useCallback(() => pendingCancellation(queryClient, {
    companyId: listedPayment?.companyId ?? '', projectId, paymentId,
  }), [queryClient, listedPayment?.companyId, projectId, paymentId]);
  const outstandingCancellation = useSyncExternalStore(subscribeCancellation, snapshotCancellation);
  const cancellation = outstandingCancellation?.command;
  const assertReviewedAction = (action: PaymentAction) => {
    if (pendingCorrection || pendingAllocation || cancellation || !scopedDetail || !paymentActionContext({projectId,paymentId,row:scopedDetail,fresh:freshDetail,busy:false,permissions},action)) throw new Error('Payment is no longer available for this action. Reload and review it again.');
    return {projectId,paymentId,id:paymentId,companyId:scopedDetail.companyId};
  };

  const workflows = useQuery({
    queryKey: ['finance-payment-workflows'],
    queryFn: paymentApi.workflows,
    enabled: canView && canSubmit && projectReadable, retry:false, refetchOnMount:'always', refetchOnWindowFocus:'always',
  });
  const workflowRows=freshPaymentRead(workflows,canView&&canSubmit&&projectReadable);
  const workflowReady=!!workflowRows?.some(w=>w.workflowCode===workflowCode);

  useEffect(() => {
    if (!workflowCode && workflowRows?.[0]) setWorkflowCode(workflowRows[0].workflowCode);
  }, [workflowCode, workflowRows]);

  useEffect(() => {
    const current = scopedDetail;
    if (!current) {setHeaderReview(null);return;}
    setHeaderReview(current.reviewPin&&/^[a-f0-9]{64}$/.test(current.reviewPin)?{id:current.id,projectId:current.projectId,companyId:current.companyId,pin:current.reviewPin}:null);
    setHeaderDate(dateValue(current.paymentDate));
    setHeaderAmount(current.amount);
    setHeaderMethod(current.paymentMethod ?? '');
    setHeaderReference(current.reference ?? '');
  }, [scopedDetail]);

  useEffect(() => {
    setCounterparty('');
    setAllocationTarget('');
  }, [direction]);

  const counterpartyOptions = useMemo(() => {
    const data = optionData;
    if (!data) return [];
    if (direction === 'INBOUND') {
      return data.customers.map((customer) => ({
        value: 'CUSTOMER:' + customer.id,
        label: customer.customerCode + ' · ' + customer.customerName,
      }));
    }
    return [
      ...data.suppliers.map((supplier) => ({
        value: 'SUPPLIER:' + supplier.id,
        label: 'Supplier · ' + supplier.supplierCode + ' · ' + supplier.supplierName,
      })),
      ...data.subcontractors.map((subcontractor) => ({
        value: 'SUBCONTRACTOR:' + subcontractor.id,
        label:
          'Subcontractor · ' +
          subcontractor.subcontractorCode +
          ' · ' +
          subcontractor.subcontractorName,
      })),
    ];
  }, [direction, optionData]);

  const allocationChoices = useMemo(() => {
    const data = optionData;
    const current = scopedDetail;
    if (!data || !current || !allocationCapacity) return [];

    if (current.paymentDirection === 'INBOUND' && current.customerId) {
      return data.clientInvoices
        .filter((invoice) => invoice.customerId === current.customerId && invoice.currencyCode===current.currencyCode && !allocationCapacity.targets.has('CLIENT_INVOICE:'+invoice.id))
        .map((invoice) => ({
          value: 'CLIENT_INVOICE:' + invoice.id,
          label:
            invoice.clientInvoiceNumber +
            ' · ' +
            invoice.currencyCode +
            ' ' +
            invoice.totalAmount,
        }));
    }
    if (current.supplierId) {
      return data.supplierInvoices
        .filter((invoice) => invoice.supplierId === current.supplierId && invoice.currencyCode===current.currencyCode && !allocationCapacity.targets.has('SUPPLIER_INVOICE:'+invoice.id))
        .map((invoice) => ({
          value: 'SUPPLIER_INVOICE:' + invoice.id,
          label:
            invoice.supplierInvoiceNumber +
            ' · ' +
            invoice.supplierReference +
            ' · ' +
            invoice.currencyCode +
            ' ' +
            invoice.totalAmount,
        }));
    }
    if (current.subcontractorId) {
      return data.certifications
        .filter(
          (certification) =>
            certification.agreement.subcontractorId === current.subcontractorId && certification.currencyCode===current.currencyCode && !allocationCapacity.targets.has('SUBCONTRACT_CERTIFICATION:'+certification.id),
        )
        .map((certification) => ({
          value: 'SUBCONTRACT_CERTIFICATION:' + certification.id,
          label:
            certification.certificationNumber +
            ' · payable ' +
            certification.currencyCode +
            ' ' +
            (certification.netCertifiedAmount ?? '0'),
        }));
    }
    return [];
  }, [scopedDetail, optionData, allocationCapacity]);

  // Only a currently loaded, scoped source can be selected for atomic allocation.
  const initialChoices = useMemo(() => {
    const data = optionData;
    if (!data || !canEdit) return [];
    const [kind, id] = counterparty.split(':', 2);
    if (direction === 'INBOUND' && kind === 'CUSTOMER') return data.clientInvoices
      .filter(row => row.customerId === id && row.currencyCode === 'THB')
      .map(row => ({ value: 'CLIENT_INVOICE:' + row.id, label: row.clientInvoiceNumber + ' · THB ' + row.totalAmount }));
    if (direction === 'OUTBOUND' && kind === 'SUPPLIER') return data.supplierInvoices
      .filter(row => row.supplierId === id && row.currencyCode === 'THB')
      .map(row => ({ value: 'SUPPLIER_INVOICE:' + row.id, label: row.supplierInvoiceNumber + ' · THB ' + row.totalAmount }));
    if (direction === 'OUTBOUND' && kind === 'SUBCONTRACTOR') return data.certifications
      .filter(row => row.agreement.subcontractorId === id && row.currencyCode === 'THB')
      .map(row => ({ value: 'SUBCONTRACT_CERTIFICATION:' + row.id, label: row.certificationNumber + ' · THB ' + (row.netCertifiedAmount ?? '0') }));
    return [];
  }, [optionData, canEdit, counterparty, direction]);

  const splitTargets=reviewedSplitDraft(amount,splitRows,initialChoices);

  const refreshProject = async (scope = projectId) => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ['finance-payments', scope],
      }),
      queryClient.invalidateQueries({queryKey:['finance-payment-run-history',scope]}),
      queryClient.invalidateQueries({queryKey:['supplier-payment-evidence',scope]}),
      queryClient.invalidateQueries({queryKey:['v06e-report-ap',scope]}),
      queryClient.invalidateQueries({queryKey:['v06e-report-payments',scope]}),
      queryClient.invalidateQueries({queryKey:['finance-unapplied-receipts',scope]}),
      queryClient.invalidateQueries({queryKey:['v06e-report-cash-flow',scope]}),
      queryClient.invalidateQueries({
        queryKey: ['finance-payment-options', scope],
      }),
      queryClient.invalidateQueries({
        queryKey: ['client-finance-ap', scope],
      }),
      queryClient.invalidateQueries({
        queryKey: ['client-finance-ar', scope],
      }),
    ]);
  };

  const refreshPayment = async (id: string, scope: string) => {
    await Promise.all([
      refreshProject(scope),
      queryClient.invalidateQueries({
        queryKey: ['finance-payment', id],
      }),
    ]);
  };

  const createContext={projectId,active:!!projectRows?.some(p=>p.id===projectId&&p.isActive),permissions};
  const currentCreateContext=useRef(createContext);
  currentCreateContext.current=createContext;
  const createPayment = useMutation({
    mutationFn: ({mode,projectId:requestedProject}: {mode:'new'|'retry';projectId:string}) => {
      if(requestedProject!==createContext.projectId)throw new Error('Payment Project changed. Review the current Project.');
      const send=(command:NonNullable<typeof pendingCreate>)=>command.allocations
        ? paymentApi.createAllocatedSplit(command.projectId,{...command.body,allocations:command.allocations})
        : command.target
        ? paymentApi.createAllocated(command.projectId,{...command.body,...command.target})
        : paymentApi.create(command.projectId,command.body);
      // Retry only the originally captured command, not the current form or options.
      // The server rechecks authority and capacity if the original request did not commit.
      if(mode==='retry')return submitCreate(queryClient,createContext,null,key,send);
      if(!canCreate || !createContext.active || !optionData || !counterpartyOptions.some(choice=>choice.value===counterparty))throw new Error('Current payment options unavailable.');
      const [kind,id]=counterparty.split(':',2);
      if(!id)throw new Error('Select a current counterparty.');
      const body:DraftBody={
        direction,paymentDate,amount,paymentMethod:paymentMethod.trim()||null,reference:reference.trim()||null,
        ...(kind==='SUPPLIER'?{supplierId:id}:{}),
        ...(kind==='CUSTOMER'?{customerId:id}:{}),
        ...(kind==='SUBCONTRACTOR'?{subcontractorId:id}:{}),
      };
      const input:DraftInput={projectId,body};
      if(splitRows.length){
        if(!canEdit||!splitTargets)throw new Error('Select distinct available sources and enter exact allocations equal to the payment amount.');
        input.allocations=splitTargets;
      }else if(initialTarget){
        if(!canEdit||!initialChoices.some(choice=>choice.value===initialTarget))throw new Error('Selected allocation is no longer available.');
        const [targetType,targetId]=initialTarget.split(':',2) as [PaymentAllocationTarget,string];
        input.target={targetType,targetId};
      }
      return submitCreate(queryClient,createContext,input,key,send);
    },
    onSuccess: async result => {
      await refreshProject(result.data.projectId);
      const current=currentCreateContext.current;
      if(current.projectId!==result.data.projectId||!canSendCreate(current))return;
      selectPayment(result.data.id);
      setAmount('');
      setReference('');
      setPaymentMethod('');
      setInitialTarget(''); setSplitRows([]);
    },
  });

  const headerReviewCurrent=!!headerReview&&headerReview.id===paymentId&&headerReview.projectId===projectId&&headerReview.companyId===scopedDetail?.companyId&&headerReview.pin===scopedDetail?.reviewPin;
  const saveHeader = useMutation({
    mutationFn: () => {
      const expected=assertReviewedAction('edit');
      if(!headerReviewCurrent||!headerReview)throw new Error('Payment draft changed. Reload and review the header before saving.');
      const command={
        paymentDate: headerDate,
        amount: headerAmount,
        paymentMethod: headerMethod.trim() || null,
        reference: headerReference.trim() || null,
      };
      return paymentApi.update(paymentId, {
        expectedReviewPin:headerReview.pin,
        ...command,
      }).then(result=>requireDraftHeaderReceipt(requirePaymentReceipt(result,expected),command));
    },
    onSuccess: result => refreshPayment(result.data.id, result.data.projectId),
  });

  const dispatchAllocation=(command:AllocationCommand)=>command.kind==='ADD'
    ? paymentApi.addAllocation(command.paymentId,{targetType:command.targetType,targetId:command.targetId,amount:command.amount,actionKey:command.actionKey})
    : paymentApi.removeAllocation(command.paymentId,command.allocationId,command.targetType,command.actionKey);
  const allocationMutation=useMutation({
    mutationFn:(request:({mode:'ADD'}|{mode:'REMOVE';allocationId:string;targetType:PaymentAllocationTarget}|{mode:'RETRY';command:AllocationCommand}) & {projectId:string;paymentId:string})=>{
      if(request.projectId!==projectId||request.paymentId!==paymentId)throw Error('Payment selection changed. Review again.');
      let input:AllocationInput|null=null;
      if(request.mode==='RETRY'){
        if(request.command!==pendingAllocation||pendingCorrection)throw Error('Outstanding allocation changed. Review again.');
      }else{
        const expected=assertReviewedAction('edit');
        if(request.mode==='ADD'){
          if(!allocationChoices.some(choice=>choice.value===allocationTarget)||!withinDraftAllocationCapacity(allocationCapacity,allocationAmount))throw Error('Allocation target or amount is no longer available.');
          const [targetType,targetId]=allocationTarget.split(':',2) as [PaymentAllocationTarget,string];
          input={kind:'ADD',companyId:expected.companyId,projectId,paymentId,targetType,targetId,amount:allocationAmount};
        }else{
          const row=scopedDetail!;
          const candidates=request.targetType==='SUPPLIER_INVOICE'?row.supplierAllocations:request.targetType==='CLIENT_INVOICE'?row.clientAllocations:row.subcontractAllocations;
          if(!candidates.some(a=>a.id===request.allocationId))throw Error('Allocation is no longer current. Reload and review.');
          input={kind:'REMOVE',companyId:expected.companyId,projectId,paymentId,targetType:request.targetType,allocationId:request.allocationId};
        }
      }
      return sendAllocationCommand(queryClient,correctionContext,input,key,dispatchAllocation);
    },
    onSuccess:async result=>{
      setAllocationAmount('');setAllocationTarget('');
      await refreshPayment(result.data.id,result.data.projectId);
    },
  });

  const replaceAllocation=useMutation({
    mutationFn:({mode,command}:{mode:'new';command:NonNullable<typeof allocationCorrection>}|{mode:'retry';command:typeof pendingCorrection})=>{
      if(!command||command.projectId!==projectId||command.paymentId!==paymentId)
        throw new Error('Payment scope changed. Reload and review it.');
      let input:CorrectionInput|null=null;
      if(mode==='new'){
        const expected=assertReviewedAction('edit');
        if(!withinDraftAllocationCapacity(allocationCapacity,command.amount,command.allocationId))throw new Error('Correction exceeds the current payment amount or is invalid.');
        const row=scopedDetail!;
        const candidates=command.targetType==='SUPPLIER_INVOICE'?row.supplierAllocations:
          command.targetType==='CLIENT_INVOICE'?row.clientAllocations:row.subcontractAllocations;
        const selected=candidates.find(a=>a.id===command.allocationId);
        if(!selected)throw new Error('Allocation is no longer current. Reload and review it.');
        const targetId='supplierInvoice' in selected?selected.supplierInvoice.id:
          'clientInvoice' in selected?selected.clientInvoice.id:selected.subcontractCertification.id;
        input={companyId:expected.companyId,projectId,paymentId,allocationId:command.allocationId,
          targetType:command.targetType,targetId,amount:command.amount};
      }else if(command!==pendingCorrection)throw new Error('Outstanding correction changed. Review again.');
      return submitCorrection(queryClient,correctionContext,input,key,c=>paymentApi.replaceAllocation(
        c.paymentId,c.allocationId,{targetType:c.targetType,amount:c.amount,actionKey:c.actionKey},
      ));
    },
    onSuccess:async(result,variables)=>{
      const command=variables.command;
      setAllocationCorrection(current=>current?.projectId===command?.projectId&&current?.paymentId===command?.paymentId&&current?.allocationId===command?.allocationId?null:current);
      await refreshPayment(result.data.id,result.data.projectId);
    },
  });

  const workflowAction = useMutation({
    mutationFn: async (action: 'submit' | 'approve' | 'reject') => {
      const expected=assertReviewedAction(action);
      if(action==='submit'&&!workflowReady)throw new Error('Select a current approval workflow.');
      const pin = scopedDetail?.reviewPin;
      if (!pin) throw new Error('Payment review evidence is unavailable. Reload before acting.');
      const signature =
        action +
        ':' +
        paymentId +
        ':' +
        (action === 'submit' ? workflowCode : actionComment) + ':' + pin;
      const retry = actionKey(signature);
      let result;
      if (action === 'submit') {
        result = await paymentApi.submit(paymentId, workflowCode, retry, pin);
      } else if (action === 'approve') {
        result = await paymentApi.approve(paymentId, retry, actionComment, pin);
      } else {
        result = await paymentApi.reject(paymentId, retry, actionComment, pin);
      }
      requirePaymentReceipt(result,expected);
      clearActionKey(signature);
      return result;
    },
    onSuccess: async result => {
      setActionComment('');
      await refreshPayment(result.data.id, result.data.projectId);
    },
  });

  const cancelPayment = useMutation({
    mutationFn: (request: ({mode: 'NEW'} | {mode: 'RETRY'; command: CancellationCommand}) & {projectId: string; paymentId: string}) => {
      if (request.projectId !== projectId || request.paymentId !== paymentId) throw new Error('Payment selection changed. Review it again.');
      let input: CancellationInput | null = null;
      if (request.mode === 'RETRY') {
        if (request.command !== cancellation) throw new Error('The outstanding cancellation changed. Review it again.');
      } else {
        const expected = assertReviewedAction('cancel');
        const pin = scopedDetail?.reviewPin;
        if (!pin) throw new Error('Payment review evidence is unavailable. Reload before acting.');
        input = {companyId: expected.companyId, projectId, paymentId, reason: cancellationReason, expectedReviewPin: pin};
      }
      return sendCancellation(queryClient, cancellationContext, input, key, command => paymentApi.cancel(
        command.paymentId, command.actionKey, command.reason, command.expectedReviewPin,
      ));
    },
    onSuccess: async result => {
      setCancellationReason('');
      await refreshPayment(result.data.id, result.data.projectId);
    },
  });

  const pendingVisible=!!pending&&canReadPendingRun(pending,projectId,paymentRows);
  const activeMembers=pending?(pendingVisible?pending.members:[]):runMembers;
  const activeWorkflow=pending?(pendingVisible?pending.workflowCode:''):runWorkflow;
  const pendingKeys=new Map<string,string>(pendingVisible&&pending?[[pending.signature,pending.actionKey]]:[]);
  const correctionsBlockRun=!pending&&activeMembers.some(m=>{const row=paymentRows?.find(p=>p.id===m.paymentId);return !!row&&!!(pendingCorrectionState(queryClient,row.companyId,projectId,row.id)||pendingAllocationCommand(queryClient,row.companyId,projectId,row.id));});
  const groupCommand=canSubmit&&projectReadable&&!correctionsBlockRun?reviewedRunCommand(projectId,paymentRows,activeMembers,activeWorkflow,workflowRows,pendingKeys):null;
  const runSubmit = useMutation({
    mutationFn: async () => {
      const command=canSubmit&&projectReadable&&!correctionsBlockRun?reviewedRunCommand(projectId,paymentRows,activeMembers,activeWorkflow,workflowRows,pendingKeys):null;
      if(!command)throw new Error('Review each current draft and select a current workflow.');
      const companyId=paymentRows?.find(r=>r.id===command.members[0]?.paymentId)?.companyId;
      if(!companyId)throw new Error('Current payment source is unavailable.');
      const custody=retainRun(queryClient,{projectId,companyId,workflowCode:activeWorkflow,signature:command.signature,members:activeMembers},key);
      if(!beginRunSend(queryClient,custody))throw new Error('The outstanding group is already being submitted.');
      let confirmed=false;
      try{
        const result=await paymentApi.submitRun(projectId,{workflowCode:custody.workflowCode,actionKey:custody.actionKey,members:custody.members.map(m=>({paymentId:m.paymentId,expectedReviewPin:m.expectedReviewPin})).sort((a,b)=>a.paymentId.localeCompare(b.paymentId))});
        assertReviewedRunReceipt(result,projectId,companyId,custody.workflowCode,custody.members);
        confirmed=true;
        return result;
      }finally{finishRunSend(queryClient,custody,confirmed);}
    },
    onSuccess: async result => {
      setRunMembers([]);
      await Promise.all(result.data.rows.map(row=>refreshPayment(row.id,row.projectId)));
    },
  });
  const busy = !!outstandingCancellation?.sending || !!outstandingAllocation?.sending || !!outstandingCorrection?.sending || !!outstanding?.sending || !!outstandingCreate?.sending || runSubmit.isPending || createPayment.isPending || saveHeader.isPending || allocationMutation.isPending || replaceAllocation.isPending || workflowAction.isPending || cancelPayment.isPending;
  const currentCreateError=canCreate&&projectReadable&&createPayment.variables?.projectId===projectId?createPayment.error:null;
  const currentAllocationError=canEdit&&projectReadable&&allocationMutation.variables?.projectId===projectId&&allocationMutation.variables?.paymentId===paymentId?allocationMutation.error:null;
  const currentCorrectionError=canEdit&&projectReadable&&replaceAllocation.variables?.command?.projectId===projectId&&replaceAllocation.variables?.command?.paymentId===paymentId?replaceAllocation.error:null;
  const currentCancellationError = canCancel && freshDetail && cancelPayment.variables?.projectId === projectId && cancelPayment.variables?.paymentId === paymentId ? cancelPayment.error : null;
  const allowed = (action: PaymentAction) => !pendingCorrection && !pendingAllocation && !cancellation && paymentActionContext({projectId,paymentId,row:scopedDetail,fresh:freshDetail,busy,permissions},action);

  if (!canView) {
    return (
      <Alert severity="info">
        Payment access requires finance.payment.view.
      </Alert>
    );
  }

  if (!projectRows) return projects.isError || projects.isPaused ? <Alert severity="error">Payment project access unavailable. <Button onClick={()=>void projects.refetch()}>Retry</Button></Alert> : <CircularProgress />;

  const current = scopedDetail;
  const currentProject = projectRows.find(
    (project) => project.id === projectId,
  );
  const draft = current?.state === 'DRAFT';

  const allAllocations = current
    ? [
        ...current.supplierAllocations.map((allocation) => ({
          id: allocation.id,
          targetId: allocation.supplierInvoice.id,
          targetType: 'SUPPLIER_INVOICE' as PaymentAllocationTarget,
          label:
            allocation.supplierInvoice.supplierInvoiceNumber +
            ' · ' +
            allocation.supplierInvoice.supplierReference,
          amount: allocation.allocatedAmount,
        })),
        ...current.clientAllocations.map((allocation) => ({
          id: allocation.id,
          targetId: allocation.clientInvoice.id,
          targetType: 'CLIENT_INVOICE' as PaymentAllocationTarget,
          label: allocation.clientInvoice.clientInvoiceNumber,
          amount: allocation.allocatedAmount,
        })),
        ...current.subcontractAllocations.map((allocation) => ({
          id: allocation.id,
          targetId: allocation.subcontractCertification.id,
          targetType: 'SUBCONTRACT_CERTIFICATION' as PaymentAllocationTarget,
          label: allocation.subcontractCertification.certificationNumber,
          amount: allocation.allocatedAmount,
        })),
      ]
    : [];

  return (
    <Stack spacing={2}>
      <Stack>
        <Typography variant="h5">Payments & Allocations</Typography>
        <Typography variant="body2" color="text.secondary">
          Finance-owned inbound/outbound Payments with one-Project settlement,
          approval history and retained cancellation evidence.
        </Typography>
      </Stack>

      {(currentCreateError ||
        saveHeader.error ||
        currentAllocationError ||
        currentCorrectionError ||
        workflowAction.error ||
        currentCancellationError) && (
        <Alert severity="error">
          {message(
            currentCreateError ??
              saveHeader.error ??
              currentAllocationError ??
              currentCorrectionError ??
              workflowAction.error ??
              currentCancellationError,
          )}
        </Alert>
      )}

      <TextField
        select
        label="Project"
        value={projectId}
        disabled={busy}
        onChange={(event) => { clearRecordInputs(); setInitialTarget(''); setSplitRows([]); setProjectId(event.target.value); }}
      >
        {projectRows.map((project) => (
          <MenuItem key={project.id} value={project.id}>
            {project.projectCode} · {project.projectName}
            {!project.isActive ? ' · archived' : ''}
          </MenuItem>
        ))}
      </TextField>

      {canCreate&&projectReadable&&pendingCreate ? <Card variant="outlined"><CardContent><Stack spacing={1}>
        <Alert severity="warning">A draft creation request is outstanding for this authenticated workspace and Project. Retry the original request, or inspect recorded payments before discarding it. Discard does not undo a committed payment.</Alert>
        <Button disabled={busy||!canSendCreate(createContext,pendingCreate.target??pendingCreate.allocations)} onClick={()=>createPayment.mutate({mode:'retry',projectId})}>Retry same draft creation</Button>
        <Button disabled={busy} onClick={()=>{if(window.confirm('Discard the outstanding creation request? This does not undo a committed payment. Inspect recorded payments first.')){if(discardCreate(queryClient,pendingCreate))createPayment.reset();}}}>Discard outstanding creation request</Button>
      </Stack></CardContent></Card>:null}
      {canCreate && currentProject?.isActive && optionData && !pendingCreate && (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={2}>
              <Typography variant="h6">New Payment</Typography>
              <TextField
                select
                label="Direction"
                value={direction}
                disabled={busy}
                onChange={(event) => { setInitialTarget(''); setSplitRows([]); setDirection(event.target.value as PaymentDirection); }}
              >
                <MenuItem value="OUTBOUND">Outbound</MenuItem>
                <MenuItem value="INBOUND">Inbound</MenuItem>
              </TextField>
              <TextField
                select
                label="Counterparty"
                value={counterparty}
                disabled={busy}
                onChange={(event) => { setInitialTarget(''); setSplitRows([]); setCounterparty(event.target.value); }}
              >
                {counterpartyOptions.map((option) => (
                  <MenuItem key={option.value} value={option.value}>
                    {option.label}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                label="Payment date"
                type="date"
                value={paymentDate}
                disabled={busy}
                onChange={(event) => setPaymentDate(event.target.value)}
                InputLabelProps={{ shrink: true }}
              />
              <TextField
                label={'Amount' + (optionData?.baseCurrencyCode ? ' · ' + optionData.baseCurrencyCode : '')}
                value={amount}
                disabled={busy}
                onChange={(event) => setAmount(event.target.value)}
              />
              <TextField
                label="Payment method"
                value={paymentMethod}
                disabled={busy}
                onChange={(event) => setPaymentMethod(event.target.value)}
              />
              <TextField
                label="Reference"
                value={reference}
                disabled={busy}
                onChange={(event) => setReference(event.target.value)}
              />
              {!splitRows.length && (canEdit || initialTarget) ? (
                <TextField select label="Allocate entire draft amount to (optional)"
                  value={initialTarget}
                  disabled={busy || !canEdit || options.isFetching || !options.isSuccess}
                  onChange={event => setInitialTarget(event.target.value)}
                  helperText="Draft only. Existing outstanding limits and approval still apply.">
                  <MenuItem value="">Unallocated draft</MenuItem>
                  {initialTarget && !initialChoices.some(choice => choice.value === initialTarget) ? <MenuItem value={initialTarget} disabled>Selected source unavailable</MenuItem> : null}
                  {initialChoices.map(choice => <MenuItem key={choice.value} value={choice.value}>{choice.label}</MenuItem>)}
                </TextField>
              ) : null}
              {canEdit && !splitRows.length && initialChoices.length>=2 ? (
                <Button variant="outlined" disabled={busy} onClick={()=>{setInitialTarget('');setSplitRows([{source:'',amount:''},{source:'',amount:''}]);}}>
                  Split draft across sources
                </Button>
              ) : null}
              {splitRows.length ? (
                <Stack spacing={1}>
                  <Typography variant="subtitle1">Initial allocations (THB)</Typography>
                  {splitRows.map((row,index)=><Stack key={index} direction={{xs:'column',sm:'row'}} spacing={1}>
                    <TextField select fullWidth label={'Source '+(index+1)} value={row.source} disabled={busy||!canEdit||!optionData}
                      onChange={e=>setSplitRows(old=>old.map((r,i)=>i===index?{...r,source:e.target.value}:r))}>
                      <MenuItem value="">Select source</MenuItem>
                      {row.source&&!initialChoices.some(c=>c.value===row.source)?<MenuItem value={row.source} disabled>Source unavailable</MenuItem>:null}
                      {initialChoices.map(c=><MenuItem key={c.value} value={c.value} disabled={splitRows.some((r,i)=>i!==index&&r.source===c.value)}>{c.label}</MenuItem>)}
                    </TextField>
                    <TextField label={'Allocation '+(index+1)+' · THB'} value={row.amount} disabled={busy||!canEdit}
                      onChange={e=>setSplitRows(old=>old.map((r,i)=>i===index?{...r,amount:e.target.value}:r))}/>
                    <Button disabled={busy||splitRows.length<=2} onClick={()=>setSplitRows(old=>old.filter((_,i)=>i!==index))}>Remove</Button>
                  </Stack>)}
                  {!splitTargets?<Typography color="text.secondary" variant="body2">Select distinct available sources and allocate the full draft amount. All amounts must be positive with at most two decimals.</Typography>:null}
                  <Stack direction="row" spacing={1}>
                    <Button disabled={busy||!canEdit||splitRows.length>=Math.min(25,initialChoices.length)} onClick={()=>setSplitRows(old=>[...old,{source:'',amount:''}])}>Add source</Button>
                    <Button disabled={busy} onClick={()=>setSplitRows([])}>Use single or unallocated draft</Button>
                  </Stack>
                </Stack>
              ):null}
              <Button
                variant="contained"
                disabled={
                  busy ||
                  Boolean(splitRows.length&&(!canEdit||!splitTargets)) ||
                  Boolean(initialTarget && (!canEdit || !initialChoices.some(choice => choice.value === initialTarget))) ||
                  !projectId ||
                  !counterparty ||
                  !paymentDate ||
                  !amount
                }
                onClick={() => createPayment.mutate({mode:'new',projectId})}
              >
                {splitRows.length ? 'Create Split Allocated Draft Payment' : initialTarget ? 'Create Allocated Draft Payment' : 'Create Draft Payment'}
              </Button>
            </Stack>
          </CardContent>
        </Card>
      )}

      {projectId && currentProject && (canSubmit || canApprove) ? (
        <PaymentRunPreview key={projectId} projectId={projectId} rows={paymentRows ?? []}
          fresh={!!paymentRows && !busy}
          onReview={selectPayment} />
      ) : null}

      {projectReadable&&<Stack spacing={1}>
        <Button disabled={busy||payments.isFetching} onClick={()=>void payments.refetch()}>Refresh recorded payments</Button>
        {!paymentRows&&!payments.isFetching&&<Alert severity="warning">Current recorded payments unavailable. Refresh and inspect records before relying on payment evidence.</Alert>}
      </Stack>}
      <TextField
        select
        label="Payment"
        value={paymentRows?.some(p=>p.id===paymentId)?paymentId:''}
        onChange={(event) => selectPayment(event.target.value)}
        disabled={busy || !projectReadable || !paymentRows}
      >
        {(paymentRows ?? []).map((payment) => (
          <MenuItem key={payment.id} value={payment.id}>
            {payment.paymentNumber} · {payment.paymentDirection} ·{' '}
            {payment.currencyCode} {payment.amount} · {payment.state}
          </MenuItem>
        ))}
      </TextField>

      {projectId && currentProject ? <PaymentRunHistoryPanel key={projectId} projectId={projectId} busy={busy} onReview={selectPayment} /> : null}

      {paymentId && detail.isFetching ? <CircularProgress /> : null}
      {listedPayment && projectReadable && (detail.isError || detail.isPaused || (detail.isSuccess&&!detail.isFetching&&!scopedDetail)) ? <Alert severity="error">Current payment unavailable. <Button disabled={busy} onClick={()=>void detail.refetch()}>Retry</Button></Alert> : null}

      {canSubmit && projectReadable && paymentRows ? (
        <Card variant="outlined">
          <CardContent><Stack spacing={2}>
            <Typography variant="h6">Reviewed payment submission group</Typography>
            <Typography variant="body2" color="text.secondary">
              Open each draft below and review its payment and allocations before adding it. Submit at most 25 reviewed outbound THB drafts together; each requires its own existing approval workflow.
            </Typography>
            <Button variant="outlined" disabled={busy || !!pending || runMembers.length>=25 || !allowed('submit') ||
              scopedDetail?.paymentDirection!=='OUTBOUND' || scopedDetail?.currencyCode!=='THB' || !scopedDetail?.reviewPin ||
              runMembers.some(m=>m.paymentId===scopedDetail?.id)}
              onClick={()=>{
                const row=scopedDetail;
                if (pendingRunState(queryClient,projectId) || !row?.reviewPin || !allowed('submit') || row.paymentDirection!=='OUTBOUND' || row.currencyCode!=='THB') return;
                setRunMembers(old=>old.length>=25 || old.some(m=>m.paymentId===row.id) ? old :
                  [...old,{projectId:row.projectId,paymentId:row.id,expectedReviewPin:row.reviewPin!,paymentNumber:row.paymentNumber,amount:row.amount,revision:paymentRunRevision(row)}]);
              }}>Add current reviewed draft</Button>
            {activeMembers.map(m=><Stack key={m.paymentId} direction="row" spacing={1} alignItems="center">
              <Typography>{m.paymentNumber} — THB {m.amount}</Typography>
              <Button disabled={busy} onClick={()=>selectPayment(m.paymentId)}>Review</Button>
              <Button disabled={busy||!!pending} onClick={()=>setRunMembers(old=>old.filter(x=>x.paymentId!==m.paymentId))}>Remove</Button>
            </Stack>)}
            <TextField select label="Submission group workflow" value={workflowRows?.some(w=>w.workflowCode===activeWorkflow)?activeWorkflow:''} disabled={busy || !!pending || !workflowRows}
              onChange={event=>setRunWorkflow(event.target.value)}>
              {(workflowRows??[]).map(w=><MenuItem key={w.workflowCode} value={w.workflowCode}>{w.workflowCode}</MenuItem>)}
            </TextField>
            {pending?<Alert severity="warning">An outstanding submission is retained for this authenticated workspace. Retry the exact command, or inspect recorded groups before discarding it.</Alert>:null}
            {pending&&!pendingVisible?<Alert severity="warning">Current member evidence is unavailable. Retained payment details are hidden.</Alert>:null}
            {pending?<Button disabled={busy} onClick={()=>{if(window.confirm('Discard this outstanding retry command? This does not undo a committed submission. Inspect recorded groups before preparing a new one.')){if(releaseRun(queryClient,pending)){setRunMembers([]);setRunWorkflow('');runSubmit.reset();}}}}>Discard outstanding retry</Button>:null}
            {runSubmit.isError ? <Alert severity="error">{message(runSubmit.error)} Retry the same unchanged group if the outcome is uncertain; if stale, review each draft again.</Alert> : null}
            {runSubmit.isSuccess ? <Alert severity="success">Submission group recorded. Individual approval is still required.</Alert> : null}
            {activeMembers.length>0&&!groupCommand?<Alert severity="warning">Current draft evidence or workflow is unavailable or changed. Remove stale selections and review again.</Alert>:null}
            {groupCommand?.kind==='NEW'?<Typography>Reviewed draft total: THB {formatRunSatang(groupCommand.draftSatang)}</Typography>:null}
            {groupCommand?.kind==='RETRY'?<Alert severity="info">Retry sends the same outstanding command and original review pins; current payment states may have changed.</Alert>:null}
            <Button variant="contained" disabled={busy || !groupCommand}
              onClick={()=>{if(window.confirm('Submit these reviewed drafts for individual approval?'))runSubmit.mutate();}}>
              {groupCommand?.kind==='RETRY'?'Retry same reviewed group':'Submit reviewed group'} ({activeMembers.length})
            </Button>
          </Stack></CardContent>
        </Card>
      ) : null}

      {current ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={2}>
              <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                <Typography variant="h6">{current.paymentNumber}</Typography>
                <Chip label={current.state} size="small" />
                <Chip label={current.paymentDirection} size="small" variant="outlined" />
                <Typography>
                  {current.currencyCode} {current.amount}
                </Typography>
              </Stack>

              <Typography variant="body2" color="text.secondary">
                {current.supplier
                  ? 'Supplier · ' + current.supplier.supplierName
                  : current.customer
                    ? 'Customer · ' + current.customer.customerName
                    : current.subcontractor
                      ? 'Subcontractor · ' + current.subcontractor.subcontractorName
                      : 'No counterparty'}
              </Typography>

              {permissions.includes('documents.document.view') && <>
                <Button sx={{ alignSelf: 'flex-start' }} onClick={() => {
                  setDocumentsForPayment(open => open === current.id ? '' : current.id);
                }}>{documentsForPayment === current.id ? 'Hide payment documents' : 'View payment documents'}</Button>
                {documentsForPayment === current.id && <DocumentTargetPanel
                  key={current.projectId + ':' + current.id}
                  projectId={current.projectId}
                  fixedTarget={{ entityType: 'PAYMENT', id: current.id, title: 'Payment documents' }}
                  canUpload={permissions.includes('documents.document.upload') && permissions.includes('documents.document.link')}
                  canArchive={false}
                />}
              </>}

              <VoucherButton key={'voucher:' + current.id} voucher={paymentVoucher(current)} companyId={current.companyId} />
              {current.paymentDirection === 'OUTBOUND' && (current.state === 'APPROVED' || current.state === 'CANCELLED') ? <PaymentProofPanel
                key={'proof:' + current.id} paymentId={current.id} projectId={current.projectId} permissions={permissions}
                onPaymentChanged={() => refreshPayment(current.id, current.projectId)}
              /> : null}
              {permissions.includes('finance.cheque.view') && current.paymentDirection === 'OUTBOUND' &&
                (current.state === 'APPROVED' || current.state === 'CANCELLED') ? <PaymentChequePanel
                key={'cheque:' + current.id} paymentId={current.id} projectId={current.projectId} approved={current.state === 'APPROVED'}
                permissions={permissions} onPaymentChanged={() => refreshPayment(current.id, current.projectId)}
              /> : null}

              {draft && canEdit ? (
                <Stack spacing={2}>
                  <Divider />
                  <Typography variant="subtitle1">Draft header</Typography>
                  {!headerReviewCurrent ? <Alert severity="warning">Current payment review evidence is unavailable. Refresh and review the draft before saving.</Alert> : null}
                  <Button variant="text" disabled={busy} onClick={() => {
                    saveHeader.reset();
                    void refreshPayment(current.id,current.projectId);
                  }}>Refresh draft header</Button>
                  <TextField
                    type="date"
                    label="Payment date"
                    value={headerDate}
                    disabled={busy||!headerReviewCurrent}
                    onChange={(event) => setHeaderDate(event.target.value)}
                    InputLabelProps={{ shrink: true }}
                  />
                  <TextField
                    label="Amount"
                    value={headerAmount}
                    disabled={busy||!headerReviewCurrent}
                    onChange={(event) => setHeaderAmount(event.target.value)}
                  />
                  <TextField
                    label="Payment method"
                    value={headerMethod}
                    disabled={busy||!headerReviewCurrent}
                    onChange={(event) => setHeaderMethod(event.target.value)}
                  />
                  <TextField
                    label="Reference"
                    value={headerReference}
                    disabled={busy||!headerReviewCurrent}
                    onChange={(event) => setHeaderReference(event.target.value)}
                  />
                  <Button
                    variant="outlined"
                    disabled={!allowed('edit')||!headerReviewCurrent}
                    onClick={() => saveHeader.mutate()}
                  >
                    Save Draft Header
                  </Button>
                </Stack>
              ) : null}

              <Divider />
              <Typography variant="subtitle1">Allocations</Typography>
              {draft ? allocationCapacity ? <Typography variant="body2">Remaining payment amount to allocate: {current.currencyCode} {formatAllocationMinor(allocationCapacity.remaining)} (invoice capacity checked on save)</Typography> : <Alert severity="warning">Current allocation amounts could not be reconciled. Reload before editing.</Alert> : null}
              {pendingAllocation && canRetryAllocationCommand(correctionContext) ? <Alert severity="warning">
                <Stack spacing={1}>
                  <Typography variant="body2">An allocation {pendingAllocation.kind==='ADD'?'addition':'removal'} has an unconfirmed response. Refresh and inspect recorded allocations or retry the original request.</Typography>
                  <Button disabled={busy||!!pendingCorrection} onClick={()=>allocationMutation.mutate({mode:'RETRY',command:pendingAllocation,projectId,paymentId})}>Retry same allocation request</Button>
                  <Button disabled={busy} onClick={()=>void refreshPayment(current.id,current.projectId)}>Refresh allocations</Button>
                  <Button disabled={busy} onClick={()=>{if(window.confirm('Discard this outstanding request? This does not undo a committed allocation change.')&&discardAllocationCommand(queryClient,pendingAllocation))allocationMutation.reset();}}>Discard outstanding allocation request</Button>
                </Stack>
              </Alert> : null}
              {pendingCorrection && canRetryCorrection(correctionContext) ? <Alert severity="warning">
                <Stack spacing={1}>
                  <Typography variant="body2">An allocation correction to {pendingCorrection.amount} {current.currencyCode} has an unconfirmed response. Retry the same request, or refresh and inspect the recorded allocations before discarding it.</Typography>
                  <Button disabled={busy} onClick={()=>replaceAllocation.mutate({mode:'retry',command:pendingCorrection})}>Retry same allocation correction</Button>
                  <Button disabled={busy} onClick={()=>{if(window.confirm('Discard the outstanding correction? This does not undo a committed change. Inspect the current allocations first.')){if(discardCorrection(queryClient,pendingCorrection)){setAllocationCorrection(null);replaceAllocation.reset();}}}}>Discard outstanding correction</Button>
                  <Button disabled={busy} onClick={()=>void refreshPayment(current.id,current.projectId)}>Refresh payment</Button>
                </Stack>
              </Alert> : null}
              {allAllocations.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No allocations. A Payment may remain partially or wholly
                  unallocated.
                </Typography>
              ) : (
                allAllocations.map((allocation) => (
                  <Stack
                    key={allocation.targetType + ':' + allocation.id}
                    direction="row"
                    spacing={1}
                    alignItems="center"
                    justifyContent="space-between"
                  >
                    <Typography variant="body2">
                      {allocation.label} · {current.currencyCode}{' '}
                      {allocation.amount}
                    </Typography>
                    {allocation.targetType === 'SUPPLIER_INVOICE' &&
                    onOpenSource &&
                    canOpenSourceLink('finance', permissions) ? (
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => {
                          const target = sourceLinkTarget(
                            'finance',
                            current.projectId,
                            allocation.targetId,
                          );
                          if (target) onOpenSource(target);
                        }}
                      >
                        Open supplier invoice
                      </Button>
                    ) : null}
                    {allocation.targetType === 'SUBCONTRACT_CERTIFICATION' &&
                    onOpenSource &&
                    canOpenSourceLink('subcontracts', permissions) &&
                    permissions.includes('subcontracts.claim.view') &&
                    permissions.includes('subcontracts.certification.view') ? (
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => {
                          const target = sourceLinkTarget(
                            'subcontracts',
                            current.projectId,
                            allocation.targetId,
                            undefined,
                            'subcontract-certification',
                          );
                          if (target) onOpenSource(target);
                        }}
                      >
                        Open certification
                      </Button>
                    ) : null}
                    {draft && canEdit && !pendingCorrection ? (
                      allocationCorrection?.projectId===current.projectId&&
                      allocationCorrection.paymentId===current.id&&
                      allocationCorrection.allocationId===allocation.id ? (
                        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                          <TextField size="small" label="Correct allocation amount"
                            value={allocationCorrection.amount}
                            disabled={busy}
                            onChange={event=>setAllocationCorrection(previous=>previous?{...previous,amount:event.target.value}:previous)}
                            inputProps={{inputMode:'decimal'}}/>
                          <Button size="small" variant="contained"
                            disabled={!allowed('edit')||!withinDraftAllocationCapacity(allocationCapacity,allocationCorrection.amount.trim(),allocation.id)}
                            onClick={()=>replaceAllocation.mutate({mode:'new',command:{...allocationCorrection,amount:allocationCorrection.amount.trim()}})}>
                            Save correction
                          </Button>
                          <Button size="small" disabled={busy} onClick={()=>setAllocationCorrection(null)}>Cancel</Button>
                        </Stack>
                      ) : (
                        <Button size="small" disabled={!allowed('edit')||!allocationCapacity}
                          onClick={()=>{replaceAllocation.reset();setAllocationCorrection({
                            projectId:current.projectId,paymentId:current.id,allocationId:allocation.id,
                            targetType:allocation.targetType,amount:allocation.amount,
                          });}}>
                          Correct amount
                        </Button>
                      )
                    ) : null}
                    {draft && canEdit ? (
                      <Button
                        size="small"
                        color="error"
                        disabled={!allowed('edit')}
                        onClick={() =>
                          allocationMutation.mutate({
                            mode:'REMOVE',projectId,paymentId,allocationId: allocation.id,
                            targetType: allocation.targetType,
                          })
                        }
                      >
                        Remove
                      </Button>
                    ) : null}
                  </Stack>
                ))
              )}

              {draft && canEdit ? (
                <Stack spacing={2}>
                  <TextField
                    select
                    label="Allocation target"
                    value={allocationTarget}
                    onChange={(event) =>
                      setAllocationTarget(event.target.value)
                    }
                  >
                    {allocationChoices.map((choice) => (
                      <MenuItem key={choice.value} value={choice.value}>
                        {choice.label}
                      </MenuItem>
                    ))}
                  </TextField>
                  <TextField
                    label="Allocation amount"
                    value={allocationAmount}
                    onChange={(event) =>
                      setAllocationAmount(event.target.value)
                    }
                  />
                  <Button
                    variant="outlined"
                    disabled={
                      !allowed('edit') ||
                      !allocationChoices.some(choice=>choice.value===allocationTarget) ||
                      !withinDraftAllocationCapacity(allocationCapacity,allocationAmount)
                    }
                    onClick={() => allocationMutation.mutate({mode:'ADD',projectId,paymentId})}
                  >
                    Add Allocation
                  </Button>
                </Stack>
              ) : null}

              {current.state === 'DRAFT' && canSubmit ? (
                <Stack spacing={2}>
                  <Divider />
                  <TextField
                    select
                    label="Approval workflow"
                    value={workflowReady?workflowCode:''}
                    disabled={!workflowRows||busy}
                    onChange={(event) => setWorkflowCode(event.target.value)}
                  >
                    {(workflowRows ?? []).map((workflow) => (
                      <MenuItem
                        key={workflow.id}
                        value={workflow.workflowCode}
                      >
                        {workflow.workflowName}
                      </MenuItem>
                    ))}
                  </TextField>
                  <Button
                    variant="contained"
                    disabled={!allowed('submit') || !workflowReady}
                    onClick={() => workflowAction.mutate('submit')}
                  >
                    Submit Payment
                  </Button>
                </Stack>
              ) : null}

              {current.state === 'SUBMITTED' && (canApprove || canReject) ? (
                <Stack spacing={2}>
                  <Divider />
                  <TextField
                    label="Decision comment"
                    multiline
                    minRows={2}
                    value={actionComment}
                    onChange={(event) => setActionComment(event.target.value)}
                  />
                  <Stack direction="row" spacing={1}>
                    {canApprove ? (
                      <Button
                        variant="contained"
                        disabled={!allowed('approve')}
                        onClick={() => workflowAction.mutate('approve')}
                      >
                        Approve
                      </Button>
                    ) : null}
                    {canReject ? (
                      <Button
                        color="error"
                        variant="outlined"
                        disabled={!allowed('reject')}
                        onClick={() => workflowAction.mutate('reject')}
                      >
                        Reject
                      </Button>
                    ) : null}
                  </Stack>
                </Stack>
              ) : null}

              {cancellation && canRetryCancellation(cancellationContext) ? (
                <Alert severity="warning">
                  <Stack spacing={1}>
                    <Typography variant="body2">The cancellation response is unconfirmed. Refresh the payment or retry the original request.</Typography>
                    <Button disabled={busy} onClick={() => cancelPayment.mutate({mode: 'RETRY', command: cancellation, projectId, paymentId})}>Retry same cancellation</Button>
                    <Button disabled={busy} onClick={() => void refreshPayment(current.id, current.projectId)}>Refresh cancellation status</Button>
                    <Button disabled={busy} onClick={() => {
                      if (window.confirm('Discard the outstanding cancellation request? A recorded cancellation will remain in effect.') && discardCancellation(queryClient, cancellation)) cancelPayment.reset();
                    }}>Discard outstanding cancellation</Button>
                  </Stack>
                </Alert>
              ) : null}

              {current.state === 'APPROVED' && canCancel && !cancellation ? (
                <Stack spacing={2}>
                  <Divider />
                  <TextField
                    label="Cancellation reason"
                    multiline
                    minRows={2}
                    value={cancellationReason}
                    onChange={(event) =>
                      setCancellationReason(event.target.value)
                    }
                  />
                  <Button
                    color="error"
                    variant="outlined"
                    disabled={
                      !allowed('cancel') || !cancellationReason.trim()
                    }
                    onClick={() => cancelPayment.mutate({mode: 'NEW', projectId, paymentId})}
                  >
                    Cancel Approved Payment
                  </Button>
                </Stack>
              ) : null}

              {current.approvalInstance ? (
                <Stack spacing={1}>
                  <Divider />
                  <Typography variant="subtitle1">Approval history</Typography>
                  {current.approvalInstance.actions.map((action) => (
                    <Typography key={action.id} variant="body2">
                      Step {action.approvalStep?.stepNo ?? '—'} ·{' '}
                      {action.action} · {action.actionByUser?.displayName ?? '—'} ·{' '}
                      {new Date(action.actionAt).toLocaleString()}
                      {action.comment ? ' · ' + action.comment : ''}
                    </Typography>
                  ))}
                </Stack>
              ) : null}

              {current.state === 'CANCELLED' ? (
                <Alert severity="info">
                  Cancelled by {current.cancelledBy?.displayName ?? '—'}
                  {current.cancelledAt
                    ? ' · ' + new Date(current.cancelledAt).toLocaleString()
                    : ''}
                  {' · '}
                  {current.cancellationReason ?? 'No reason retained.'}
                </Alert>
              ) : null}
            </Stack>
          </CardContent>
        </Card>
      ) : null}
    </Stack>
  );
}
