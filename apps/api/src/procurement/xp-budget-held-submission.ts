// Internal, non-routed XP-04 execution lane. This uses the actual domain command
// transaction, not a separate simulation. Only the independently marked
// migrated disposable DB and the dedicated executor can enter the lane.
import { ForbiddenException } from '@nestjs/common';
import { CostControlService, sumCostControlDecimals } from '../cost-control/cost-control.service';
import { validD02DecisionTransition, validD02PoDecisionScope, validD02PoRejectionTransition, validD02CoveredCertificationSubmission, validD06ReviewedBudgetRevision, validD04MappedCertificationDecision, validD04SubcontractRelease } from './xp-budget-decision-transition';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead, type XpAuthorityReadTransaction } from '../authorization/xp-authority-transaction';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { enforceD02AfterHeldSubmission } from './xp-budget-d02-reservation';
import { readXpBudgetSources } from './xp-budget-source-reader';
import { summarizeXpBudgetSources } from './xp-budget-source-totals';
import { discoverXpBudgetProjectClosure } from './xp-budget-project-closure';
import { openHeldBudgetWriterScope } from './xp-budget-writer-scope';
import { readHeldSubcontractExposure, readHeldSubcontractRelease } from './xp-budget-subcontract-exposure';

type SubmissionCommand = 'finance.client_invoice.submit' | 'finance.supplier_invoice.submit' | 'procurement.po.submit' | 'procurement.po.consolidated_submit' | 'subcontracts.certification.submit';
type ReleaseCommand = 'subcontracts.certification.reverse' | 'subcontracts.variation.reverse' | 'subcontracts.agreement.cancel';
// One fixture login per release, so no identity can perform another's action.
const releases = {
  'subcontracts.certification.reverse': {entityType:'SUBCONTRACT_CERTIFICATION',role:'xp_budget_certification_reverser'},
  'subcontracts.variation.reverse': {entityType:'SUBCONTRACT_VARIATION',role:'xp_budget_variation_reverser'},
  'subcontracts.agreement.cancel': {entityType:'SUBCONTRACT_AGREEMENT',role:'xp_budget_agreement_canceller'},
} as const;
type Command = SubmissionCommand | 'finance.supplier_invoice.reject' | 'procurement.po.approve' | 'procurement.po.cancel' | 'procurement.po.reject' | 'budget.revision.approve' | 'subcontracts.certification.approve' | 'subcontracts.certification.reject' | ReleaseCommand;
type Discover = (scope: XpAuthorityReadTransaction) => Promise<readonly string[]>;
type Effect<T> = (scope: XpAuthorityReadTransaction) => Promise<T>;
function hold(): never {
  throw new ForbiddenException({ code: 'XP_BUDGET_PROTECTED_SUBMISSION_HOLD', detail: 'Protected submission not available.' });
}

// No caller-supplied IDs or callback from HTTP. Service-owned discovery and
// command bodies are deliberately restricted to internal draft submission.
// The first Company fence and live actor/role/session read precede all scope
// discovery; a failed budget/evidence/ACL/domain check rolls back EVERYTHING.
export function withHeldXpBudgetSubmission<T>(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  identity: string, command: SubmissionCommand, discover: Discover, submit: Effect<T>,
) {
  return withHeldXpBudgetMutation(prisma,access,request,identity,command,discover,submit);
}

// Separate fixture login and fixed command; never grant decision privileges to
// the original submission executor or expose a new HTTP entry point.
export function withHeldXpBudgetSupplierRejection<T>(
  prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,
  identity:string,discover:Discover,reject:Effect<T>,
) {
  return withHeldXpBudgetMutation(prisma,access,request,identity,'finance.supplier_invoice.reject',discover,reject);
}

// Fixed, non-routed PO decision compositions. Separate fixture principals
// are intentionally not provisioned by the existing submission/rejector ACL.
export function withHeldXpBudgetPoAmendmentApproval<T>(
 prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,
 identity:string,orderId:string,discover:Discover,approve:Effect<T>,
) {
 return withHeldXpBudgetMutation(prisma,access,request,identity,'procurement.po.approve',discover,approve,orderId);
}
export function withHeldXpBudgetPoCancellation<T>(
 prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,
 identity:string,orderId:string,discover:Discover,cancel:Effect<T>,
) {
 return withHeldXpBudgetMutation(prisma,access,request,identity,'procurement.po.cancel',discover,cancel,orderId);
}

// Separate held identity: never reuse submission, invoice rejection or amendment grants.
export function withHeldXpBudgetPoRejection<T>(
 prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,
 identity:string,orderId:string,discover:Discover,reject:Effect<T>,
) {
 return withHeldXpBudgetMutation(prisma,access,request,identity,'procurement.po.reject',discover,reject,orderId);
}

// Dedicated fixture-only final Cost BOQ revision approval. Existing reviewed
// revision ancestry is retained; no DEC-047 or other exception is synthesized.
export function withHeldXpBudgetRevisionApproval<T>(
 prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,identity:string,
 revisionId:string,discover:Discover,approve:Effect<T>,
) {
 return withHeldXpBudgetMutation(prisma,access,request,identity,'budget.revision.approve',discover,approve,revisionId);
}

export function withHeldXpBudgetCertificationDecision<T>(
 prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,identity:string,
 certificationId:string,action:'APPROVE'|'REJECT',discover:Discover,decide:Effect<T>,
) {
 if(action!=='APPROVE'&&action!=='REJECT')hold();
 return withHeldXpBudgetMutation(prisma,access,request,identity,
   action==='APPROVE'?'subcontracts.certification.approve':'subcontracts.certification.reject',discover,decide,certificationId);
}

// Fixed, non-routed reversal/cancellation of an approved subcontract record.
export function withHeldXpBudgetSubcontractRelease<T>(
 prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,identity:string,
 command:ReleaseCommand,targetId:string,discover:Discover,release:Effect<T>,
) {
 if(!Object.hasOwn(releases,command)||!targetId)hold();
 return withHeldXpBudgetMutation(prisma,access,request,identity,command,discover,release,targetId);
}

// Bind the expected exchange to persisted assessed claim lines, not values
// from the caller or a free-form amount. The canonical before-read separately
// verifies reciprocal approval, mapped ceiling and all recognized obligations.
async function readHeldCertificationDecisionAllocation(scope:XpAuthorityReadTransaction,ids:readonly string[],id:string) {
 const {tx,auth}=scope;
 const row=await tx.subcontractCertification.findFirst({where:{id,companyId:auth.companyId},include:{
   claim:{include:{lines:{include:{workOrder:true}}}},assessment:true}});
 if(!row||row.state!=='SUBMITTED'||row.currencyCode!=='THB'||!ids.includes(row.projectId)||
   row.claim.state!=='ASSESSED'||row.assessment.state!=='ASSESSED'||!row.assessment.assessedAmount.eq(row.certifiedGross)||
   !row.certifiedGross.isFinite()||row.certifiedGross.isNegative()||!row.claim.lines.length||
   !sumCostControlDecimals(row.claim.lines.map(l=>l.amount)).eq(row.certifiedGross))hold();
 const byCategory=new Map<string,(typeof row.certifiedGross)[]>();
 for(const line of row.claim.lines){
   const wo=line.workOrder;
   if(line.companyId!==row.companyId||line.projectId!==row.projectId||line.agreementId!==row.agreementId||
     line.claimId!==row.claimId||!line.amount.isFinite()||line.amount.isNegative()||
     !wo||wo.companyId!==row.companyId||wo.projectId!==row.projectId||wo.agreementId!==row.agreementId||
     wo.approvalState!=='APPROVED'||!wo.wbsElementId||!wo.costCodeId)hold();
   const category=JSON.stringify([wo.wbsElementId,wo.costCodeId]);
   const list=byCategory.get(category)??[];list.push(line.amount);byCategory.set(category,list);
 }
 return {projectId:row.projectId,gross:row.certifiedGross.toFixed(),
   allocations:[...byCategory].map(([category,amounts])=>({category,amount:sumCostControlDecimals(amounts).toFixed()}))};
}

async function withHeldXpBudgetMutation<T>(
  prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,
  identity:string,command:Command,discover:Discover,effect:Effect<T>,targetOrderId?:string,
) {
  if (process.env.NODE_ENV !== 'test' || !/^[a-f0-9]{32}$/.test(identity)) hold();
  return withXpAuthorityRead(prisma, request, async scope => {
    const { tx, auth } = scope;
    const target = await tx.$queryRaw<{db:string;role:string;session:string;marker:string;version:string;safe:boolean}[]>`
      SELECT current_database() AS db, current_user AS role, session_user AS session,
        current_setting('xp_budget_fixture.identity', true) AS marker,
        current_setting('server_version_num') AS version,
        NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication OR r.rolinherit)
          AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid)
          AND NOT pg_has_role(session_user,d.datdba,'MEMBER') AS safe
      FROM pg_roles r CROSS JOIN pg_database d
      WHERE r.rolname=current_user AND d.datname=current_database()
    `;
    const row = target[0];
    const coveredCertification=command==='subcontracts.certification.submit';
    const consolidatedSubmission=command==='procurement.po.consolidated_submit';
    const revisionApproval=command==='budget.revision.approve';
    const certificationDecision=command==='subcontracts.certification.approve'?'APPROVE':command==='subcontracts.certification.reject'?'REJECT':null;
    const poRejection=command==='procurement.po.reject';
    const rejection=command==='finance.supplier_invoice.reject'||poRejection;
    const cancellation=command==='procurement.po.cancel';
    const amendment=command==='procurement.po.approve';
    const decision=rejection?'REJECTION':cancellation?'CANCELLATION':amendment?'AMENDMENT_APPROVAL':null;
    const release=command in releases?releases[command as ReleaseCommand]:null;
    const requiredRole=release?release.role:certificationDecision==='APPROVE'?'xp_budget_certification_approver':certificationDecision==='REJECT'?'xp_budget_certification_rejector':revisionApproval?'xp_budget_revision_approver':consolidatedSubmission?'xp_budget_consolidated_submitter':coveredCertification?'xp_budget_certification_submitter':poRejection?'xp_budget_po_rejector':rejection?'xp_budget_rejector':cancellation?'xp_budget_po_canceller':amendment?'xp_budget_po_amender':'xp_budget_executor';
    if (target.length !== 1 || !row || row.db !== 'erp_xp_budget_'+identity ||
      row.role !== requiredRole || row.session !== row.role || row.marker !== identity ||
      row.version !== '170011' || row.safe !== true ||
      !auth.permissions.includes(consolidatedSubmission?'procurement.po.submit':command) || !auth.permissions.includes('budget.cost.full_view')) hold();
    const ids = await discoverXpBudgetProjectClosure(scope, await discover(scope), async id=>{
      await access.assertAccess(auth,id,tx);
      if(!await tx.project.findFirst({where:{id,companyId:auth.companyId,isActive:true},select:{id:true}}))hold();
    });
    const checkScope = async (_tx: typeof tx, projects: readonly string[]) => {
      if (_tx !== tx || !projects.length) return false;
      for (const id of projects) {
        await access.assertAccess(auth, id, tx);
        if (!await tx.project.findFirst({where:{id,companyId:auth.companyId,isActive:true},select:{id:true}})) return false;
      }
      return true;
    };
    const receipt = await openHeldBudgetWriterScope(scope, ids, checkScope, async (_tx, locked) => {
      if (_tx !== tx) hold();
      const snapshot = await readXpBudgetSources(scope, locked, checkScope);
      const affected = [...new Set([...locked, ...snapshot.affectedProjectIds])].sort();
      // THB source evidence is required, but these totals are NOT spendable
      // headroom. Do not infer limits or grant spend from this receipt.
      const totals = summarizeXpBudgetSources(snapshot);
      if (totals.projects.length !== locked.length ||
          totals.projects.some(p => p.currencyCode !== 'THB' || !locked.includes(p.projectId))) hold();
      // The existing Cost Control calculation is the canonical source for
      // recognized actual and remaining commitments. Reuse it under precisely
      // the same transaction and locked project set; never infer spendability.
      // All approved source families must be inside the same locked scope.
      // Only the internal report receives exact selected approved head IDs;
      // the ordinary UI/portfolio query remains unchanged.
      const costExposure = await Promise.all(locked.map(async projectId => {
        const row = await new CostControlService(prisma, access).readHeldBudgetCategoryExposure(tx, auth, projectId,
          snapshot.familyHeads.map(h=>h.orderId));
        const source = totals.projects.find(r=>r.projectId===projectId);
        if (!source || row.baseCurrencyCode !== 'THB' || !row.budgetBaseline.current ||
            !row.totals.revisedBudget.eq(source.approvedBudgetLineTotal) ||
            !row.totals.committedCost.procurement.eq(source.approvedPoLineTotal)) return hold();
        const actualPlusRemaining = sumCostControlDecimals([row.totals.actualCost.total,row.totals.remainingCommitment.total]);
        const unconsumedBaseline = sumCostControlDecimals([row.totals.revisedBudget,actualPlusRemaining.negated()]);
        return {projectId,currencyCode:'THB' as const,revisedBudget:row.totals.revisedBudget.toFixed(),
          recognizedActual:row.totals.actualCost.total.toFixed(),remainingCommitment:row.totals.remainingCommitment.total.toFixed(),
          actualPlusRemaining:actualPlusRemaining.toFixed(),unconsumedBaseline:unconsumedBaseline.toFixed(),
          forecastCost:row.totals.forecastCost.toFixed(),forecastVariance:row.totals.variance.toFixed(),
          spendAdmission:false as const};
      }));
      return { affectedProjectIds: affected, value: {...totals,costExposure} };
    });
    const readReservations=async()=>{
      const snapshot=await readXpBudgetSources(scope,ids,checkScope);
      const evidence=await Promise.all(ids.map(async projectId=>{
        const report=await new CostControlService(prisma,access).readHeldBudgetCategoryExposure(tx,auth,projectId,snapshot.familyHeads.map(h=>h.orderId));
        return enforceD02AfterHeldSubmission(scope,snapshot,report,projectId);
      }));
      return {snapshot,evidence};
    };
    // Canonical report per locked Project, with subcontract exposure separated
    // from every other source so neither can move under cover of the other.
    const releaseView=async(projectId:string,orderIds:readonly string[],
      exposure:Awaited<ReturnType<typeof readHeldSubcontractExposure>>)=>{
      const report=await new CostControlService(prisma,access).readHeldBudgetCategoryExposure(tx,auth,projectId,orderIds);
      const less=(total:typeof report.totals.revisedBudget,part:typeof total|undefined)=>part?sumCostControlDecimals([total,part.negated()]):total;
      const other=report.dimensionBreakdown.map(r=>[r.wbs?.id??null,r.costCode?.id??null,r.revisedBudget.toFixed(),
        less(r.actualCost.total,r.actualCost.subcontract).toFixed(),less(r.remainingCommitment.total,r.remainingCommitment.subcontract).toFixed()])
        .filter(r=>r.slice(2).some(v=>v!=='0')).map(r=>JSON.stringify(r)).sort();
      return {projectId,actual:report.totals.actualCost.subcontract?.toFixed()??'0',
        remaining:report.totals.remainingCommitment.subcontract?.toFixed()??'0',otherExposure:JSON.stringify(other),
        categories:[...exposure].map(([category,row])=>({category,actual:row.actual.toFixed(),remaining:row.remaining.toFixed()}))};
    };
    const readRelease=async()=>{
      if(!release||!targetOrderId)return hold();
      const snapshot=await readXpBudgetSources(scope,ids,checkScope),orderIds=snapshot.familyHeads.map(h=>h.orderId);
      const rows=await Promise.all(ids.map(async projectId=>{
        const expected=await readHeldSubcontractRelease(tx,auth.companyId,projectId,{entityType:release.entityType,id:targetOrderId});
        return {view:await releaseView(projectId,orderIds,expected.categories),target:expected.target};
      }));
      const targets=rows.flatMap(r=>r.target?[{projectId:r.view.projectId,actual:r.target.actual.toFixed(),
        released:r.target.released.toFixed(),restored:r.target.restored.toFixed()}]:[]);
      const target=targets[0];
      if(!target||targets.length!==1)return hold();
      return {snapshot,views:rows.map(r=>r.view),target};
    };
    const releaseBefore=release?await readRelease():null;
    const before=(decision||coveredCertification||consolidatedSubmission||revisionApproval||certificationDecision)?await readReservations():null;
    const beforeReservationEvidence=before?.evidence??[];
    const certificationAllocation=certificationDecision&&targetOrderId?
      await readHeldCertificationDecisionAllocation(scope,ids,targetOrderId):null;
    if(certificationDecision&&!certificationAllocation)hold();
    const result = await effect(scope);
    // Both numerical and domain evidence are read after the real mutation;
    // an invalid terminal decision, new exposure, or changed budget rolls
    // back the approval/cancellation, audit, CAS and writer scope together.
    const after=command==='finance.client_invoice.submit'?null:await readReservations();
    const reservationEvidence=after?.evidence??[];
    if(decision==='REJECTION'&&!validD02DecisionTransition(beforeReservationEvidence,reservationEvidence,decision))hold();
    if((decision==='CANCELLATION'||decision==='AMENDMENT_APPROVAL')&&
       (!before||!after||!targetOrderId||!validD02PoDecisionScope(before.snapshot,after.snapshot,beforeReservationEvidence,reservationEvidence,targetOrderId,decision)))hold();
    if(poRejection&&(!before||!after||!targetOrderId||!validD02PoRejectionTransition(before.snapshot,after.snapshot,targetOrderId)))hold();
    // Consolidated submission may reserve an increment but cannot alter the
    // selected approved family/budget snapshot in any locked Project.
    if(consolidatedSubmission&&(!before||!after||JSON.stringify(before.snapshot)!==JSON.stringify(after.snapshot)))hold();
    if(certificationDecision&&(!before||!after||!certificationAllocation||
      JSON.stringify(before.snapshot)!==JSON.stringify(after.snapshot)||
      !validD04MappedCertificationDecision(before.evidence,after.evidence,certificationAllocation.projectId,
        certificationAllocation.gross,certificationAllocation.allocations,certificationDecision)))hold();
    if(revisionApproval&&(!before||!after||!targetOrderId||
      !validD06ReviewedBudgetRevision(before.snapshot,after.snapshot,before.evidence,after.evidence,targetOrderId)))hold();
    if(coveredCertification&&(!before||!after||JSON.stringify(before.snapshot)!==JSON.stringify(after.snapshot)||
      !validD02CoveredCertificationSubmission(before.evidence,after.evidence)))hold();
    if(release){
      if(!releaseBefore||!after||JSON.stringify(releaseBefore.snapshot)!==JSON.stringify(after.snapshot))hold();
      const orderIds=after.snapshot.familyHeads.map(h=>h.orderId);
      const views=await Promise.all(ids.map(async projectId=>
        releaseView(projectId,orderIds,await readHeldSubcontractExposure(tx,auth.companyId,projectId))));
      if(!validD04SubcontractRelease(releaseBefore.views,views,releaseBefore.target))hold();
    }
    return { result, subcontractRelease: releaseBefore?.target ?? null, budgetEvidence: receipt.evidence, beforeReservationEvidence, reservationEvidence, transactionId: receipt.transactionId,
      writerFenceOpened: true as const, completeBudgetAvailability: false as const, runtimeAdmission: false as const };
  });
}
