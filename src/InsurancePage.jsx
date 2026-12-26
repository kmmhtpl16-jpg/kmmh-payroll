import { useState, useEffect, useRef } from "react";
import { supabase } from "./supabaseClient";

// ── helpers ────────────────────────────────────────────────────
function fmtMoney(n) {
  return Number(n || 0).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtDate(d) {
  if (!d) return "—";
  const dt = new Date(d);
  return dt.toLocaleDateString("th-TH", { day: "2-digit", month: "short", year: "2-digit" });
}
function monthLabel(y, m) {
  const names = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
  return `${names[m - 1]} ${y + 543}`;
}

const PENDING_KEY = "kmmh-payroll-ins-pending:";   // ต่อท้ายด้วยเลขตะกร้า — เปิดหลายแท็บก็ไม่ทับกัน
const readPending = () => {
  try {
    const k = Object.keys(localStorage).find(x => x.startsWith(PENDING_KEY));
    return k ? JSON.parse(localStorage.getItem(k)) : null;
  } catch { return null; }
};
const beDate = (iso) => { if (!iso) return "—"; const [y, m, d] = iso.split("-"); return `${d}/${m}/${Number(y) + 543}`; };
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
// รอบจ่าย: เสาร์ dd/mm/yyyy หรือ เงินเดือน (สิ้นเดือน) ธ.ค. 2569
const roundLabel = (r) => r.cycle_date ? `รอบเสาร์ ${beDate(r.cycle_date)}` : `เงินเดือน ${monthLabel(r.year ?? r.pay_year, r.month ?? r.pay_month)}`;

// สร้าง list เดือน ตั้งแต่ fromDate ถึงปัจจุบัน
function monthsBetween(fromDateStr) {
  if (!fromDateStr) return [];
  const start = new Date(fromDateStr);
  start.setDate(1);
  const now = new Date();
  const end = new Date(now.getFullYear(), now.getMonth(), 1);
  const months = [];
  let cur = new Date(start);
  while (cur <= end) {
    months.push({ year: cur.getFullYear(), month: cur.getMonth() + 1 });
    cur.setMonth(cur.getMonth() + 1);
  }
  return months;
}

// ── InsurancePage ──────────────────────────────────────────────
export default function InsurancePage({ role }) {
  const [employees, setEmployees] = useState([]);   // permanent ทุกคน
  const [balances, setBalances]   = useState({});   // { empId: number }
  const [history, setHistory]     = useState([]);   // ledger ทั้งหมด
  const [periods, setPeriods]     = useState([]);   // pay_periods

  const [loading, setLoading]     = useState(true);
  const [saving, setSaving]       = useState(false);
  const [msg, setMsg]             = useState(null); // {type:'ok'|'err', text}

  // modal state
  const [modal, setModal]         = useState(null);
  // modal types: 'backfill' | 'refund' | 'history'

  // selected employee for modal
  const [selEmp, setSelEmp]       = useState(null);

  // backfill form
  const [backfillFrom, setBackfillFrom] = useState(""); // YYYY-MM (permanent_start_date)
  const [backfillPreview, setBackfillPreview] = useState([]); // months to insert
  const [existingMonths, setExistingMonths]   = useState(new Set()); // "YYYY-M" ที่มีแล้ว

  // 🆕 26 ธ.ค. 69 ตะกร้าเบิกหลายคน + เลือกเงินสด/โอน
  const sendingRef = useRef(false);                    // กันกดส่งรัว (state ยังไม่ทันเปลี่ยน)
  const [cart, setCart]           = useState([]);      // [{ id, amount, note }]
  const [cartId, setCartId]       = useState(() => crypto.randomUUID());   // เลขตะกร้า กันกดซ้ำ
  const [method, setMethod]       = useState("");      // "" | cash | transfer
  // ส่งไปแล้วเน็ตหลุด ไม่รู้ผล → เก็บคำขอเดิมไว้ (รอดแม้โหลดหน้าใหม่) ต้องส่งซ้ำด้วยเลขเดิมให้รู้ผลก่อน จึงเบิกใหม่ได้
  const [pending, setPending]     = useState(readPending);
  const [rounds, setRounds]       = useState([]);      // รอบจ่ายที่เลือกได้
  const [roundKey, setRoundKey]   = useState("");
  const [payDate, setPayDate]     = useState("");      // HR กำหนดเอง เช่น ร้านหยุดสิ้นเดือน → 29/12
  const [payouts, setPayouts]     = useState([]);      // รายการเบิกแบบโอน

  // refund: ใช้ยอดทั้งหมด อัตโนมัติ

  // ── load ──────────────────────────────────────────────────────
  useEffect(() => { loadAll(); }, []);
  useEffect(() => {
    const onStorage = () => { if (!sendingRef.current) setPending(readPending()); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  async function loadAll() {
    setLoading(true);
    try {
      // permanent employees (รวมที่ลาออกแล้ว เพื่อดูประวัติได้)
      const { data: emps, error: e1 } = await supabase
        .from("employees")
        .select("id, emp_code, nickname, full_name, emp_type, insurance_level, permanent_start_date, resigned_date")
        .order("emp_code");
      if (e1) throw e1;

      // ledger ทั้งหมด
      const { data: ledger, error: e2 } = await supabase
        .from("insurance_ledger")
        .select("id, employee_id, entry_date, entry_type, amount, note, period_id")
        .order("entry_date", { ascending: false });
      if (e2) throw e2;

      // pay_periods
      const { data: pp, error: e3 } = await supabase
        .from("pay_periods")
        .select("id, year, month")
        .order("year").order("month");
      if (e3) throw e3;

      const [rd, po] = await Promise.all([
        supabase.rpc("ins_payout_rounds"),
        supabase.from("insurance_payouts")
          .select("id, employee_id, amount, cycle_date, pay_year, pay_month, pay_date, status, created_at, employees(nickname, emp_code, resigned_date), payout_vouchers(voucher_no, status)")
          .eq("status", "waiting").order("pay_date").order("created_at"),
      ]);
      if (rd.error) throw rd.error;
      if (po.error) throw po.error;
      setRounds(rd.data || []);
      setPayouts(po.data || []);

      // คำนวณ balance รายคน
      const bal = {};
      (ledger || []).forEach(r => {
        bal[r.employee_id] = (bal[r.employee_id] || 0) + Number(r.amount);
      });

      // 2 ต.ค. 69: โชว์คนประจำที่มีระดับประกัน + ทุกคนที่เคยมีรายการในกระปุก (ดูประวัติ/คืนยอดค้างได้)
      //   (เคสต้อม: เปลี่ยนเป็นทดลองงานรอบใหม่ ระดับประกัน none แต่มีประวัติรอบเดิม และเคยค้างคืน 1,200)
      const hasLedger = new Set((ledger || []).map(r => r.employee_id));
      const shown = (emps || []).filter(e =>
        (e.emp_type === "permanent" && e.insurance_level !== "none") || hasLedger.has(e.id));
      setEmployees(shown);
      setBalances(bal);
      setHistory(ledger || []);
      setPeriods(pp || []);
    } catch (err) {
      showMsg("err", "โหลดข้อมูลไม่ได้: " + err.message);
    } finally {
      setLoading(false);
    }
  }

  function showMsg(type, text) {
    setMsg({ type, text });
    setTimeout(() => setMsg(null), 4000);
  }

  // ── open modals ───────────────────────────────────────────────
  function openBackfill(emp) {
    setSelEmp(emp);
    // default from = permanent_start_date ของพนักงาน (format YYYY-MM)
    const fromStr = emp.permanent_start_date
      ? emp.permanent_start_date.slice(0, 7)
      : "";
    setBackfillFrom(fromStr);

    // หา existing deposits ของคนนี้
    const existing = new Set(
      history
        .filter(r => r.employee_id === emp.id && r.entry_type === "deposit")
        .map(r => {
          const d = new Date(r.entry_date);
          return `${d.getFullYear()}-${d.getMonth() + 1}`;
        })
    );
    setExistingMonths(existing);
    buildPreview(fromStr, existing, emp);
    setModal("backfill");
  }

  function buildPreview(fromStr, existing, emp) {
    if (!fromStr) { setBackfillPreview([]); return; }
    const months = monthsBetween(fromStr + "-01");
    const level = Number((emp || selEmp)?.insurance_level || 0);
    const preview = months.map(({ year, month }) => ({
      year, month,
      amount: level,
      alreadyExists: existing.has(`${year}-${month}`),
    }));
    setBackfillPreview(preview);
  }

  function toggleCart(emp) {
    setCart(c => c.some(x => x.id === emp.id) ? c.filter(x => x.id !== emp.id) : [...c, { id: emp.id, amount: "", note: "" }]);
  }
  const editCart = (id, patch) => setCart(c => c.map(x => x.id === id ? { ...x, ...patch } : x));
  function pickRound(r) {
    setRoundKey(r.key);
    const today = todayStr();
    const d = r.pay_date || r.nominal;      // ตั้งต้นตามรอบ (หรือวันที่ตั้งไว้แล้วของรอบนั้น) แล้ว HR แก้เองได้
    setPayDate(d < today ? today : d);
  }

  function openRefund(emp) {
    setSelEmp(emp);
    setModal("refund");
  }

  function openHistory(emp) {
    setSelEmp(emp);
    setModal("history");
  }

  function closeModal() {
    setModal(null);
    setSelEmp(null);
    setBackfillPreview([]);
  }

  // ── save backfill ─────────────────────────────────────────────
  async function saveBackfill() {
    const toInsert = backfillPreview.filter(m => !m.alreadyExists);
    if (toInsert.length === 0) {
      showMsg("err", "ไม่มีเดือนใหม่ที่ต้องเพิ่ม");
      return;
    }

    // หา period_id จาก pay_periods (ถ้ามี)
    const periodMap = {};
    periods.forEach(p => { periodMap[`${p.year}-${p.month}`] = p.id; });

    const rows = toInsert.map(({ year, month, amount }) => ({
      employee_id: selEmp.id,
      entry_date: `${year}-${String(month).padStart(2, "0")}-01`,
      entry_type: "deposit",
      amount: amount,
      period_id: periodMap[`${year}-${month}`] || null,
      note: `เพิ่มย้อนหลัง ${monthLabel(year, month)}`,
    }));

    setSaving(true);
    try {
      const { error } = await supabase.from("insurance_ledger").insert(rows);
      if (error) throw error;
      showMsg("ok", `เพิ่ม ${toInsert.length} เดือนสำเร็จ`);
      closeModal();
      loadAll();
    } catch (err) {
      showMsg("err", "บันทึกไม่ได้: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  // ── ส่งตะกร้าเบิก (สำเร็จทั้งชุดหรือไม่ลงเลย — ฐานข้อมูลตรวจซ้ำทุกข้อ) ──
  const cartRows = cart.map(x => {
    const emp = employees.find(e => e.id === x.id) || {};
    const bal = balances[x.id] || 0, amt = Number(x.amount);
    const err = !(amt > 0) ? "ใส่ยอด" : amt > bal + 0.001 ? "เกินยอดคงเหลือ"
      : Math.abs(amt * 100 - Math.round(amt * 100)) > 1e-6 ? "ทศนิยมไม่เกิน 2 ตำแหน่ง" : "";
    return { ...x, emp, bal, amt: amt > 0 ? amt : 0, err };
  });
  const cartTotal = cartRows.reduce((s, x) => s + x.amt, 0);
  const selRound  = rounds.find(r => r.key === roundKey && !r.blocked);
  const cartReady = !pending && cartRows.length > 0 && cartRows.every(x => !x.err)
    && (method === "cash" || (method === "transfer" && !!selRound && !!payDate));

  function clearCart() {
    setCart([]); setMethod(""); setRoundKey(""); setPayDate(""); setCartId(crypto.randomUUID());
  }

  async function submitCart() {
    if (!cartReady || saving || sendingRef.current) return;
    const how = method === "cash" ? "จ่ายเงินสด (คิวเงินสดย่อย)" : `โอนวันที่ ${beDate(payDate)} พร้อม${roundLabel(selRound)}`;
    if (!window.confirm(`เบิกเงินประกันงาน ${cartRows.length} คน รวม ${fmtMoney(cartTotal)} บาท\n`
      + cartRows.map(x => `• ${x.emp.nickname} ${fmtMoney(x.amt)}`).join("\n") + `\n\n${how}\n\nยืนยันส่ง?`)) return;
    // แท็บอื่นอาจมีตะกร้าที่เน็ตหลุดค้างอยู่ — ต้องรู้ผลใบนั้นก่อน
    const stuck = readPending();
    if (stuck) { setPending(stuck); showMsg("err", "มีตะกร้าก่อนหน้าที่ยังไม่รู้ผล — กด \"ส่งซ้ำ\" ในแถบสีเหลืองก่อน"); return; }
    await sendBatch({
      p_batch: cartId,
      p_items: cartRows.map(x => ({ employee_id: x.id, amount: x.amt, note: x.note.trim() || null })),
      p_method: method,
      p_round: method === "transfer" ? selRound.key : null,
      p_pay_date: method === "transfer" ? payDate : null,
    });
  }

  async function sendBatch(req) {
    if (sendingRef.current) return;
    // เก็บคำขอไว้ก่อนส่ง — เก็บไม่ได้ห้ามส่ง (เน็ตหลุดแล้วจะไม่รู้ว่าส่งอะไรไป เสี่ยงเบิกซ้ำ)
    try { localStorage.setItem(PENDING_KEY + req.p_batch, JSON.stringify(req)); }
    catch { showMsg("err", "เบราว์เซอร์นี้เก็บข้อมูลไม่ได้ (อาจเปิดโหมดส่วนตัวหรือพื้นที่เต็ม) — ยังไม่ได้ส่ง ให้เปิดด้วยหน้าต่างปกติ"); return; }
    sendingRef.current = true;
    setSaving(true);
    const done = () => { localStorage.removeItem(PENDING_KEY + req.p_batch); setPending(readPending()); };  // รู้ผลแล้ว ลบเฉพาะตะกร้านี้
    let error;
    try { ({ error } = await supabase.rpc("ins_withdraw_batch", req)); }
    catch (e) { error = e; }
    const total = req.p_items.reduce((s, x) => s + Number(x.amount), 0);
    if (!error) {
      done();
      if (req.p_batch === cartId) clearCart();
      showMsg("ok", `ส่งเบิก ${req.p_items.length} คน ${fmtMoney(total)} บ. แล้ว · ${req.p_method === "cash" ? "เงินสด (คิวเงินสดย่อย)" : "โอนวันที่ " + beDate(req.p_pay_date)}`);
    } else if (/^(P0001|2\w{4}|42\w{3}|40001|40P01|57014|PGRST[1-9]\d\d)$/.test(error.code || "")) { // รหัสที่ฐานปฏิเสธแน่นอน = ไม่ได้ลง · รหัสอื่นถือว่าไม่รู้ผล
      done();
      showMsg("err", "ยังไม่ได้บันทึก: " + error.message);
    } else {                          // เน็ตหลุด = ไม่รู้ผล
      setPending(req);
      showMsg("err", "เน็ตหลุดระหว่างส่ง ยังไม่รู้ผล — กดปุ่ม \"ส่งซ้ำ\" ในแถบสีเหลือง (ไม่ลงซ้ำ)");
    }
    sendingRef.current = false;
    setSaving(false);
    loadAll();
  }

  async function cancelPayout(p) {
    if (!window.confirm(`ยกเลิกเบิกของ ${p.employees?.nickname} ${fmtMoney(p.amount)} บาท?\nเงินจะกลับเข้ากระปุก และเก็บประวัติไว้`)) return;
    setSaving(true);
    try {
      const { error } = await supabase.rpc("ins_payout_cancel", { p_id: p.id });
      if (error) throw error;
      showMsg("ok", `ยกเลิกแล้ว คืน ${fmtMoney(p.amount)} บ. เข้ากระปุก ${p.employees?.nickname}`);
      loadAll();
    } catch (err) {
      showMsg("err", err.message);
    } finally {
      setSaving(false);
    }
  }
  const waiting = payouts.filter(p => p.payout_vouchers?.status !== "approved");

  // ── save refund (ลาออก) ───────────────────────────────────────
  async function saveRefund() {
    const bal = balances[selEmp.id] || 0;
    if (bal <= 0) { showMsg("err", "ยอดกระปุกเป็น 0 แล้ว ไม่ต้องคืน"); return; }

    setSaving(true);
    try {
      const { error } = await supabase.from("insurance_ledger").insert({
        employee_id: selEmp.id,
        entry_date: new Date().toISOString().slice(0, 10),
        entry_type: "refund",
        amount: -bal,
        method: "cash",
        note: "คืนเงินประกันงานตอนลาออก",
      });
      if (error) throw error;
      showMsg("ok", `คืนเงิน ${fmtMoney(bal)} บ. สำเร็จ`);
      closeModal();
      loadAll();
    } catch (err) {
      showMsg("err", "บันทึกไม่ได้: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  // ── render ────────────────────────────────────────────────────
  const totalBalance = Object.values(balances).reduce((s, v) => s + v, 0);

  if (loading) return (
    <div className="ins-loading">
      <div className="ins-spinner" />
      <p>กำลังโหลด...</p>
    </div>
  );

  return (
    <div className="ins-page">

      {/* toast */}
      {msg && (
        <div className={`ins-toast ins-toast--${msg.type}`}>{msg.text}</div>
      )}

      {/* header */}
      <div className="ins-header">
        <div>
          <h2 className="ins-title">กระปุกประกันงาน</h2>
          <p className="ins-subtitle">หักเข้าทุกเดือน · กด "+ เบิก" ได้หลายคน แล้วส่งทีเดียวจากตะกร้า · คืนตอนลาออก</p>
        </div>
        <div className="ins-summary-box">
          <span className="ins-summary-label">ยอดรวมทั้งหมด</span>
          <span className="ins-summary-amount">฿{fmtMoney(totalBalance)}</span>
          <span className="ins-summary-count">{employees.length} คน</span>
        </div>
      </div>

      {pending && (
        <div className="ins-pending">
          ⚠️ ตะกร้าที่ส่งครั้งก่อน ({pending.p_items.length} คน · {fmtMoney(pending.p_items.reduce((s, x) => s + Number(x.amount), 0))} บาท) เน็ตหลุด ยังไม่รู้ผล
          <button className="ins-btn ins-btn--primary" disabled={saving} onClick={() => sendBatch(pending)}>{saving ? "กำลังส่ง..." : "ส่งซ้ำ (ไม่ลงซ้ำ)"}</button>
        </div>
      )}
      <div className="ins-cq"><div className={cart.length ? "ins-layout ins-layout--cart" : "ins-layout"}>
      {/* table */}
      <div className="ins-table-wrap">
        <table className="ins-table">
          <thead>
            <tr>
              <th>รหัส</th>
              <th>ชื่อ</th>
              <th>ระดับ/เดือน</th>
              <th className="ins-col-opt">เริ่มประจำ</th>
              <th className="ins-col-right">ยอดคงเหลือ</th>
              <th className="ins-col-opt">สถานะ</th>
              <th>จัดการ</th>
            </tr>
          </thead>
          <tbody>
            {employees.map(emp => {
              const bal = balances[emp.id] || 0;
              const isResigned = !!emp.resigned_date;
              const stopped = !isResigned && emp.insurance_level === "none";   // ยังทำงาน แต่ไม่หักประกันแล้ว (เช่น ต้อม รอบทดลองงานใหม่)

              return (
                <tr key={emp.id} className={isResigned ? "ins-row--resigned" : ""}>
                  <td className="ins-code">{emp.emp_code}</td>
                  <td>
                    <span className="ins-name">{emp.nickname}</span>
                    {isResigned && <span className="ins-badge ins-badge--resigned">ลาออก</span>}
                  </td>
                  <td>
                    <span className="ins-level">{emp.insurance_level === "none" ? "ไม่หักแล้ว" : `฿${emp.insurance_level}/เดือน`}</span>
                  </td>
                  <td className="ins-date ins-col-opt">{fmtDate(emp.permanent_start_date)}</td>
                  <td className="ins-col-right">
                    <span className={`ins-balance ${bal === 0 ? "ins-balance--zero" : ""}`}>
                      ฿{fmtMoney(bal)}
                    </span>
                  </td>
                  <td className="ins-col-opt">
                    {!isResigned && !stopped && (
                      <span className="ins-badge ins-badge--ok">กำลังสะสม</span>
                    )}
                    {stopped && bal === 0 && (
                      <span className="ins-badge ins-badge--done">คืนแล้ว · หยุดหัก</span>
                    )}
                    {stopped && bal > 0 && (
                      <span className="ins-badge ins-badge--warn">ค้างคืน</span>
                    )}
                    {isResigned && bal === 0 && (
                      <span className="ins-badge ins-badge--done">คืนแล้ว</span>
                    )}
                    {isResigned && bal > 0 && (
                      <span className="ins-badge ins-badge--warn">ค้างคืน</span>
                    )}
                  </td>
                  <td>
                    <div className="ins-actions">
                      <button className="ins-btn ins-btn--ghost" onClick={() => openHistory(emp)}>ประวัติ</button>
                      {stopped && (
                        <button className="ins-btn ins-btn--danger" onClick={() => openRefund(emp)}
                          disabled={bal <= 0}>คืน</button>
                      )}
                      {!isResigned && !stopped && (
                        <>
                          <button className="ins-btn ins-btn--primary" onClick={() => openBackfill(emp)}>+ เพิ่ม</button>
                          {cart.some(x => x.id === emp.id)
                            ? <button className="ins-btn ins-btn--incart" onClick={() => toggleCart(emp)} disabled={saving}>✓ อยู่ในตะกร้า</button>
                            : <button className="ins-btn ins-btn--secondary" onClick={() => toggleCart(emp)} disabled={bal <= 0 || saving}>+ เบิก</button>}
                          <button className="ins-btn ins-btn--danger" onClick={() => openRefund(emp)}
                            disabled={bal <= 0}>คืน</button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* ── ตะกร้าเบิก ── */}
      {cart.length > 0 && (
        <div className="ins-cart">
          <div className="ins-cart-head"><span>🧺 ตะกร้าเบิกประกันงาน</span><span>{cart.length} คน</span></div>
          <fieldset className="ins-cart-body" disabled={saving || !!pending}>
            {cartRows.map(x => (
              <div key={x.id} className="ins-cart-row">
                <div>
                  <b>{x.emp.nickname}</b>
                  <div className="ins-cart-sub">คงเหลือ ฿{fmtMoney(x.bal)}</div>
                </div>
                <div>
                  <input type="number" inputMode="decimal" min="0" step="any" placeholder="ยอดเบิก" aria-label={`ยอดเบิกของ ${x.emp.nickname}`}
                    className={`ins-input ins-cart-amt ${x.amount !== "" && x.err ? "ins-input--bad" : ""}`}
                    value={x.amount} onChange={e => editCart(x.id, { amount: e.target.value })} />
                  {x.amount !== "" && x.err && <div className="ins-cart-err">{x.err}</div>}
                </div>
                <input type="text" className="ins-input" placeholder="หมายเหตุ" maxLength={200} aria-label={`หมายเหตุของ ${x.emp.nickname}`}
                  value={x.note} onChange={e => editCart(x.id, { note: e.target.value })} />
                <button className="ins-cart-x" title="เอาออก" onClick={() => toggleCart(x.emp)}>✕</button>
              </div>
            ))}
            <div className="ins-cart-total"><span>รวม {cart.length} คน</span><span>{fmtMoney(cartTotal)} บาท</span></div>

            <div className="ins-label">จ่ายทางไหน</div>
            <div className="ins-opts">
              <button className={`ins-opt ${method === "cash" ? "on" : ""}`} onClick={() => setMethod("cash")}>
                💵 <b>เงินสด</b><small>เข้าคิวเงินสดย่อยเหมือนเดิม</small></button>
              <button className={`ins-opt ${method === "transfer" ? "on" : ""}`} onClick={() => setMethod("transfer")}>
                🏦 <b>โอน</b><small>จ่ายพร้อมเงินเดือน / วันเสาร์</small></button>
            </div>

            {method === "transfer" && <>
              <div className="ins-label" style={{ marginTop: 14 }}>จ่ายพร้อมรอบไหน</div>
              <div className="ins-rounds">
                {rounds.map(r => (
                  <button key={r.key} disabled={!!r.blocked} className={`ins-round ${roundKey === r.key ? "on" : ""}`} onClick={() => pickRound(r)}>
                    {roundLabel(r)}{r.blocked ? ` · ${r.blocked}` : ""}</button>
                ))}
              </div>
              {selRound && <>
                <label className="ins-label" style={{ marginTop: 14 }}>วันที่จ่ายจริง (HR กำหนดเอง)
                  <input type="date" className="ins-input" style={{ marginTop: 6 }} min={todayStr()} value={payDate} onChange={e => setPayDate(e.target.value)} />
                </label>
                {payDate && <div className="ins-cart-note">
                  โอนวันที่ <b>{beDate(payDate)}</b> · ยอด {fmtMoney(cartTotal)} บาท ไปรวมในใบ{roundLabel(selRound)} · ไม่เข้าคิวเงินสดย่อย
                  {selRound.pay_date && selRound.pay_date !== payDate && <div className="ins-cart-err">รอบนี้มีคนรอโอนวันที่ {beDate(selRound.pay_date)} อยู่ จะเปลี่ยนเป็น {beDate(payDate)} ทั้งรอบ</div>}
                </div>}
              </>}
            </>}

            <button className="ins-cart-send" disabled={!cartReady || saving} onClick={submitCart}>
              {saving ? "กำลังบันทึก..." : `ส่งเบิก ${cart.length} คน · ${fmtMoney(cartTotal)} บาท`}</button>
            <button className="ins-btn ins-btn--ghost" style={{ width: "100%", marginTop: 8 }} onClick={clearCart}>ล้างตะกร้า</button>
          </fieldset>
        </div>
      )}
      </div></div>

      {/* ── รายการรอโอน ── */}
      {waiting.length > 0 && (
        <div className="ins-wait">
          <div className="ins-wait-head">⏳ รายการรอโอน {waiting.length} รายการ · {fmtMoney(waiting.reduce((s, p) => s + Number(p.amount), 0))} บาท</div>
          <div className="ins-table-wrap"><table className="ins-table">
            <thead><tr><th>ชื่อ</th><th className="ins-col-right">ยอด</th><th>จ่ายพร้อม</th><th>สถานะ</th><th></th></tr></thead>
            <tbody>{waiting.map(p => {
              const inVoucher = p.payout_vouchers?.status === "submitted";
              const late = !inVoucher && p.pay_date < todayStr();
              return (
                <tr key={p.id}>
                  <td className="ins-name">{p.employees?.nickname}{p.employees?.resigned_date && <span className="ins-badge ins-badge--resigned">ลาออก</span>}</td>
                  <td className="ins-col-right">{fmtMoney(p.amount)}</td>
                  <td>{roundLabel(p)}</td>
                  <td><span className={`ins-badge ${late ? "ins-badge--warn" : "ins-badge--done"}`}>
                    {late ? "⚠️ เลยวันโอน " : "รอโอน "}{beDate(p.pay_date)}{inVoucher ? ` · ใบ ${p.payout_vouchers.voucher_no} รออนุมัติ` : ""}</span></td>
                  <td className="ins-col-right">{!inVoucher &&   /* คนลาออก: ฐานข้อมูลยอมเฉพาะงวดปิดแล้ว ไม่งั้นตอบเหตุผลกลับมา */
                    <button className="ins-btn ins-btn--ghost" disabled={saving} onClick={() => cancelPayout(p)}>ยกเลิก คืนเข้ากระปุก</button>}</td>
                </tr>);
            })}</tbody>
          </table></div>
        </div>
      )}

      {/* ── MODAL BACKFILL ─────────────────────────────────────── */}
      {modal === "backfill" && selEmp && (
        <div className="ins-overlay" onClick={closeModal}>
          <div className="ins-modal" onClick={e => e.stopPropagation()}>
            <div className="ins-modal-header">
              <h3>เติมย้อนหลัง — {selEmp.nickname}</h3>
              <span className="ins-modal-sub">฿{selEmp.insurance_level}/เดือน</span>
            </div>

            <div className="ins-modal-body">
              <label className="ins-label">เริ่มตั้งแต่เดือน</label>
              <input
                type="month"
                className="ins-input"
                value={backfillFrom}
                onChange={e => {
                  setBackfillFrom(e.target.value);
                  buildPreview(e.target.value, existingMonths, selEmp);
                }}
              />

              {backfillPreview.length > 0 && (
                <div className="ins-preview">
                  <div className="ins-preview-header">
                    <span>รายการทั้งหมด {backfillPreview.length} เดือน</span>
                    <span className="ins-preview-new">
                      เพิ่มใหม่ {backfillPreview.filter(m => !m.alreadyExists).length} เดือน
                    </span>
                  </div>
                  <div className="ins-preview-list">
                    {backfillPreview.map(({ year, month, amount, alreadyExists }) => (
                      <div
                        key={`${year}-${month}`}
                        className={`ins-preview-row ${alreadyExists ? "ins-preview-row--exists" : ""}`}
                      >
                        <span>{monthLabel(year, month)}</span>
                        <span>฿{fmtMoney(amount)}</span>
                        {alreadyExists && <span className="ins-preview-tag">มีแล้ว</span>}
                      </div>
                    ))}
                  </div>
                  <div className="ins-preview-total">
                    รวมที่จะเพิ่ม: ฿{fmtMoney(
                      backfillPreview
                        .filter(m => !m.alreadyExists)
                        .reduce((s, m) => s + m.amount, 0)
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="ins-modal-footer">
              <button className="ins-btn ins-btn--ghost" onClick={closeModal}>ยกเลิก</button>
              <button
                className="ins-btn ins-btn--primary"
                onClick={saveBackfill}
                disabled={saving || backfillPreview.filter(m => !m.alreadyExists).length === 0}
              >
                {saving ? "กำลังบันทึก..." : `บันทึก ${backfillPreview.filter(m => !m.alreadyExists).length} เดือน`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL REFUND ───────────────────────────────────────── */}
      {modal === "refund" && selEmp && (
        <div className="ins-overlay" onClick={closeModal}>
          <div className="ins-modal ins-modal--sm" onClick={e => e.stopPropagation()}>
            <div className="ins-modal-header">
              <h3>คืนเงินประกันงาน — {selEmp.nickname}</h3>
            </div>
            <div className="ins-modal-body">
              <div className="ins-refund-info">
                <div className="ins-refund-row">
                  <span>ยอดกระปุกที่จะคืน</span>
                  <span className="ins-refund-amount">฿{fmtMoney(balances[selEmp.id] || 0)}</span>
                </div>
                <p className="ins-refund-note">คืนเป็นเงินสด · ยอดกระปุกจะเป็น ฿0.00</p>
              </div>
            </div>
            <div className="ins-modal-footer">
              <button className="ins-btn ins-btn--ghost" onClick={closeModal}>ยกเลิก</button>
              <button className="ins-btn ins-btn--danger" onClick={saveRefund} disabled={saving}>
                {saving ? "กำลังบันทึก..." : "ยืนยันคืนเงิน"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL HISTORY ──────────────────────────────────────── */}
      {modal === "history" && selEmp && (
        <div className="ins-overlay" onClick={closeModal}>
          <div className="ins-modal ins-modal--lg" onClick={e => e.stopPropagation()}>
            <div className="ins-modal-header">
              <h3>ประวัติกระปุก — {selEmp.nickname}</h3>
              <span className="ins-modal-sub">
                ยอดปัจจุบัน ฿{fmtMoney(balances[selEmp.id] || 0)}
              </span>
            </div>
            <div className="ins-modal-body">
              <div className="ins-hist-list">
                {history
                  .filter(r => r.employee_id === selEmp.id)
                  .map((r, i, arr) => {
                    // คำนวณ running balance
                    const running = arr
                      .slice(i)
                      .reduce((s, x) => s + Number(x.amount), 0);
                    return (
                      <div key={r.id} className="ins-hist-row">
                        <span className="ins-hist-date">{fmtDate(r.entry_date)}</span>
                        <span className={`ins-hist-type ins-hist-type--${r.entry_type}`}>
                          {{ deposit: "ฝาก", withdraw: "เบิก", refund: "คืน", adjust: "แก้ไข" }[r.entry_type]}
                        </span>
                        <span className={`ins-hist-amount ${Number(r.amount) < 0 ? "ins-hist-amount--neg" : "ins-hist-amount--pos"}`}>
                          {Number(r.amount) > 0 ? "+" : ""}฿{fmtMoney(r.amount)}
                        </span>
                        <span className="ins-hist-bal">฿{fmtMoney(running)}</span>
                        <span className="ins-hist-note">{r.note || "—"}</span>
                      </div>
                    );
                  })}
                {history.filter(r => r.employee_id === selEmp.id).length === 0 && (
                  <p className="ins-empty">ยังไม่มีรายการ</p>
                )}
              </div>
            </div>
            <div className="ins-modal-footer">
              <button className="ins-btn ins-btn--ghost" onClick={closeModal}>ปิด</button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        .ins-page { max-width:1640px; margin:0 auto; padding: 16px; text-align:left; font-family: 'Sarabun', sans-serif; }
        .ins-loading { display:flex; flex-direction:column; align-items:center; padding:80px; gap:12px; color:#6b7280; }
        .ins-spinner { width:32px; height:32px; border:3px solid #e5e7eb; border-top-color:#6366f1; border-radius:50%; animation:spin .7s linear infinite; }
        @keyframes spin { to { transform:rotate(360deg); } }

        .ins-toast { position:fixed; top:20px; right:20px; z-index:9999; padding:12px 20px; border-radius:8px; font-size:14px; font-weight:500; }
        .ins-toast--ok  { background:#d1fae5; color:#065f46; border:1px solid #6ee7b7; }
        .ins-toast--err { background:#fee2e2; color:#991b1b; border:1px solid #fca5a5; }

        .ins-header { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:24px; }
        .ins-title { font-size:22px; font-weight:700; color:#111827; margin:0; }
        .ins-subtitle { font-size:13px; color:#6b7280; margin:4px 0 0; }
        .ins-summary-box { background:#f0fdf4; border:1px solid #bbf7d0; border-radius:10px; padding:12px 20px; text-align:right; }
        .ins-summary-label { display:block; font-size:12px; color:#6b7280; }
        .ins-summary-amount { display:block; font-size:22px; font-weight:700; color:#16a34a; }
        .ins-summary-count { display:block; font-size:12px; color:#6b7280; }

        .ins-pending { display:flex; flex-wrap:wrap; gap:10px; align-items:center; background:#fef3c7; border:1px solid #fcd34d; color:#92400e; font-weight:600; font-size:14px; border-radius:10px; padding:10px 14px; margin-bottom:14px; }
        .ins-layout { display:block; }
        .ins-layout--cart { display:grid; grid-template-columns:minmax(0,1fr) 460px; gap:18px; align-items:start; }
        /* วัดจากพื้นที่จริงของหน้า (ไม่ใช่ความกว้างจอ เพราะมีเมนูซ้าย): แคบลง → ตะกร้าแคบ → ซ่อนเริ่มประจำ/สถานะ → ตะกร้าลงล่าง */
        .ins-cq { container-type:inline-size; }
        @container (max-width:1330px) { .ins-layout--cart { grid-template-columns:minmax(0,1fr) 368px; } }
        @container (max-width:1240px) { .ins-layout--cart .ins-col-opt { display:none; } }
        @container (max-width:1020px) { .ins-layout--cart { grid-template-columns:minmax(0,1fr); } .ins-layout--cart .ins-col-opt { display:table-cell; } }
        .ins-btn--incart { background:#dcfce7; color:#166534; border:1px solid #86efac; }
        .ins-cart { background:#fff; border:2px solid #0ea5e9; border-radius:12px; overflow:hidden; position:sticky; top:12px; max-height:calc(100vh - 24px); overflow-y:auto; }
        @container (max-width:1020px) { .ins-cart { position:static; max-height:none; } }
        @media print { .ins-cart { position:static; max-height:none; overflow:visible; } }
        .ins-cart-head { background:#0ea5e9; color:#fff; font-weight:700; font-size:16px; padding:12px 16px; display:flex; justify-content:space-between; }
        .ins-cart-body { border:0; margin:0; padding:12px 16px 16px; min-width:0; }
        .ins-cart-row { display:grid; grid-template-columns:minmax(80px,1fr) 110px minmax(80px,120px) 26px; gap:8px; align-items:start; padding:8px 0; border-bottom:1px solid #f1f5f9; }
        .ins-cart-sub { font-size:12px; color:#6b7280; }
        .ins-cart-amt { text-align:right; font-weight:700; }
        .ins-input--bad { border-color:#dc2626; }
        .ins-cart-err { font-size:12px; color:#dc2626; margin-top:3px; }
        .ins-cart-x { background:none; border:0; color:#dc2626; font-size:17px; cursor:pointer; padding:7px 0; }
        .ins-cart-total { display:flex; justify-content:space-between; font-size:18px; font-weight:800; padding:12px 0; }
        .ins-opts { display:flex; gap:10px; }
        .ins-opt { flex:1; text-align:left; background:#fff; border:2px solid #e2e8f0; border-radius:10px; padding:10px 12px; cursor:pointer; font:inherit; font-size:14px; color:#111827; }
        .ins-opt small { display:block; font-size:12px; color:#6b7280; margin-top:2px; }
        .ins-opt.on { border-color:#7c3aed; background:#f5f3ff; }
        .ins-rounds { display:flex; flex-wrap:wrap; gap:8px; }
        .ins-round { background:#fff; border:1.5px solid #cbd5e1; border-radius:9px; padding:8px 11px; font:inherit; font-size:13px; cursor:pointer; color:#111827; }
        .ins-round.on { background:#7c3aed; border-color:#7c3aed; color:#fff; font-weight:700; }
        .ins-round:disabled { background:#f1f5f9; color:#94a3b8; border-style:dashed; cursor:not-allowed; }
        .ins-cart-note { margin-top:10px; background:#f5f3ff; color:#4c1d95; border-radius:8px; padding:9px 11px; font-size:13px; }
        .ins-cart-send { width:100%; margin-top:14px; background:#7c3aed; color:#fff; border:0; border-radius:9px; padding:12px; font:inherit; font-size:16px; font-weight:700; cursor:pointer; }
        .ins-cart-send:disabled { opacity:.4; cursor:not-allowed; }
        .ins-wait { background:#fff; border-radius:12px; margin-top:20px; overflow:hidden; border:1px solid #e5e7eb; }
        .ins-wait-head { padding:12px 16px; font-weight:700; }

        .ins-table-wrap { overflow-x:auto; }
        .ins-table { width:100%; border-collapse:collapse; font-size:14px; }
        .ins-table th { background:#f9fafb; padding:10px 12px; text-align:left; font-weight:600; color:#374151; border-bottom:2px solid #e5e7eb; white-space:nowrap; }
        .ins-table td { padding:10px 12px; border-bottom:1px solid #f3f4f6; vertical-align:middle; }
        .ins-table tr:last-child td { border-bottom:none; }
        .ins-table tr:hover td { background:#fafafa; }
        .ins-col-right, .ins-table th.ins-col-right { text-align:right; }

        .ins-row--resigned td { opacity:.6; }
        .ins-code { font-family:monospace; font-size:12px; color:#6b7280; }
        .ins-name { font-weight:600; color:#111827; }
        .ins-level { font-size:13px; color:#374151; }
        .ins-date { font-size:13px; color:#6b7280; white-space:nowrap; }
        .ins-balance { font-weight:700; color:#16a34a; font-variant-numeric:tabular-nums; }
        .ins-balance--zero { color:#9ca3af; }

        .ins-badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; margin-left:4px; }
        .ins-badge--warn    { background:#fef3c7; color:#92400e; }
        .ins-badge--ok      { background:#d1fae5; color:#065f46; }
        .ins-badge--done    { background:#e0e7ff; color:#3730a3; }
        .ins-badge--resigned{ background:#f3f4f6; color:#6b7280; }

        .ins-actions { display:flex; gap:6px; }
        .ins-btn, .ins-badge, .ins-level, .ins-name { white-space:nowrap; }
        .ins-btn { padding:5px 12px; border-radius:6px; font-size:13px; font-weight:500; cursor:pointer; border:none; transition:opacity .15s; }
        .ins-btn:disabled { opacity:.4; cursor:not-allowed; }
        .ins-btn--ghost     { background:transparent; color:#6b7280; border:1px solid #e5e7eb; }
        .ins-btn--ghost:hover:not(:disabled) { background:#f9fafb; }
        .ins-btn--primary   { background:#6366f1; color:#fff; }
        .ins-btn--primary:hover:not(:disabled) { background:#4f46e5; }
        .ins-btn--secondary { background:#0ea5e9; color:#fff; }
        .ins-btn--secondary:hover:not(:disabled) { background:#0284c7; }
        .ins-btn--danger    { background:#ef4444; color:#fff; }
        .ins-btn--danger:hover:not(:disabled) { background:#dc2626; }

        /* overlay */
        .ins-overlay { position:fixed; inset:0; background:rgba(0,0,0,.45); z-index:1000; display:flex; align-items:center; justify-content:center; padding:20px; }
        .ins-modal { background:#fff; border-radius:12px; width:100%; max-width:520px; max-height:90vh; display:flex; flex-direction:column; box-shadow:0 20px 60px rgba(0,0,0,.25); }
        .ins-modal--sm { max-width:400px; }
        .ins-modal--lg { max-width:640px; }
        .ins-modal-header { padding:20px 24px 16px; border-bottom:1px solid #f3f4f6; }
        .ins-modal-header h3 { margin:0; font-size:17px; font-weight:700; color:#111827; }
        .ins-modal-sub { font-size:13px; color:#6b7280; margin-top:4px; display:block; }
        .ins-modal-body { padding:20px 24px; overflow-y:auto; flex:1; }
        .ins-modal-footer { padding:16px 24px; border-top:1px solid #f3f4f6; display:flex; justify-content:flex-end; gap:8px; }

        .ins-label { display:block; font-size:13px; font-weight:600; color:#374151; margin-bottom:6px; }
        .ins-input { width:100%; padding:8px 12px; border:1px solid #d1d5db; border-radius:8px; font-size:14px; box-sizing:border-box; font-family:inherit; }
        .ins-input:focus { outline:none; border-color:#6366f1; box-shadow:0 0 0 3px rgba(99,102,241,.1); }

        /* backfill preview */
        .ins-preview { margin-top:16px; border:1px solid #e5e7eb; border-radius:8px; overflow:hidden; }
        .ins-preview-header { display:flex; justify-content:space-between; padding:8px 12px; background:#f9fafb; font-size:12px; color:#6b7280; font-weight:600; }
        .ins-preview-new { color:#6366f1; }
        .ins-preview-list { max-height:240px; overflow-y:auto; }
        .ins-preview-row { display:flex; gap:12px; align-items:center; padding:6px 12px; font-size:13px; border-top:1px solid #f3f4f6; }
        .ins-preview-row:first-child { border-top:none; }
        .ins-preview-row--exists { opacity:.45; }
        .ins-preview-row span:first-child { flex:1; }
        .ins-preview-tag { font-size:11px; color:#9ca3af; }
        .ins-preview-total { padding:8px 12px; background:#f0fdf4; font-size:13px; font-weight:700; color:#16a34a; border-top:1px solid #bbf7d0; text-align:right; }

        /* refund */
        .ins-refund-info { background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:16px; }
        .ins-refund-row { display:flex; justify-content:space-between; align-items:center; }
        .ins-refund-amount { font-size:22px; font-weight:700; color:#dc2626; }
        .ins-refund-note { font-size:12px; color:#9ca3af; margin:8px 0 0; }

        /* history */
        .ins-hist-list { display:flex; flex-direction:column; gap:4px; }
        .ins-hist-row { display:grid; grid-template-columns:90px 50px 90px 90px 1fr; gap:8px; align-items:center; padding:8px 4px; border-bottom:1px solid #f3f4f6; font-size:13px; }
        .ins-hist-date { color:#6b7280; white-space:nowrap; }
        .ins-hist-type { font-size:11px; font-weight:600; padding:2px 6px; border-radius:4px; text-align:center; }
        .ins-hist-type--deposit  { background:#d1fae5; color:#065f46; }
        .ins-hist-type--withdraw { background:#dbeafe; color:#1e40af; }
        .ins-hist-type--refund   { background:#fee2e2; color:#991b1b; }
        .ins-hist-amount { font-weight:600; text-align:right; font-variant-numeric:tabular-nums; }
        .ins-hist-amount--pos { color:#16a34a; }
        .ins-hist-amount--neg { color:#dc2626; }
        .ins-hist-bal { color:#6b7280; text-align:right; font-variant-numeric:tabular-nums; }
        .ins-hist-note { color:#9ca3af; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .ins-empty { text-align:center; color:#9ca3af; padding:32px; }
      `}</style>
    </div>
  );
}
