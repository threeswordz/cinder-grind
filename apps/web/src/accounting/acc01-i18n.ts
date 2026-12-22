export type Acc01Locale='en'|'th'|'zh-TW';
const labels={
 "Period profit and loss movements — THB":{"th":"ความเคลื่อนไหวกำไรขาดทุนในงวด — THB","zh-TW":"期間損益異動 — THB"},
 "Sealed synthetic movements only; not a statutory profit and loss statement.":{"th":"เฉพาะความเคลื่อนไหวทดสอบที่ปิดผนึกแล้ว ไม่ใช่งบกำไรขาดทุนตามกฎหมาย","zh-TW":"僅限已封存的測試異動，非法定損益表。"},
 "Load reconciled profit and loss":{"th":"เรียกดูการกระทบยอดกำไรขาดทุน","zh-TW":"載入已調節的損益"},
 "Profit and loss reconciliation unavailable.":{"th":"ไม่สามารถกระทบยอดกำไรขาดทุนได้","zh-TW":"無法取得損益調節結果。"},
 "Signed movement":{"th":"ความเคลื่อนไหวสุทธิ","zh-TW":"帶正負號的異動"},
 "No revenue or expense movement in this scope and period.":{"th":"ไม่มีความเคลื่อนไหวรายได้หรือค่าใช้จ่ายในขอบเขตและงวดนี้","zh-TW":"此範圍及期間無收入或費用異動。"},
 "Revenue movement":{"th":"ความเคลื่อนไหวรายได้","zh-TW":"收入異動"},
 "Expense movement":{"th":"ความเคลื่อนไหวค่าใช้จ่าย","zh-TW":"費用異動"},
 "Net income movement":{"th":"ความเคลื่อนไหวกำไรสุทธิ","zh-TW":"淨利異動"},
 "Same-snapshot source reconciliation":{"th":"กระทบยอดข้อมูลต้นทางจากภาพข้อมูลเดียวกัน","zh-TW":"同一快照來源調節"},
 "Profit and loss accounts":{"th":"บัญชีกำไรขาดทุน","zh-TW":"損益科目"},
 "Other accounts":{"th":"บัญชีอื่น","zh-TW":"其他科目"},
 "Export reconciled profit and loss CSV":{"th":"ส่งออก CSV กำไรขาดทุนที่กระทบยอดแล้ว","zh-TW":"匯出已調節損益 CSV"},
 "Synthetic close observations":{"th":"ข้อมูลตรวจสอบการปิดรอบบัญชีทดสอบ","zh-TW":"測試結帳檢查資訊"},
 "Technical observations only. No accountant acceptance or authorization to close.":{"th":"ข้อมูลตรวจสอบทางเทคนิคเท่านั้น ไม่ใช่การรับรองจากนักบัญชีหรืออนุมัติให้ปิดรอบบัญชี","zh-TW":"僅供技術檢查，不代表會計人員驗收或結帳授權。"},
 "Check close observations":{"th":"ตรวจสอบข้อมูลการปิดรอบบัญชี","zh-TW":"檢查結帳資訊"},
 "Close observations unavailable.":{"th":"ไม่สามารถเรียกข้อมูลตรวจสอบการปิดรอบบัญชี","zh-TW":"無法取得結帳檢查資訊。"},
 "Latest drafts":{"th":"ร่างฉบับล่าสุด","zh-TW":"最新草稿"},
 "Latest unposted drafts":{"th":"ร่างฉบับล่าสุดที่ยังไม่ลงบัญชี","zh-TW":"尚未過帳的最新草稿"},
 "Sealed journals":{"th":"รายการบัญชีที่ปิดผนึกแล้ว","zh-TW":"已封存分錄"},
 "Unsealed journals":{"th":"รายการบัญชีที่ยังไม่ปิดผนึก","zh-TW":"未封存分錄"},
 "Synthetic accounting (THB)": {
  "th": "บัญชีทดสอบ (THB)",
  "zh-TW": "合成測試會計（THB）"
 },
 "Accounting scope unavailable.": {
  "th": "ไม่สามารถเข้าถึงขอบเขตบัญชี",
  "zh-TW": "無法存取會計範圍。"
 },
 "Loading synthetic accounting scope…": {
  "th": "กำลังโหลดขอบเขตบัญชีทดสอบ…",
  "zh-TW": "正在載入合成測試會計範圍…"
 },
 "Refresh": {
  "th": "รีเฟรช",
  "zh-TW": "重新整理"
 },
 "Recorded in synthetic scope.": {
  "th": "บันทึกในขอบเขตทดสอบแล้ว",
  "zh-TW": "已記錄於合成測試範圍。"
 },
 "Disposable test scope only. No operational posting, real accounts, grants, tax or opening balances.": {
  "th": "สำหรับการทดสอบเท่านั้น ไม่ลงบัญชีจริง ไม่ใช้บัญชีจริง ไม่ให้สิทธิ์จริง ไม่คำนวณภาษีหรือยอดยกมา",
  "zh-TW": "僅供可丟棄的合成測試；不進行實際過帳、不使用真實帳戶、不授予權限、不處理稅務或期初餘額。"
 },
 "Command or refresh failed. Retry the identical command or dismiss and inspect the records before starting another.": {
  "th": "ดำเนินการหรือรีเฟรชไม่สำเร็จ ลองคำสั่งเดิมอีกครั้ง หรือปิดข้อความแล้วตรวจสอบรายการก่อนเริ่มใหม่",
  "zh-TW": "指令或重新整理失敗。請重試相同指令，或關閉訊息並檢查記錄後再開始。"
 },
 "Retry same command": {
  "th": "ลองคำสั่งเดิมอีกครั้ง",
  "zh-TW": "重試相同指令"
 },
 "Dismiss": {
  "th": "ปิดข้อความ",
  "zh-TW": "關閉訊息"
 },
 "Inspect the refreshed records before a new command.": {
  "th": "ตรวจสอบรายการที่รีเฟรชก่อนเริ่มคำสั่งใหม่",
  "zh-TW": "執行新指令前請檢查重新整理的記錄。"
 },
 "Chart of accounts": {
  "th": "ผังบัญชี",
  "zh-TW": "會計科目表"
 },
 " (inactive)": {
  "th": " (ไม่ใช้งาน)",
  "zh-TW": "（停用）"
 },
 "Synthetic account code": {
  "th": "รหัสบัญชีทดสอบ",
  "zh-TW": "測試科目代碼"
 },
 "Account name": {
  "th": "ชื่อบัญชี",
  "zh-TW": "科目名稱"
 },
 "Account type": {
  "th": "ประเภทบัญชี",
  "zh-TW": "科目類型"
 },
 "Create synthetic account": {
  "th": "สร้างบัญชีทดสอบ",
  "zh-TW": "建立測試科目"
 },
 "Fiscal periods": {
  "th": "รอบบัญชี",
  "zh-TW": "會計期間"
 },
 "Fiscal period": {
  "th": "รอบบัญชี",
  "zh-TW": "會計期間"
 },
 "Select period": {
  "th": "เลือกรอบบัญชี",
  "zh-TW": "選擇期間"
 },
 "Locked": {
  "th": "ล็อกแล้ว",
  "zh-TW": "已鎖定"
 },
 "Open": {
  "th": "เปิด",
  "zh-TW": "開放"
 },
 "Start date": {
  "th": "วันที่เริ่มต้น",
  "zh-TW": "開始日期"
 },
 "End date": {
  "th": "วันที่สิ้นสุด",
  "zh-TW": "結束日期"
 },
 "Create period": {
  "th": "สร้างรอบบัญชี",
  "zh-TW": "建立期間"
 },
 "Permanently lock this synthetic period?": {
  "th": "ล็อกรอบบัญชีทดสอบนี้ถาวรหรือไม่",
  "zh-TW": "永久鎖定此測試期間？"
 },
 "Lock period": {
  "th": "ล็อกรอบบัญชี",
  "zh-TW": "鎖定期間"
 },
 "Pinned mapping registry": {
  "th": "ทะเบียนการจับคู่บัญชีที่กำหนดไว้",
  "zh-TW": "固定版本科目對應登錄"
 },
 "Debit": {
  "th": "เดบิต",
  "zh-TW": "借方"
 },
 "Credit": {
  "th": "เครดิต",
  "zh-TW": "貸方"
 },
 "No readable pinned mapping.": {
  "th": "ไม่มีข้อมูลการจับคู่บัญชีที่เข้าถึงได้",
  "zh-TW": "沒有可讀取的固定版本對應。"
 },
 "Select allowed accounts for each journal side. Registration is immutable.": {
  "th": "เลือกบัญชีที่อนุญาตสำหรับแต่ละฝั่งของรายการ การลงทะเบียนแก้ไขไม่ได้",
  "zh-TW": "選擇分錄各方允許的科目。登錄後不可修改。"
 },
 "Register the immutable synthetic mapping?": {
  "th": "ลงทะเบียนการจับคู่บัญชีทดสอบที่แก้ไขไม่ได้หรือไม่",
  "zh-TW": "登錄不可變更的測試科目對應？"
 },
 "Register mapping": {
  "th": "ลงทะเบียนการจับคู่บัญชี",
  "zh-TW": "登錄科目對應"
 },
 "Journal drafts and posted journals": {
  "th": "ร่างรายการบัญชีและรายการที่ลงบัญชีแล้ว",
  "zh-TW": "分錄草稿及已過帳分錄"
 },
 "Period records unavailable.": {
  "th": "ไม่สามารถเข้าถึงรายการในรอบบัญชี",
  "zh-TW": "無法存取期間記錄。"
 },
 "Loading period records…": {
  "th": "กำลังโหลดรายการในรอบบัญชี…",
  "zh-TW": "正在載入期間記錄…"
 },
 "New synthetic draft": {
  "th": "สร้างร่างรายการทดสอบ",
  "zh-TW": "新增測試分錄草稿"
 },
 "next version": {
  "th": "รุ่นถัดไป",
  "zh-TW": "下一版本"
 },
 "Posting date": {
  "th": "วันที่ลงบัญชี",
  "zh-TW": "過帳日期"
 },
 "Side": {
  "th": "ฝั่งบัญชี",
  "zh-TW": "借貸方"
 },
 "Account": {
  "th": "บัญชี",
  "zh-TW": "科目"
 },
 "Select account": {
  "th": "เลือกบัญชี",
  "zh-TW": "選擇科目"
 },
 "Project": {
  "th": "โครงการ",
  "zh-TW": "專案"
 },
 "No Project": {
  "th": "ไม่ระบุโครงการ",
  "zh-TW": "不指定專案"
 },
 "Unavailable Project": {
  "th": "โครงการที่ไม่สามารถเลือกได้",
  "zh-TW": "不可選用的專案"
 },
 "THB amount": {
  "th": "จำนวนเงิน THB",
  "zh-TW": "THB 金額"
 },
 "Remove": {
  "th": "ลบ",
  "zh-TW": "移除"
 },
 "Add line": {
  "th": "เพิ่มบรรทัด",
  "zh-TW": "新增明細"
 },
 "Preview balance": {
  "th": "ดูยอดก่อนบันทึก",
  "zh-TW": "預覽借貸平衡"
 },
 "Save immutable draft version": {
  "th": "บันทึกร่างรุ่นที่แก้ไขไม่ได้",
  "zh-TW": "儲存不可變更的草稿版本"
 },
 "Close draft": {
  "th": "ปิดร่าง",
  "zh-TW": "關閉草稿"
 },
 "Posted": {
  "th": "ลงบัญชีแล้ว",
  "zh-TW": "已過帳"
 },
 "Draft": {
  "th": "ร่าง",
  "zh-TW": "草稿"
 },
 "Draft unavailable.": {
  "th": "ไม่สามารถเข้าถึงร่าง",
  "zh-TW": "無法存取草稿。"
 },
 "Create revised draft": {
  "th": "สร้างร่างฉบับแก้ไข",
  "zh-TW": "建立修訂草稿"
 },
 "Post this exact synthetic draft version?": {
  "th": "ลงบัญชีร่างทดสอบรุ่นนี้โดยเฉพาะหรือไม่",
  "zh-TW": "確定過帳此精確測試草稿版本？"
 },
 "Post synthetic draft": {
  "th": "ลงบัญชีร่างทดสอบ",
  "zh-TW": "過帳測試草稿"
 },
 "Reversal": {
  "th": "รายการกลับบัญชี",
  "zh-TW": "沖銷分錄"
 },
 "Journal unavailable.": {
  "th": "ไม่สามารถเข้าถึงรายการบัญชี",
  "zh-TW": "無法存取分錄。"
 },
 "Posted journal": {
  "th": "รายการที่ลงบัญชีแล้ว",
  "zh-TW": "已過帳分錄"
 },
 "Reverses": {
  "th": "กลับรายการ",
  "zh-TW": "沖銷原分錄"
 },
 "Open reversal": {
  "th": "เปิดรายการกลับบัญชี",
  "zh-TW": "開啟沖銷分錄"
 },
 "Reversal period": {
  "th": "รอบบัญชีสำหรับกลับรายการ",
  "zh-TW": "沖銷期間"
 },
 "Select open period": {
  "th": "เลือกรอบบัญชีที่เปิดอยู่",
  "zh-TW": "選擇開放期間"
 },
 "Reversal date": {
  "th": "วันที่กลับรายการ",
  "zh-TW": "沖銷日期"
 },
 "Create a linked synthetic reversal?": {
  "th": "สร้างรายการกลับบัญชีทดสอบที่เชื่อมโยงหรือไม่",
  "zh-TW": "建立連結的測試沖銷分錄？"
 },
 "Reverse synthetic journal": {
  "th": "กลับรายการบัญชีทดสอบ",
  "zh-TW": "沖銷測試分錄"
 },
 "Period trial balance (posted journals only) — THB": {
  "th": "งบทดลองของรอบบัญชี (เฉพาะรายการที่ลงบัญชีแล้ว) — THB",
  "zh-TW": "期間試算表（僅已過帳分錄）— THB"
 },
 "Net debit − credit": {
  "th": "เดบิตสุทธิ − เครดิต",
  "zh-TW": "借方淨額 − 貸方"
 },
 "No posted journal activity in this scope and period.": {
  "th": "ไม่มีรายการที่ลงบัญชีในขอบเขตและรอบบัญชีนี้",
  "zh-TW": "此範圍及期間沒有已過帳分錄。"
 },
 "Period movements only; not an opening or closing balance.": {"th":"เฉพาะความเคลื่อนไหวในงวด ไม่ใช่ยอดยกมาหรือยอดปิด","zh-TW":"僅列期間異動，非期初或期末餘額。"},
 "Export synthetic movement CSV": {"th":"ส่งออก CSV ความเคลื่อนไหวทดสอบ","zh-TW":"匯出合成測試異動 CSV"},
 "Movement export unavailable.": {"th":"ไม่สามารถส่งออกความเคลื่อนไหว","zh-TW":"無法匯出期間異動。"},
 "Total": {"th":"รวม","zh-TW":"合計"},
 "ASSET": {
  "th": "สินทรัพย์",
  "zh-TW": "資產"
 },
 "LIABILITY": {
  "th": "หนี้สิน",
  "zh-TW": "負債"
 },
 "EQUITY": {
  "th": "ส่วนของเจ้าของ",
  "zh-TW": "權益"
 },
 "REVENUE": {
  "th": "รายได้",
  "zh-TW": "收入"
 },
 "EXPENSE": {
  "th": "ค่าใช้จ่าย",
  "zh-TW": "費用"
 },
 "DEBIT": {
  "th": "เดบิต",
  "zh-TW": "借方"
 },
 "CREDIT": {
  "th": "เครดิต",
  "zh-TW": "貸方"
 }
} as const;
export type Acc01Label=keyof typeof labels;
export function acc01Text(locale:Acc01Locale,label:Acc01Label):string{return locale==='en'?label:labels[label][locale];}
