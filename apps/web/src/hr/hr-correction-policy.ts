import type { Locale } from '../role-ui/role-workspace-i18n';

export const subjects = ['ATTENDANCE', 'NAME', 'ADDRESS', 'PHONE', 'EMAIL', 'BANK', 'IDENTITY', 'FAMILY', 'OTHER'] as const;
export type Subject = typeof subjects[number];
export type Correction = { id: string; subject: Subject; workDate: string | null; detail: string; state: 'OPEN' | 'DONE' | 'DECLINED' | 'CANCELLED'; note: string | null; createdAt: string; closedAt: string | null; closedBy: string | null; employeeCode: string; employeeName: string; own: boolean; canCancel: boolean; canAnswer: boolean };
export type TimeRow = { workDate: string; startMinute: number; endMinute: number; workType: string; project: { projectCode: string; projectName: string } | null; submitted: boolean };
export type AskForm = { subject: Subject | ''; workDate: string; detail: string };
export const emptyAsk: AskForm = { subject: '', workDate: '', detail: '' };
/** Minutes after midnight as a clock time. Work past midnight is marked. */
export const clock = (minute: number) => String(Math.floor(minute / 60) % 24).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0') + (minute > 1440 ? ' +1' : '');
export const hours = (minutes: number) => Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0');
export function askBody(form: AskForm, today: string): Record<string, unknown> | null {
  const detail = form.detail.trim();
  if (!form.subject || !detail) return null;
  if (form.subject !== 'ATTENDANCE') return { subject: form.subject, detail };
  return /^\d{4}-\d{2}-\d{2}$/.test(form.workDate) && form.workDate <= today ? { subject: form.subject, workDate: form.workDate, detail } : null;
}
export const closeBody = (state: 'DONE' | 'DECLINED', note: string): Record<string, unknown> | null => { const text = note.trim(); return text ? { state, note: text } : state === 'DONE' ? { state } : null; };

const en = {
  time: 'My attendance', month: 'Month', total: 'Total', days: 'days', office: 'Office', draft: 'Not final yet', none: 'No time is recorded for you in this month.', askTime: 'Ask to correct this day', retry: 'Retry',
  title: 'Corrections', ask: 'Ask HR for a correction', subject: 'What is wrong', date: 'Work date', detail: 'What should it be', numbers: 'Do not write bank or identity numbers here. HR will ask you for the document.', send: 'Send to HR', cancel: 'Close', withdraw: 'Withdraw', mine: 'My requests',
  waiting: 'Waiting for HR', answer: 'Answer to the employee', fixFirst: 'Correct the record in HR first. This only sends the answer.', done: 'Corrected', decline: 'Not corrected', uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.',
  ATTENDANCE: 'Attendance', NAME: 'Name', ADDRESS: 'Address', PHONE: 'Phone', EMAIL: 'Email', BANK: 'Bank account', IDENTITY: 'Identity document', FAMILY: 'Family details', OTHER: 'Something else', OPEN: 'Waiting for HR', DONE: 'Corrected', DECLINED: 'Not corrected', CANCELLED: 'Withdrawn',
};
export type CorrectionWords = typeof en;
export const correctionWords: Record<Locale, CorrectionWords> = { en,
  th: {
    time: 'เวลาทำงานของฉัน', month: 'เดือน', total: 'รวม', days: 'วัน', office: 'สำนักงาน', draft: 'ยังไม่ใช่ข้อมูลสุดท้าย', none: 'ไม่มีเวลาทำงานของคุณในเดือนนี้', askTime: 'ขอแก้ไขวันนี้', retry: 'ลองอีกครั้ง',
    title: 'การขอแก้ไขข้อมูล', ask: 'ขอให้ฝ่ายบุคคลแก้ไขข้อมูล', subject: 'ข้อมูลที่ไม่ถูกต้อง', date: 'วันที่ทำงาน', detail: 'ข้อมูลที่ถูกต้องคือ', numbers: 'อย่าใส่เลขบัญชีหรือเลขบัตรประชาชนที่นี่ ฝ่ายบุคคลจะขอเอกสารจากคุณ', send: 'ส่งให้ฝ่ายบุคคล', cancel: 'ปิด', withdraw: 'ถอนคำขอ', mine: 'คำขอของฉัน',
    waiting: 'รอฝ่ายบุคคล', answer: 'คำตอบถึงพนักงาน', fixFirst: 'แก้ไขข้อมูลในระบบบุคคลก่อน หน้านี้ใช้ส่งคำตอบเท่านั้น', done: 'แก้ไขแล้ว', decline: 'ไม่แก้ไข', uncertain: 'หากไม่แน่ใจว่าส่งสำเร็จหรือไม่ ให้ส่งข้อมูลเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ',
    ATTENDANCE: 'เวลาทำงาน', NAME: 'ชื่อ', ADDRESS: 'ที่อยู่', PHONE: 'โทรศัพท์', EMAIL: 'อีเมล', BANK: 'บัญชีธนาคาร', IDENTITY: 'เอกสารประจำตัว', FAMILY: 'ข้อมูลครอบครัว', OTHER: 'เรื่องอื่น', OPEN: 'รอฝ่ายบุคคล', DONE: 'แก้ไขแล้ว', DECLINED: 'ไม่แก้ไข', CANCELLED: 'ถอนแล้ว',
  },
  'zh-TW': {
    time: '我的出勤', month: '月份', total: '合計', days: '天', office: '辦公室', draft: '尚未確定', none: '本月沒有您的工時紀錄。', askTime: '申請更正這一天', retry: '重試',
    title: '資料更正', ask: '請人事更正資料', subject: '哪項資料有誤', date: '工作日期', detail: '正確內容', numbers: '請勿在此填寫銀行帳號或身分證號，人事會向您索取文件。', send: '送交人事', cancel: '關閉', withdraw: '撤回', mine: '我的申請',
    waiting: '等待人事處理', answer: '回覆員工', fixFirst: '請先在人事紀錄中更正，此處只傳送回覆。', done: '已更正', decline: '不更正', uncertain: '若不確定結果，請再次送出相同內容，系統不會重複記錄。',
    ATTENDANCE: '出勤', NAME: '姓名', ADDRESS: '地址', PHONE: '電話', EMAIL: '電子郵件', BANK: '銀行帳戶', IDENTITY: '身分文件', FAMILY: '家庭資料', OTHER: '其他', OPEN: '等待人事處理', DONE: '已更正', DECLINED: '不更正', CANCELLED: '已撤回',
  } };
