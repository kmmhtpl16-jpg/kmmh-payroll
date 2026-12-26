// src/insurancePayout.js
// 26 ธ.ค. 69 — เบิกประกันงานแบบโอน พร้อมรอบเสาร์/สิ้นเดือน
//   ⚠️ ยอดประกันงานห้ามบวกเข้า to_pay เด็ดขาด: สิ้นเดือน = สุทธิ − Σ to_pay ของเสาร์
//      ถ้าบวก พนักงานจะโดนหักเงินสิ้นเดือนเท่ายอดที่เบิก → เก็บแยก insurance_withdraw / transfer_total
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;

export const ROUND_MONTH_END = "month_end";

// รายการรอโอน → { cycleKey: { items, byEmp:{ empId: {amount, employee} }, total, payDate } }
export function groupPayouts(items) {
  const out = {};
  for (const p of items || []) {
    if (p.status !== "waiting") continue;
    const key = p.cycle_date || ROUND_MONTH_END;
    const g = (out[key] ||= { items: [], byEmp: {}, total: 0, payDate: null });
    g.items.push(p);
    const e = (g.byEmp[p.employee_id] ||= { amount: 0, employee: p.employees || {} });
    e.amount = r2(e.amount + Number(p.amount));
    g.total = r2(g.total + Number(p.amount));
    if (!g.payDate || p.pay_date > g.payDate) g.payDate = p.pay_date;
  }
  return out;
}

// เติมช่องประกันให้แถวของรอบ + เพิ่มคนที่มีแต่ประกัน (เช่น คนรับสิ้นเดือนที่ขอรับวันเสาร์ / คนลาออกแล้ว)
export function withInsurance(rows, group, payrolls) {
  const left = { ...(group?.byEmp || {}) };
  const out = rows.map((row) => {
    const id = row.record.employee_id;
    const ins = left[id]?.amount || 0;
    delete left[id];
    return { ...row, ins, transfer: r2(row.toPay + ins) };
  });
  for (const [id, x] of Object.entries(left)) {
    const record = (payrolls || []).find((p) => p.employee_id === id)
      || { employee_id: id, employees: x.employee, net_pay: 0, total_income: 0, total_deduct: 0 };
    out.push({ record, workDays: 0, wage: 0, extra: 0, advAmt: 0, advItems: [], income_items: [],
      toPay: 0, ins: x.amount, transfer: x.amount, insOnly: true });
  }
  return out.sort((a, b) => String(a.record.employees?.emp_code || "")
    .localeCompare(String(b.record.employees?.emp_code || ""), undefined, { numeric: true }));
}

export const sumBy = (rows, k) => r2(rows.reduce((s, x) => s + Number(x[k] || 0), 0));

// ช่องเพิ่มในใบจ่าย — ใส่เฉพาะคนที่มียอดประกัน (ใบที่ไม่มีเลยหน้าตาเหมือนเดิมทุกอย่าง)
export function insuranceLineFields(row, payDate) {
  if (!(row.ins > 0)) return {};
  return { insurance_withdraw: row.ins, transfer_total: row.transfer, pay_date: payDate || null,
    ...(row.insOnly ? { insurance_only: true } : {}) };
}

// ยอดโอนจริงของบรรทัดในใบ (ใบเก่าไม่มีช่องใหม่ = to_pay)
export const lineInsurance = (l) => Number(l?.insurance_withdraw || 0);
export const lineTransfer = (l) => (l?.transfer_total != null ? Number(l.transfer_total) : Number(l?.to_pay || 0));
