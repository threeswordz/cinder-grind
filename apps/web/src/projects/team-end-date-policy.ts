import type { Locale } from '../role-ui/role-workspace-i18n';
import type { ProjectMember } from '../api/projects';

const en = {
  last: 'Last day of access (optional)',
  help: 'Access to this Project ends automatically after this day (Thailand time).',
  active: 'Active', inactive: 'Inactive',
  until: 'Access until the end of', ended: 'Access ended after',
  change: 'Change last day', save: 'Save', add: 'Add Member', cancel: 'Cancel',
  past: 'This day has already passed. If you continue, this team role stops giving access to this Project straight away.',
  endNow: 'Save and end access now', addEnded: 'Add without access',
};
type Text = Record<keyof typeof en, string>;
const text: Record<Locale, Text> = {
  en,
  th: {
    last: 'วันสุดท้ายที่เข้าถึงได้ (ไม่บังคับ)',
    help: 'สิทธิ์เข้าถึงโครงการนี้จะสิ้นสุดอัตโนมัติหลังวันนี้ (เวลาประเทศไทย)',
    active: 'ใช้งานอยู่', inactive: 'ไม่ใช้งาน',
    until: 'เข้าถึงได้ถึงสิ้นวันที่', ended: 'สิทธิ์สิ้นสุดหลังวันที่',
    change: 'เปลี่ยนวันสุดท้าย', save: 'บันทึก', add: 'เพิ่มสมาชิก', cancel: 'ยกเลิก',
    past: 'วันที่นี้ผ่านไปแล้ว หากดำเนินการต่อ บทบาทนี้จะไม่ให้สิทธิ์เข้าถึงโครงการนี้อีกโดยมีผลทันที',
    endNow: 'บันทึกและยุติสิทธิ์ทันที', addEnded: 'เพิ่มโดยไม่มีสิทธิ์เข้าถึง',
  },
  'zh-TW': {
    last: '存取最後一日（選填）',
    help: '此日結束後，此專案的存取權自動終止（泰國時間）。',
    active: '啟用', inactive: '停用',
    until: '可存取至當日結束：', ended: '存取權已於此日後終止：',
    change: '變更最後一日', save: '儲存', add: '新增成員', cancel: '取消',
    past: '此日期已過。若繼續，此團隊角色將立即不再提供此專案的存取權。',
    endNow: '儲存並立即終止存取', addEnded: '新增但不給予存取權',
  },
};
export const teamEndDateText = (locale: Locale): Text => text[locale];

export const thaiToday = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);

export const memberLastDay = (endDate: string | null): string => endDate?.slice(0, 10) ?? '';

/** Saving this day would leave the person without access straight away. */
export const lastDayHasPassed = (day: string, today: string): boolean => day !== '' && day < today;

/** The change to send, or null when nothing changed or the day is not valid. */
export function lastDayChange(
  member: Pick<ProjectMember, 'startDate' | 'endDate'>, day: string,
): { endDate: string | null } | null {
  if (day === memberLastDay(member.endDate)) return null;
  if (day === '') return { endDate: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  if (member.startDate && day < memberLastDay(member.startDate)) return null;
  return { endDate: day };
}

/** Temporary Store cover has its own section and cannot be changed here. */
export const canChangeLastDay = (
  member: Pick<ProjectMember, 'isActive' | 'projectRole'>, canManage: boolean,
): boolean => canManage && member.isActive &&
  member.projectRole.trim().toLowerCase() !== 'temporary store cover';
