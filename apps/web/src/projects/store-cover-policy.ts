import type { Locale } from '../role-ui/role-workspace-i18n';

export type StoreCoverReason =
  | 'NOT_STOREKEEPER' | 'HAS_WIDER_AUTHORITY' | 'ALREADY_ON_PROJECT' | 'NO_HOME_SITE';
type Person = { id: string; employeeCode: string; employeeName: string };
export type StoreCoverCandidate = Person & { reason: StoreCoverReason | null };
export type StoreCoverAction = 'ASSIGN' | 'END' | 'EXPIRE' | 'REVOKE';
export type StoreCoverView = {
  projectId: string;
  today: string;
  canManage: boolean;
  active: { id: string; assignmentId: string | null; employee: Person; startDate: string | null; endDate: string | null }[];
  history: {
    id: string; action: StoreCoverAction; occurredAt: string; employee: Person;
    endDate: string | null; note: string | null; actorName: string | null;
  }[];
};

const en = {
  title: 'Temporary Store cover',
  intro: 'Give a Storekeeper from another site access to this Project only. They keep their own Store duties here and gain no approval authority.',
  none: 'No one is covering this Store.',
  until: 'Until the end of', open: 'Until the Project Manager ends it', since: 'Since',
  person: 'Storekeeper', last: 'Last day of cover (optional)', note: 'Note (optional)',
  lastHelp: 'Access ends automatically after this day (Thailand time), or earlier if this person\'s roles change.',
  assign: 'Start cover today', end: 'End cover now', confirm: 'Confirm: end access now', keep: 'Keep cover',
  history: 'Cover history', noCandidates: 'No Storekeeper is available from another site.',
  loadError: 'Store cover could not be loaded.',
  ASSIGN: 'Started', END: 'Ended', EXPIRE: 'Ended automatically after the last day',
  REVOKE: 'Ended automatically because this person\'s roles changed',
  NOT_STOREKEEPER: 'not a Storekeeper', HAS_WIDER_AUTHORITY: 'has access beyond Store duties',
  ALREADY_ON_PROJECT: 'already on this Project', NO_HOME_SITE: 'has no other site',
};
type Text = Record<keyof typeof en, string>;
const text: Record<Locale, Text> = {
  en,
  th: {
    title: 'ผู้ปฏิบัติงานสโตร์แทนชั่วคราว',
    intro: 'ให้เจ้าหน้าที่สโตร์จากไซต์อื่นเข้าถึงเฉพาะโครงการนี้ โดยทำหน้าที่สโตร์ตามเดิมและไม่ได้รับสิทธิ์อนุมัติเพิ่ม',
    none: 'ยังไม่มีผู้ปฏิบัติงานแทนในสโตร์นี้',
    until: 'ถึงสิ้นวันที่', open: 'จนกว่าผู้จัดการโครงการจะสิ้นสุดการปฏิบัติงานแทน', since: 'ตั้งแต่',
    person: 'เจ้าหน้าที่สโตร์', last: 'วันสุดท้ายที่ปฏิบัติงานแทน (ไม่บังคับ)', note: 'หมายเหตุ (ไม่บังคับ)',
    lastHelp: 'สิทธิ์จะสิ้นสุดอัตโนมัติหลังวันนี้ (เวลาประเทศไทย) หรือเร็วกว่านั้นหากบทบาทของผู้ปฏิบัติงานเปลี่ยนแปลง',
    assign: 'เริ่มปฏิบัติงานแทนวันนี้', end: 'สิ้นสุดการปฏิบัติงานแทน', confirm: 'ยืนยัน: ยุติสิทธิ์ทันที', keep: 'ปฏิบัติงานแทนต่อ',
    history: 'ประวัติการปฏิบัติงานแทน', noCandidates: 'ไม่มีเจ้าหน้าที่สโตร์จากไซต์อื่นที่พร้อมปฏิบัติงานแทน',
    loadError: 'โหลดข้อมูลการปฏิบัติงานแทนไม่สำเร็จ',
    ASSIGN: 'เริ่ม', END: 'สิ้นสุด', EXPIRE: 'สิ้นสุดอัตโนมัติหลังวันสุดท้าย',
    REVOKE: 'สิ้นสุดอัตโนมัติเนื่องจากบทบาทของผู้ปฏิบัติงานเปลี่ยนแปลง',
    NOT_STOREKEEPER: 'ไม่ใช่เจ้าหน้าที่สโตร์', HAS_WIDER_AUTHORITY: 'มีสิทธิ์เกินหน้าที่สโตร์',
    ALREADY_ON_PROJECT: 'อยู่ในโครงการนี้แล้ว', NO_HOME_SITE: 'ไม่มีไซต์ประจำอื่น',
  },
  'zh-TW': {
    title: '倉庫臨時代理',
    intro: '讓其他工地的倉管人員僅存取此專案。代理期間維持原有倉管職務，不會取得核准權限。',
    none: '目前無人代理此倉庫。',
    until: '至當日結束：', open: '直到專案經理結束代理', since: '開始日期',
    person: '倉管人員', last: '代理最後一日（選填）', note: '備註（選填）',
    lastHelp: '此日結束後存取權自動終止（泰國時間）；若人員角色變更則提前終止。',
    assign: '今天開始代理', end: '立即結束代理', confirm: '確認：立即終止存取', keep: '繼續代理',
    history: '代理紀錄', noCandidates: '其他工地沒有可代理的倉管人員。',
    loadError: '無法載入倉庫代理資料。',
    ASSIGN: '開始', END: '結束', EXPIRE: '最後一日後自動結束',
    REVOKE: '因人員角色變更而自動結束',
    NOT_STOREKEEPER: '非倉管人員', HAS_WIDER_AUTHORITY: '具有倉管職責以外的權限',
    ALREADY_ON_PROJECT: '已在此專案', NO_HOME_SITE: '沒有其他所屬工地',
  },
};
export const storeCoverText = (locale: Locale): Text => text[locale];

/** The request to send, or null while the form cannot be submitted. */
export function storeCoverRequest(
  view: StoreCoverView | undefined,
  candidates: readonly StoreCoverCandidate[],
  form: { employeeId: string; endDate: string; note: string },
): { employeeId: string; endDate: string | null; note: string | null } | null {
  if (!view?.canManage) return null;
  if (!candidates.some((row) => row.id === form.employeeId && row.reason === null)) return null;
  if (form.endDate && (!/^\d{4}-\d{2}-\d{2}$/.test(form.endDate) || form.endDate < view.today)) return null;
  const note = form.note.trim();
  if (note.length > 500) return null;
  return { employeeId: form.employeeId, endDate: form.endDate || null, note: note || null };
}
