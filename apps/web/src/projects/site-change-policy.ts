import type { Locale } from '../role-ui/role-workspace-i18n';

type Side = { specification: string; quantity: string | null; unitPrice: string | null };
export type SiteChangeStage = 'PROJECT' | 'PURCHASING' | 'BUDGET' | 'FINANCE';
export type SiteChangeRequestBody = {
  kind: 'MATERIAL' | 'WORK_METHOD'; title: string; reason: string; before: Side; after: Side;
  unit: string | null; costDifference?: string; scopeChange: boolean; safetyImpact: boolean; exceedsPlan: boolean;
  projectVariation: boolean; scheduleImpactDays: number; scheduleImpact: string; documentIds: string[];
};
export type SiteChangeContent = Omit<SiteChangeRequestBody, 'documentIds' | 'costDifference'> & { costDifference: string };
/** Only the documents this person may open. */
type SiteChangeFiles = { id: string; fileName: string }[];
export type SiteChange = {
  id: string; latestEventId: string; version: number; content: SiteChangeContent;
  status: 'PENDING' | 'RETURNED' | 'APPROVED' | 'WITHDRAWN';
  waiting: SiteChangeStage[]; submittedAt: string;
  project: { id: string; projectCode: string; projectName: string };
  versions: { version: number; at: string; by: string | null; content: SiteChangeContent; files: SiteChangeFiles }[];
  decisions: { version: number; stage: SiteChangeStage; decision: 'APPROVE' | 'RETURN'; note: string | null; at: string; by: string | null }[];
  files: SiteChangeFiles;
  canDecide: boolean; canRevise: boolean; canWithdraw: boolean;
};
export type SiteChangeList = { canSubmit: boolean; truncated: boolean; next: string | null; requests: SiteChange[] };

/** Every loaded page as one list. A request that moved between two pages is shown once, as last read. */
export const joinSiteChangePages = (pages: readonly SiteChangeList[]): SiteChange[] =>
  [...new Map(pages.flatMap((page) => page.requests).map((row) => [row.id, row])).values()];

export const canViewSiteChanges = (permissions: readonly string[], roleCodes: readonly string[]): boolean =>
  ['projects.project.view', 'documents.document.view'].every((code) => permissions.includes(code)) &&
  ['PROJECT_MANAGER', 'PROCUREMENT_OFFICER', 'MANAGEMENT', 'FINANCE_MANAGER'].some((role) => roleCodes.includes(role));

export type SiteChangeForm = {
  kind: 'MATERIAL' | 'WORK_METHOD'; title: string; reason: string;
  oldSpecification: string; oldQuantity: string; oldPrice: string;
  newSpecification: string; newQuantity: string; newPrice: string;
  unit: string; costDifference: string; scopeChange: boolean; safetyImpact: boolean; exceedsPlan: boolean; projectVariation: boolean;
  scheduleImpactDays: string; scheduleImpact: string; documentIds: string[];
};
export const emptySiteChange: SiteChangeForm = {
  kind: 'MATERIAL', title: '', reason: '', oldSpecification: '', oldQuantity: '', oldPrice: '',
  newSpecification: '', newQuantity: '', newPrice: '', unit: '', costDifference: '',
  scopeChange: false, safetyImpact: false, exceedsPlan: false, projectVariation: false,
  scheduleImpactDays: '0', scheduleImpact: '', documentIds: [],
};
export function siteChangeForm({ content, files }: Pick<SiteChange, 'content' | 'files'>): SiteChangeForm {
  return {
    kind: content.kind, title: content.title, reason: content.reason,
    oldSpecification: content.before.specification, oldQuantity: content.before.quantity ?? '', oldPrice: content.before.unitPrice ?? '',
    newSpecification: content.after.specification, newQuantity: content.after.quantity ?? '', newPrice: content.after.unitPrice ?? '',
    unit: content.unit ?? '', costDifference: content.unit ? '' : content.costDifference,
    scopeChange: content.scopeChange, safetyImpact: content.safetyImpact, exceedsPlan: content.exceedsPlan, projectVariation: content.projectVariation,
    scheduleImpactDays: String(content.scheduleImpactDays), scheduleImpact: content.scheduleImpact,
    documentIds: files.map((row) => row.id),
  };
}

/** The request to send, or null while something is missing. The server checks everything again. */
export function siteChangeBody(form: SiteChangeForm): SiteChangeRequestBody | null {
  const amount = (value: string) => /^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/.test(value);
  const figures = [form.oldQuantity, form.oldPrice, form.newQuantity, form.newPrice].map((value) => value.trim());
  const priced = form.kind === 'MATERIAL' || figures.some(Boolean);
  const texts = [form.title, form.reason, form.oldSpecification, form.newSpecification, form.scheduleImpact];
  if (texts.some((value) => !value.trim()) || !form.documentIds.length || form.documentIds.length > 20) return null;
  if (priced && (!figures.every(amount) || !form.unit.trim())) return null;
  if (!priced && !/^-?(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/.test(form.costDifference.trim())) return null;
  if (!/^-?\d{1,4}$/.test(form.scheduleImpactDays.trim())) return null;
  if (form.safetyImpact) return null;
  const side = (specification: string, quantity: string, unitPrice: string): Side => ({
    specification: specification.trim(), quantity: priced ? quantity.trim() : null, unitPrice: priced ? unitPrice.trim() : null,
  });
  return {
    kind: form.kind, title: form.title.trim(), reason: form.reason.trim(),
    before: side(form.oldSpecification, form.oldQuantity, form.oldPrice),
    after: side(form.newSpecification, form.newQuantity, form.newPrice),
    unit: priced ? form.unit.trim() : null,
    ...(priced ? {} : { costDifference: form.costDifference.trim() }),
    scopeChange: form.scopeChange, safetyImpact: false, exceedsPlan: form.exceedsPlan, projectVariation: form.projectVariation,
    scheduleImpactDays: Number(form.scheduleImpactDays.trim()), scheduleImpact: form.scheduleImpact.trim(),
    documentIds: form.documentIds,
  };
}

const en = {
  title: 'Material and work-method changes', waiting: 'Changes waiting for you',
  intro: 'Record what changes, why, the cost and the schedule effect. Approval here does not change the budget, a purchase order, the usage plan or a Project Variation.',
  none: 'No change requests for this Project.', truncated: 'The 500 oldest are shown. The rest appear as you finish these.', more: 'Show older requests', loadError: 'Change requests could not be loaded.',
  add: 'New change request', revise: 'Correct and resubmit', cancel: 'Cancel', submit: 'Submit for review',
  kind: 'Type of change', MATERIAL: 'Material', WORK_METHOD: 'Work method', name: 'Short title', reason: 'Reason',
  before: 'Now', after: 'Proposed', specification: 'Specification or method', quantity: 'Quantity', price: 'Unit price (THB)', unit: 'Unit',
  cost: 'Cost difference (THB)', costHelp: 'Use a minus sign for a saving and 0 for no difference.', costAuto: 'The cost difference is calculated from the quantities and prices.',
  scope: 'Changes the scope of work', safety: 'Affects safety',
  safetyBlocked: 'A change that affects safety needs a competent safety reviewer and management. No safety reviewer is set up in ERP yet, so it cannot be sent here. Stop and ask management.',
  excess: 'Needs more than the approved usage plan', variation: 'Is a Project Variation (VO)',
  days: 'Schedule effect (days)', schedule: 'Schedule effect explained', documents: 'Drawings and photos', documentsHelp: 'Upload files in Documents first, then choose 1 to 20 here.',
  status: 'Status', PENDING: 'Waiting for', RETURNED: 'Returned for correction', APPROVED: 'Approved', WITHDRAWN: 'Withdrawn',
  PROJECT: 'another Project Manager', PURCHASING: 'Purchasing', BUDGET: 'Management', FINANCE: 'Finance', version: 'Version',
  approve: 'Approve', return: 'Return', withdraw: 'Withdraw', note: 'Note', noteHelp: 'Needed to return or withdraw.',
  approvedBy: 'Approved', returnedBy: 'Returned', submittedBy: 'Submitted',
  nextExcess: 'Next: raise the extra quantity through the excess request before buying.', nextVariation: 'Next: record the Project Variation in Cost Control.',
};
type Text = Record<keyof typeof en, string>;
const text: Record<Locale, Text> = {
  en,
  th: {
    title: 'การเปลี่ยนแปลงวัสดุและวิธีทำงาน', waiting: 'รายการเปลี่ยนแปลงที่รอคุณ',
    intro: 'บันทึกสิ่งที่เปลี่ยน เหตุผล ค่าใช้จ่าย และผลต่อแผนงาน การอนุมัติที่นี่ไม่เปลี่ยนงบประมาณ ใบสั่งซื้อ แผนการใช้วัสดุ หรืองานเปลี่ยนแปลงโครงการ (VO)',
    none: 'ไม่มีคำขอเปลี่ยนแปลงในโครงการนี้', truncated: 'แสดงคำขอเก่าที่สุด 500 รายการ รายการที่เหลือจะแสดงเมื่อดำเนินการรายการเหล่านี้แล้ว', more: 'แสดงคำขอก่อนหน้า', loadError: 'โหลดคำขอเปลี่ยนแปลงไม่สำเร็จ',
    add: 'สร้างคำขอเปลี่ยนแปลง', revise: 'แก้ไขและส่งใหม่', cancel: 'ยกเลิก', submit: 'ส่งตรวจสอบ',
    kind: 'ประเภทการเปลี่ยนแปลง', MATERIAL: 'วัสดุ', WORK_METHOD: 'วิธีทำงาน', name: 'ชื่อย่อ', reason: 'เหตุผล',
    before: 'ปัจจุบัน', after: 'ที่เสนอ', specification: 'สเปกหรือวิธีทำงาน', quantity: 'ปริมาณ', price: 'ราคาต่อหน่วย (บาท)', unit: 'หน่วย',
    cost: 'ส่วนต่างค่าใช้จ่าย (บาท)', costHelp: 'ใส่เครื่องหมายลบหากประหยัด และใส่ 0 หากไม่มีส่วนต่าง', costAuto: 'ระบบคำนวณส่วนต่างจากปริมาณและราคา',
    scope: 'เปลี่ยนขอบเขตงาน', safety: 'มีผลต่อความปลอดภัย',
    safetyBlocked: 'การเปลี่ยนแปลงที่มีผลต่อความปลอดภัยต้องผ่านผู้ตรวจสอบด้านความปลอดภัยที่มีความสามารถและผู้บริหาร ขณะนี้ยังไม่มีผู้ตรวจสอบด้านความปลอดภัยใน ERP จึงส่งที่นี่ไม่ได้ โปรดหยุดและสอบถามผู้บริหาร',
    excess: 'ใช้เกินแผนการใช้วัสดุที่อนุมัติ', variation: 'เป็นงานเปลี่ยนแปลงโครงการ (VO)',
    days: 'ผลต่อแผนงาน (วัน)', schedule: 'คำอธิบายผลต่อแผนงาน', documents: 'แบบและรูปถ่าย', documentsHelp: 'อัปโหลดไฟล์ในเมนูเอกสารก่อน แล้วเลือกที่นี่ 1 ถึง 20 ไฟล์',
    status: 'สถานะ', PENDING: 'รอ', RETURNED: 'ส่งกลับให้แก้ไข', APPROVED: 'อนุมัติแล้ว', WITHDRAWN: 'ถอนคำขอแล้ว',
    PROJECT: 'ผู้จัดการโครงการอีกท่าน', PURCHASING: 'ฝ่ายจัดซื้อ', BUDGET: 'ผู้บริหาร', FINANCE: 'ฝ่ายการเงิน', version: 'ฉบับที่',
    approve: 'อนุมัติ', return: 'ส่งกลับ', withdraw: 'ถอนคำขอ', note: 'หมายเหตุ', noteHelp: 'ต้องระบุเมื่อส่งกลับหรือถอนคำขอ',
    approvedBy: 'อนุมัติ', returnedBy: 'ส่งกลับ', submittedBy: 'ส่งคำขอ',
    nextExcess: 'ขั้นต่อไป: ขอปริมาณส่วนเกินผ่านคำขอเกินแผนก่อนซื้อ', nextVariation: 'ขั้นต่อไป: บันทึกงานเปลี่ยนแปลงโครงการในเมนูควบคุมต้นทุน',
  },
  'zh-TW': {
    title: '材料及施工方法變更', waiting: '等待您處理的變更',
    intro: '記錄變更內容、原因、費用及工期影響。在此核准不會更改預算、採購單、用料計畫或專案變更單（VO）。',
    none: '此專案沒有變更申請。', truncated: '顯示最早的 500 筆，處理後會顯示其餘申請。', more: '顯示較早的申請', loadError: '無法載入變更申請。',
    add: '新增變更申請', revise: '修正並重新送審', cancel: '取消', submit: '送出審核',
    kind: '變更類型', MATERIAL: '材料', WORK_METHOD: '施工方法', name: '簡短標題', reason: '原因',
    before: '目前', after: '提議', specification: '規格或施工方法', quantity: '數量', price: '單價（THB）', unit: '單位',
    cost: '費用差額（THB）', costHelp: '節省請輸入負數；沒有差額請輸入 0。', costAuto: '系統依數量及單價計算費用差額。',
    scope: '更改工作範圍', safety: '影響安全',
    safetyBlocked: '影響安全的變更須由合格的安全審查人員及管理層核准。ERP 尚未設定安全審查人員，因此無法在此送出。請先停止並詢問管理層。',
    excess: '超出已核准的用料計畫', variation: '屬於專案變更單（VO）',
    days: '工期影響（天）', schedule: '工期影響說明', documents: '圖面及照片', documentsHelp: '請先在文件功能上傳檔案，再於此選擇 1 至 20 份。',
    status: '狀態', PENDING: '等待', RETURNED: '退回修正', APPROVED: '已核准', WITHDRAWN: '已撤回',
    PROJECT: '另一位專案經理', PURCHASING: '採購', BUDGET: '管理層', FINANCE: '財務', version: '版本',
    approve: '核准', return: '退回', withdraw: '撤回', note: '備註', noteHelp: '退回或撤回時必填。',
    approvedBy: '核准', returnedBy: '退回', submittedBy: '送出',
    nextExcess: '下一步：採購前請透過超量申請提出額外數量。', nextVariation: '下一步：在成本控制中記錄專案變更單。',
  },
};
export const siteChangeText = (locale: Locale): Text => text[locale];

/** "Waiting for ..." with everyone whose approval can be given now, or the final status. */
export const siteChangeStatus = (row: Pick<SiteChange, 'status' | 'waiting'>, locale: Locale): string => {
  const t = text[locale];
  return row.waiting.length
    ? t.PENDING + ' ' + new Intl.ListFormat(locale, { type: 'conjunction' }).format(row.waiting.map((stage) => t[stage])) : t[row.status];
};
