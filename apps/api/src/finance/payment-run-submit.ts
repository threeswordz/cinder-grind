import { createHash } from 'node:crypto';

export type RunMember = { paymentId: string; expectedReviewPin: string };
export type PaymentRunRequest = { workflowCode: string; actionKey: string; members: readonly RunMember[] };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha = /^[a-f0-9]{64}$/;
const shape = (v: unknown, keys: string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Reflect.ownKeys(v).length === keys.length && keys.every(k => { const d = Object.getOwnPropertyDescriptor(v,k); return d?.enumerable && Object.hasOwn(d,'value'); });
export function normalizePaymentRun(input: unknown): PaymentRunRequest {
  const invalid = (): never => { throw Error('PAYMENT_RUN_INVALID'); };
  if (!shape(input,['workflowCode','actionKey','members']) || typeof input.workflowCode !== 'string' || !input.workflowCode.trim() || input.workflowCode.length > 80 || typeof input.actionKey !== 'string' || !input.actionKey.trim() || input.actionKey.length > 120 || !Array.isArray(input.members) || input.members.length < 1 || input.members.length > 25) return invalid();
  const members: RunMember[] = [];
  for (const m of input.members) {
    if (!shape(m,['paymentId','expectedReviewPin']) || typeof m.paymentId !== 'string' || !uuid.test(m.paymentId) || typeof m.expectedReviewPin !== 'string' || !sha.test(m.expectedReviewPin)) return invalid();
    members.push({paymentId:m.paymentId.toLowerCase(),expectedReviewPin:m.expectedReviewPin});
  }
  members.sort((a,b)=>a.paymentId.localeCompare(b.paymentId));
  if (new Set(members.map(m=>m.paymentId)).size !== members.length) return invalid();
  return {workflowCode:input.workflowCode.trim(),actionKey:input.actionKey.trim(),members};
}
export function paymentRunMemberKey(actionKey: string, paymentId: string) {
  return 'RUN:' + createHash('sha256').update(JSON.stringify(['PAYMENT_RUN_V1',actionKey,paymentId])).digest('hex');
}
// The service owns a single transaction and all locks. Never catch an operation failure here.
export async function executePaymentRun<Row>(run: PaymentRunRequest, operations: {
  validateScope(member: RunMember): Promise<void>;
  claim(run: PaymentRunRequest): Promise<boolean>;
  submit(member: RunMember, actionKey: string): Promise<Row>;
  read(member: RunMember): Promise<Row>;
  audit(run: PaymentRunRequest, rows: readonly Row[]): Promise<void>;
}): Promise<{replayed: boolean; rows: Row[]}> {
  for (const member of run.members) await operations.validateScope(member);
  const replayed = await operations.claim(run);
  const rows: Row[] = [];
  for (const member of run.members) rows.push(replayed ? await operations.read(member) : await operations.submit(member,paymentRunMemberKey(run.actionKey,member.paymentId)));
  if (!replayed) await operations.audit(run,rows);
  return {replayed,rows};
}
