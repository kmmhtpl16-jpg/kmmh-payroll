// src/AttendancePage.jsx
import { useState, useEffect } from "react";
import { parseZKTecoCSV, punchesToRows, calcDay, calcHalfDay, SCANNER_IGNORE_UIDS } from "./attendanceLogic";
import { saveAttendanceToSupabase, loadRecentImports, deleteImport, findProtectedConflicts } from "./supabaseAttendance";
import { supabase } from "./supabaseClient";
import ImportConflictModal from "./ImportConflictModal";
// 🆕 22 ก.ย.69 ระบบ "ขอแก้ไข" — HR ขอ → เจ้าของอนุมัติ → ระบบแก้ให้ (ไม่ต้องแก้หลังบ้านอีก)
import { EditRequestModal, EditRequestBar } from "./EditRequestPanel";
import { HR_NOTE_PRESETS, PRESET_GROUPS, baseNoteOf, storedNoteOf, isHalfLeaveNoWork } from "./hrNotePresets";

// ── ตัวช่วยเรื่องเดือน (แสดงเฉพาะเดือนที่เลือก) ──
const TH_MONTHS = ["", "ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const monthKeyOf = (iso) => (iso ? String(iso).slice(0, 7) : "");
const monthLabelBE = (key) => {
  if (!key) return "";
  const [y, m] = key.split("-");
  return `${TH_MONTHS[Number(m)]} ${Number(y) + 543}`;
};
function currentMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// ── 🆕 ปุ่ม "📡 ดึงจากเครื่องสแกน" (16 ก.ย. 69) — ตัวช่วยวันที่ (เวลาไทยเสมอ) ──
function thTodayISO() {
  // วันที่ตามเวลาไทย ไม่ขึ้นกับ timezone ของเครื่องที่เปิด
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}
function addDaysISO(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function datesBetween(from, to) {
  const out = [];
  for (let d = from; d <= to && out.length < 63; d = addDaysISO(d, 1)) out.push(d);
  return out;
}
// "สแกนตรง 15-16กย69" — ใช้เป็นชื่อในคลังไฟล์
function scanImportName(from, to) {
  const lbl = (iso) => {
    const [y, m, d] = iso.split("-");
    return { d: Number(d), m: TH_MONTHS[Number(m)].replace(/\./g, ""), y: String(Number(y) + 543).slice(2) };
  };
  const a = lbl(from), b = lbl(to);
  if (from === to) return `สแกนตรง ${a.d}${a.m}${a.y}`;
  if (a.m === b.m && a.y === b.y) return `สแกนตรง ${a.d}-${b.d}${b.m}${b.y}`;
  return `สแกนตรง ${a.d}${a.m}${a.y}-${b.d}${b.m}${b.y}`;
}
const dayLabelTH = (iso) => { const [, m, d] = iso.split("-"); return `${Number(d)} ${TH_MONTHS[Number(m)]}`; };

// ── ปุ่ม preset หมายเหตุ HR + กลุ่มปุ่ม ย้ายไป src/hrNotePresets.js แล้ว (ใช้ร่วมกับฟอร์ม "ขอแก้ไข") ──

function processAttendance(rows, employees) {
  // 🆕 17 ก.ย. 69 เรียงตามพนักงาน (ชื่อเล่น) แล้วตามวันที่ — เจ้าของขอให้ดูทีละคนจนครบ แล้วค่อยคนถัดไป
  const byEmpThenDate = (a, b) =>
    String(a.nickname || "").localeCompare(String(b.nickname || ""), "th") ||
    String(a.emp_code || "").localeCompare(String(b.emp_code || "")) ||
    String(a.work_date || "").localeCompare(String(b.work_date || ""));
  return rows.map((r) => {
    // 🆕 16 พ.ย. 69 คนลาออกแล้ว ยังจับคู่ได้ถึงวันที่ลาออก (เคสต้อม ออก 14 พ.ย. · ดึงเวลาวันเสาร์ 14 ไม่ได้)
    const sameCode = employees.filter((e) => e.emp_code === r.empCode);
    const emp = sameCode.find((e) => e.is_active !== false) ||
      sameCode.find((e) => e.resigned_date && r.date <= String(e.resigned_date).slice(0, 10));
    const goneEmp = !emp ? sameCode.find((e) => e.resigned_date) : null;
    // 🆕 ส่ง date เข้าไปด้วย → calcDay รู้ว่าวันไหนเป็นเสาร์ (คิดเฉพาะสายเช้า)
    const { lateMin, otHours } = calcDay({
      checkIn: r.checkIn, lunchOut: r.lunchOut,
      lunchIn: r.lunchIn, checkOut: r.checkOut, empCode: r.empCode,
      date: r.date,
    });
    return {
      employee_id: emp?.id || null,
      emp_code: r.empCode,
      nickname: emp?.nickname || r.empCode,
      work_date: r.date,
      scan_am_in: r.checkIn || null,
      scan_am_out: r.lunchOut || null,
      scan_pm_in: r.lunchIn || null,
      scan_pm_out: r.checkOut || null,
      late_minutes: lateMin,
      ot_hours: otHours,
      lunch_ot: false,
      needs_hr_review: r.needsReview || !emp,
      hr_note: !emp
        ? (goneEmp ? `ลาออกแล้วตั้งแต่ ${goneEmp.resigned_date} (${goneEmp.nickname || r.empCode})` : `ไม่พบพนักงาน emp_code=${r.empCode}`)
        : (r.reason || null),
    };
  }).sort(byEmpThenDate);
}

// ✅ แปลง "HH:mm" ให้แน่ใจว่าเป็น 24 ชม. เสมอ
function to24h(val) {
  if (!val) return "";
  if (/^\d{2}:\d{2}$/.test(val)) return val;
  const [time, period] = val.split(" ");
  if (!period) return val;
  let [h, m] = time.split(":").map(Number);
  if (period.toUpperCase() === "PM" && h !== 12) h += 12;
  if (period.toUpperCase() === "AM" && h === 12) h = 0;
  return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}`;
}

export default function AttendancePage({ role, onAddFromScanner, linkedHint, onHintDone }) {
  const [linkPick, setLinkPick] = useState(null);   // 🆕 { uid, from, emp } กล่องผูกกับพนักงานที่มีอยู่
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkMsg, setLinkMsg] = useState(null);     // ข้อความหลังผูกสำเร็จ (ให้ดึงใหม่)
  const [processed, setProcessed] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [fileName, setFileName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState(null);
  const [imports, setImports] = useState([]);
  const [loadingImports, setLoadingImports] = useState(false);
  const [activeSection, setActiveSection] = useState("upload");
  // 🆕 1 ธ.ค.69 ลาป่วยต้องแนบใบรับรองแพทย์/ใบนัดแพทย์ทุกครั้ง (เจ้าของสั่ง)
  const [sickFile, setSickFile] = useState(null);
  const [sickHasDoc, setSickHasDoc] = useState(false);   // วันนั้นมีใบลาป่วยที่แนบไฟล์ไว้แล้ว
  const [conflictRows, setConflictRows] = useState(null); // 🔧 v3 [import guard] modal เตือนทับ
  // 🆕 v4 [device map] ตารางจับคู่เลขเครื่องสแกนนิ้ว → รหัสพนักงาน (อ่านจาก DB: device_user_map)
  const [deviceMap, setDeviceMap] = useState({});
  const [skippedRows, setSkippedRows] = useState([]); // แถวในไฟล์ที่ไม่รู้จักเลขเครื่อง → เคยถูกข้ามเงียบๆ
  // 🆕 ดึงจากเครื่องสแกน
  const [scanFrom, setScanFrom] = useState("");
  const [scanTo, setScanTo] = useState("");
  const [scanDatesTouched, setScanDatesTouched] = useState(() => !!linkedHint); // มาจากผูกเลขเครื่อง = ใช้ช่วงวันที่ตั้งให้ ไม่ทับด้วยค่าเริ่มต้น
  const [scanLoading, setScanLoading] = useState(false);
  const [recentPunches, setRecentPunches] = useState([]); // 🆕 25ก.ย.69 สแกน 14 วันล่าสุด → หาเลขเครื่องที่ยังไม่ผูก
  const [deviceMapReady, setDeviceMapReady] = useState(false);
  const [scanSync, setScanSync] = useState(null);   // app_config.scanner_last_sync
  const [scanMsg, setScanMsg] = useState(null);     // { kind: "warn"|"error"|"info", text }

  const [reviewLogs, setReviewLogs] = useState([]);
  const [loadingReview, setLoadingReview] = useState(false);
  const [editRow, setEditRow] = useState(null);
  const [editValues, setEditValues] = useState({});
  const [savingEdit, setSavingEdit] = useState(false);
  const [editMsg, setEditMsg] = useState(null);
  const [editBal, setEditBal] = useState(null);   // 🆕 โควตาลาคงเหลือของคนที่กำลังแก้ (null = ยังไม่รู้)
  const [reqRow, setReqRow] = useState(null);     // 🆕 แถวที่กำลังกด "ขอแก้ไข"
  const [reqKey, setReqKey] = useState(0);        // 🆕 นับรอบ refresh แถบคำขอ
  const [reviewQuery, setReviewQuery] = useState("");    // 🔍 ค้นหารายการเวลา (ชื่อ/โน้ต)
  const [collapsedEmp, setCollapsedEmp] = useState({});  // พับกลุ่มตามพนักงาน
  const [histMonth, setHistMonth]     = useState(currentMonthKey());   // 📅 กรองเดือนคลังไฟล์
  const [reviewMonth, setReviewMonth] = useState(currentMonthKey());   // 📅 กรองเดือนแก้ไขย้อนหลัง

  useEffect(() => { loadEmployees(); loadDeviceMap(); loadHistory(); loadScanSync(); }, []);
  useEffect(() => {
    if (!linkedHint) return;
    setLinkMsg(linkedHint);
    setScanDatesTouched(true); setScanFrom(linkedHint.from); setScanTo(thTodayISO());
    onHintDone && onHintDone();
  }, [linkedHint]);

  // 🆕 ผูกเลขเครื่องกับพนักงานที่มีอยู่แล้ว (HR เลือกเอง)
  const confirmLink = async () => {
    if (!linkPick?.emp) return;
    setLinkBusy(true);
    const { data, error } = await supabase.rpc("emp_link_device", { p_emp: linkPick.emp, p_uid: linkPick.uid, p_from: linkPick.from });
    setLinkBusy(false);
    if (error || !data?.ok) { setLinkMsg({ error: (error?.message || data?.error) }); return; }
    const note = { uid: linkPick.uid, from: linkPick.from, nickname: data.nickname };
    setLinkPick(null);
    setLinkMsg(note);
    setScanDatesTouched(true); setScanFrom(linkPick.from); setScanTo(thTodayISO());
    await loadDeviceMap();
  };

  // 🆕 ค่าเริ่มต้นช่องวันที่ = วันถัดจากที่นำเข้าล่าสุด → เมื่อวาน (ถ้านำเข้าถึงเมื่อวานแล้ว = วันนี้)
  useEffect(() => {
    if (scanDatesTouched) return;
    const today = thTodayISO();
    const yesterday = addDaysISO(today, -1);
    const lastTo = imports.map((i) => i.date_to).filter(Boolean).sort().pop();
    let from = lastTo ? addDaysISO(lastTo, 1) : yesterday;
    if (from < addDaysISO(today, -31)) from = addDaysISO(today, -31);
    let to = yesterday;
    if (from > to) { from = today; to = today; }
    setScanFrom(from); setScanTo(to);
  }, [imports, scanDatesTouched]);

  // 🆕 เวลาที่เครื่องแม่ส่งข้อมูลเข้ามาล่าสุด (เรียก RPC ช่วงวันเดียว เบาๆ)
  // 🆕 25ก.ย.69 ดึงย้อน 14 วันถึงวันนี้ ใช้หา "เลขเครื่องที่ยังไม่ผูก" โดยไม่ขึ้นกับวันที่ HR เลือกดึง
  //    (เคสจริง: คนใหม่สแกนครั้งแรกเช้า 25 ก.ย. แต่ HR ดึงแค่ 24 ก.ย. → กล่องแดงเดิมไม่ขึ้น)
  const loadScanSync = async () => {
    const today = thTodayISO();
    const { data, error } = await supabase.rpc("get_scanner_punches", { p_from: addDaysISO(today, -13), p_to: today });
    if (!error && data) { setScanSync(data.last_sync || null); setRecentPunches(data.punches || []); }
  };

  // เลขเครื่องที่สแกนใน 14 วันล่าสุด แต่ยังไม่อยู่ในตารางจับคู่ (ข้ามเลขที่ตั้งให้ข้ามไว้)
  const unmappedUids = (() => {
    if (!deviceMapReady) return [];
    const by = {};
    for (const [uidRaw, ts] of recentPunches) {
      const uid = String(uidRaw).trim();
      if (SCANNER_IGNORE_UIDS.has(uid) || deviceMap[uid]) continue;
      const t = String(ts);
      const r = (by[uid] ||= { uid, first: t, last: t, days: new Set() });
      if (t < r.first) r.first = t;
      if (t > r.last) r.last = t;
      r.days.add(t.slice(0, 10));
    }
    return Object.values(by).sort((a, b) => a.first.localeCompare(b.first));
  })();

  // 🆕 กดดึงจากเครื่องสแกน → แปลงเป็นแถวแบบเดียวกับ CSV → ใช้เส้นทางตรวจ/บันทึกเดิมทั้งหมด
  const handlePullScanner = async () => {
    setSaveResult(null); setScanMsg(null);
    if (!scanFrom || !scanTo || scanTo < scanFrom) {
      setScanMsg({ kind: "error", text: "เลือกวันที่ให้ถูกต้อง (วันเริ่มต้องไม่หลังวันสุดท้าย)" });
      return;
    }
    const dates = datesBetween(scanFrom, scanTo);
    if (dates.length > 31) {
      setScanMsg({ kind: "error", text: "ดึงได้ครั้งละไม่เกิน 31 วัน" });
      return;
    }
    setScanLoading(true);
    try {
      const { data, error } = await supabase.rpc("get_scanner_punches", { p_from: scanFrom, p_to: scanTo });
      if (error) throw error;
      setScanSync(data?.last_sync || null);
      // วันเริ่มงาน = วันเริ่มทดลองงาน (ถ้าไม่มีใช้วันบรรจุ) → ก่อนวันนั้นไม่ใส่แถว "ไม่สแกนเลย"
      const activeCodes = new Map(employees.filter((e) => e.is_active !== false).map((e) => [e.emp_code, e.trial_start_date || e.permanent_start_date || ""]));
      const { rows, skipped, sundays } = punchesToRows(data?.punches || [], deviceMap, dates, activeCodes);
      setSkippedRows(skipped);
      setFileName(scanImportName(scanFrom, scanTo));
      setProcessed(processAttendance(rows, employees));

      const notes = [];
      const today = thTodayISO();
      if (scanTo >= today) {
        notes.push(`วันนี้ (${dayLabelTH(today)}) ยังไม่ครบวัน — เวลาที่ยังไม่ได้สแกนจะว่าง` +
          (new Date(today + "T00:00:00Z").getUTCDay() === 6 ? " · วันเสาร์: ดึงเต็มวันซ้ำอีกครั้งหลังเลิกงาน" : " · ถ้าดึงวันนี้ ให้ดึงซ้ำอีกครั้งหลังเลิกงาน"));
      }
      // วันที่ไม่มีใครสแกนเลยทั้งร้าน = ร้านปิด หรือเครื่องแม่ยังไม่ได้ส่งข้อมูลวันนั้น → เตือนให้เห็นชัด
      const hasPunch = new Set(rows.filter((r) => r.checkIn || r.lunchOut || r.lunchIn || r.checkOut).map((r) => r.date));
      const emptyDays = [...new Set(rows.map((r) => r.date))].filter((d) => !hasPunch.has(d));
      if (emptyDays.length > 0) {
        notes.push(`${emptyDays.map(dayLabelTH).join(", ")} ไม่มีใครสแกนเลยทั้งร้าน — ถ้าร้านไม่ได้ปิด แปลว่าเครื่องแม่ยังไม่ได้ส่งข้อมูลวันนั้น อย่าเพิ่งบันทึก`);
      }
      if (sundays > 0) notes.push(`มีคนสแกนวันอาทิตย์ ${sundays} คน-วัน — ไม่ได้นำเข้า (เหมือนไฟล์ CSV)`);
      if (rows.length === 0) notes.push("ไม่พบเวลาสแกนในช่วงวันที่เลือก");
      if (notes.length) setScanMsg({ kind: "warn", text: notes.join("\n") });
    } catch (e) {
      console.error(e);
      setScanMsg({ kind: "error", text: "ดึงข้อมูลไม่สำเร็จ: " + (e.message || e) });
    } finally {
      setScanLoading(false);
      loadScanSync();
    }
  };

  // 🆕 v4 [device map] อ่านตารางจับคู่จากฐานข้อมูล → { "19": "K019", ... }
  //     เพิ่มพนักงานใหม่ = เพิ่มแถวใน device_user_map ก็พอ ไม่ต้องแก้โค้ด
  const loadDeviceMap = async () => {
    const [{ data: maps }, { data: emps }] = await Promise.all([
      supabase.from("device_user_map").select("device_uid, device_name, employee_id"),
      supabase.from("employees").select("id, emp_code"),
    ]);
    const codeById = {};
    (emps || []).forEach((e) => { codeById[e.id] = e.emp_code; });
    const m = {};
    (maps || []).forEach((r) => {
      const code = codeById[r.employee_id];
      if (code) m[String(r.device_uid).trim()] = code;
    });
    setDeviceMap(m);
    setDeviceMapReady(true);
  };

  const loadEmployees = async () => {
    // 🆕 ดึงฐานค่าแรงมาด้วย → ใช้คำนวณ "ผลกระทบต่อเงิน" ให้เจ้าของดูก่อนอนุมัติคำขอแก้ไข
    const { data } = await supabase
      .from("employees")
      .select("id, emp_code, nickname, full_name, emp_type, monthly_salary, daily_rate, probation, trial_start_date, permanent_start_date, is_active, resigned_date")
      // 🆕 16 พ.ย. 69 ดึงคนที่ลาออกภายใน 120 วันมาด้วย → ยังนำเข้าเวลาวันที่ยังทำงานอยู่ได้ (ถึงวันที่ลาออก)
      .or(`is_active.eq.true,resigned_date.gte.${new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10)}`)
      .order("emp_code");
    if (data) setEmployees(data);
  };

  const loadHistory = async () => {
    setLoadingImports(true);
    try { setImports(await loadRecentImports(300)); }
    catch (e) { console.error(e); }
    finally { setLoadingImports(false); }
  };

  const loadReviewLogs = async () => {
    setLoadingReview(true);
    setEditMsg(null);
    const { data, error } = await supabase
      .from("attendance_logs")
      .select("*, employees(nickname, emp_code)")
      .gte("work_date", "2000-01-01")
      .order("work_date", { ascending: false })
      .limit(300);
    if (!error) setReviewLogs(data || []);
    setLoadingReview(false);
  };

  const openEdit = (log) => {
    // 🆕 #1.1 รายการที่แก้ไปแล้ว = ล็อก เปิดแก้ซ้ำไม่ได้
    //   ⚠️ 22 ก.ย.69 เจ้าของปลดล็อกเองได้ (HR ต้องยื่น "ขอแก้ไข" ให้เจ้าของอนุมัติแทน)
    if (!log.needs_hr_review && log.hr_edited_at && role !== "owner") return;
    setEditRow(log);
    setEditValues({
      scan_am_in: log.scan_am_in || "",
      scan_am_out: log.scan_am_out || "",
      scan_pm_in: log.scan_pm_in || "",
      scan_pm_out: log.scan_pm_out || "",
      hr_note: baseNoteOf(log.hr_note),
      hr_extra_deduct: log.hr_extra_deduct != null ? String(log.hr_extra_deduct) : "",
      hr_extra_note: log.hr_extra_note || "",
    });
    setEditMsg(null);
    setSickFile(null);
    setSickHasDoc(false);
    loadLeaveBalance(log);
  };

  // 🆕 โหลดโควตาลาของคนนี้ (ปีของ "วันที่ทำงาน" ไม่ใช่ปีปัจจุบัน)
  //    ⚠️ ถ้าวันนั้นเคยลงลาไว้แล้ว = สิทธิ์ถูกตัดไปแล้ว ต้องบวกคืนก่อน ไม่งั้นแก้ซ้ำวันเดิมไม่ได้
  const loadLeaveBalance = async (log) => {
    setEditBal(null);
    const cy = Number(String(log.work_date).slice(0, 4)) || new Date().getFullYear();
    const [balRes, existRes] = await Promise.all([
      supabase.from("leave_balances").select("*")
        .eq("employee_id", log.employee_id).eq("year", cy).maybeSingle(),
      supabase.from("leave_requests").select("leave_type, hours, receipt_url")
        .eq("employee_id", log.employee_id).eq("leave_date", log.work_date),
    ]);
    const bal = balRes.data;
    const sickQuota     = bal ? Number(bal.sick_quota)     : 30;
    const personalQuota = bal ? Number(bal.personal_quota) : 3;
    let sickUsed        = bal ? Number(bal.sick_used)      : 0;
    let personalUsed    = bal ? Number(bal.personal_used)  : 0;
    setSickHasDoc((existRes.data || []).some(r => r.leave_type === "sick" && r.receipt_url));
    for (const r of (existRes.data || [])) {
      const d = r.hours ? 0.5 : 1;
      if (r.leave_type === "sick") sickUsed -= d; else personalUsed -= d;
    }
    setEditBal({
      year: cy, hasRow: !!bal, sickQuota, personalQuota,
      sickRemain: sickQuota - sickUsed,
      personalRemain: personalQuota - personalUsed,
    });
  };

  // 🆕 ปุ่มลากดไม่ได้เมื่อโควตาคงเหลือไม่พอ
  const leaveRemainOf = (leaveType) =>
    !editBal ? null : (leaveType === "sick" ? editBal.sickRemain : editBal.personalRemain);
  const presetBlocked = (p) => {
    if (!p.leaveType || !editBal) return false;
    return leaveRemainOf(p.leaveType) < (p.half ? 0.5 : 1);
  };
  const fmtDays = (n) => (Math.round(Number(n) * 100) / 100).toLocaleString("th-TH");

  const saveEdit = async () => {
    if (!editRow) return;
    setSavingEdit(true);
    setEditMsg(null);

    const am_in = to24h(editValues.scan_am_in);
    let am_out = to24h(editValues.scan_am_out);
    const pm_in = to24h(editValues.scan_pm_in);
    let pm_out = to24h(editValues.scan_pm_out);

    const emp = employees.find(e => e.id === editRow.employee_id);
    // โน้ตที่ผู้ใช้เลือก โดยตัดท้าย " + ขาดครึ่งวัน" ออก (กันพิมพ์คำเต็มเองในช่องพิมพ์เอง)
    const noteBase = baseNoteOf(editValues.hr_note);

    // 🚚 ติดส่งสินค้า → มีแค่สแกนเข้าเช้า (ออกไปส่งของ) — กดปุ่มเดียวจบ จ่ายเต็มวัน
    //   คงเวลาเดิมไว้ (ไม่ล้าง) → ยังหักสายเช้าตามสแกนจริง
    const isDeliveryDuty = !!HR_NOTE_PRESETS.find(p => p.deliveryDuty && p.value === noteBase);

    // 🆕 29 ส.ค.69 — วันติดส่งสินค้าที่สแกน 2 ครั้ง (เช้าเข้าร้าน → กลับเข้าร้านตอนเย็น)
    //   เครื่องเรียงสแกนตามลำดับ จึงยัดสแกนที่ 2 ลงช่อง "พักออก" → ช่อง "ออกเย็น" ว่าง
    //   → calcDay ไม่เห็นเวลาเลิกงาน = ไม่ได้ OT ทั้งที่กลับถึงร้าน 19:40 (เคสจ๋า+แป๋ง 28 ส.ค.69)
    //   แก้: ติดส่งสินค้า + มีแค่ 2 จุดของช่องเช้า + สแกนที่ 2 อยู่ช่วงบ่าย (≥ 13:00)
    //        → ย้ายไปช่อง "ออกเย็น" ให้เอง แล้วปล่อยให้ calcDay คิด OT/สายตามกฎปกติ
    //   ⚠️ ไม่แตะเคสที่ HR กรอกครบ 4 จุดเอง และไม่แตะสแกนพักเที่ยงจริง (< 13:00)
    if (isDeliveryDuty && am_out && !pm_in && !pm_out && am_out >= "13:00") {
      pm_out = am_out;
      am_out = "";
    }

    // 🆕 ลา/ขาดทั้งวัน (ลาป่วย/ลากิจ/ขาดงาน/วันหยุด) → ไม่ต้องกรอกเวลา 4 จุด
    const fullDayNote = HR_NOTE_PRESETS.find(p => p.fullDay && p.value === noteBase);
    const isFullDayAbsence = !!fullDayNote;

    // 🆕 ขาดงานครึ่งวัน → มาทำงานจริงครึ่งวัน กรอกเวลาครึ่งที่มา ระบบหักครึ่งค่าแรง + คิดสายครึ่งนั้นให้
    const halfAbsentPreset = HR_NOTE_PRESETS.find(p => p.halfAbsent && p.value === noteBase);
    const isHalfAbsent = !!halfAbsentPreset;

    // 🆕 ลาครึ่งวัน → ทำงานจริงครึ่งวัน กรอกแค่ครึ่งเดียว (เช้า หรือ บ่าย) ก็ครบ ปลด 🟡 ได้
    //   (ระบบจะหักค่าแรงครึ่งวันให้อัตโนมัติตอนคำนวณเงินเดือนใน payrollCalc.js)
    const leavePreset = HR_NOTE_PRESETS.find(p => p.leaveType && p.value === noteBase);
    const isHalfDayLeave = !!(leavePreset && leavePreset.half);
    // 🆕 15 ต.ค.69 ลาครึ่งวันแต่ไม่ได้มาเลย (ไม่กรอกเวลาสักช่อง) = ลาครึ่ง + ขาดครึ่ง
    //   โน้ตที่เก็บจริงจะเป็น "ลากิจครึ่งวัน + ขาดครึ่งวัน" → เงินเดือนนับ 0.5 วัน · ตัดสิทธิ์ลา 0.5
    const storedNote = storedNoteOf(noteBase, { scan_am_in: am_in, scan_am_out: am_out, scan_pm_in: pm_in, scan_pm_out: pm_out });
    const noWorkHalf = isHalfLeaveNoWork(storedNote);

    // 🆕 กันลาเกินสิทธิ์ — ด่านหลังสุด (ปุ่มถูกปิดแล้ว แต่ช่อง "พิมพ์เอง" ยังเขียนคำเดิมได้)
    if (leavePreset && editBal) {
      const need = leavePreset.half ? 0.5 : 1;
      const remain = leaveRemainOf(leavePreset.leaveType);
      if (remain < need) {
        const tName = leavePreset.leaveType === "sick" ? "ลาป่วย" : "ลากิจ";
        setEditMsg({ type: "error", text:
          `❌ โควตา${tName}ไม่พอ — เหลือ ${fmtDays(remain)} วัน แต่ต้องใช้ ${need} วัน · ถ้าไม่มาทำงานให้เลือก “ขาดงาน” แทน` });
        setSavingEdit(false);
        return;
      }
    }

    // 🆕 1 ธ.ค.69 ลาป่วย (เต็ม/ครึ่งวัน) ต้องแนบใบรับรองแพทย์/ใบนัดแพทย์ทุกครั้ง
    //   ใช้ไฟล์เดิมได้เฉพาะตอนแก้วันเดิมโดยไม่เปลี่ยนโน้ต (ถ้าโน้ตเปลี่ยน ใบลาเดิมจะถูกถอนทิ้ง)
    const isSickLeave = leavePreset && leavePreset.leaveType === "sick";
    const keepOldSickDoc = sickHasDoc && (editRow.hr_note || "") === (storedNote || "");
    if (isSickLeave && !sickFile && !keepOldSickDoc) {
      setEditMsg({ type: "error", text:
        "❌ ลาป่วยต้องแนบใบรับรองแพทย์ หรือใบนัดแพทย์ · ถ้ายังไม่มีเอกสาร ให้ลงเป็น “ขาดงาน” ไปก่อน แล้วค่อยกด “ขอแก้ไข” พร้อมแนบเอกสารทีหลัง" });
      setSavingEdit(false);
      return;
    }
    let sickDocPath = null, sickDocKb = null;
    if (isSickLeave && sickFile) {
      const ext = (String(sickFile.name || "").split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
      const path = `leave/${editRow.employee_id}/${editRow.work_date}_sick_${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage.from("receipts").upload(path, sickFile, { upsert: false });
      if (upErr) {
        setEditMsg({ type: "error", text: "❌ อัปโหลดใบรับรองแพทย์ไม่สำเร็จ: " + upErr.message + " — ยังไม่ได้บันทึกอะไร" });
        setSavingEdit(false);
        return;
      }
      sickDocPath = path; sickDocKb = Math.round(sickFile.size / 1024);
    }

    // ล้างเวลา (ไม่มาทำงานเลย) = เฉพาะ ลา/ขาด "ทั้งวัน" เท่านั้น
    //   ⚠️ 10 ส.ค.69: เดิมล้างเวลาของ "ขาดงานครึ่งวัน" ด้วย → เวลาสแกนหาย + สาย=0
    //      ครึ่งที่มาทำงานเลยไม่เคยถูกหักสาย (เคสดรีม 8 ส.ค. ออก 11:46 แทน 12:00)
    const clearTimes = isFullDayAbsence;

    // 🆕 วันครึ่งวันทุกชนิด → คิดสายเฉพาะครึ่งที่มาทำงาน (เช้า 08:00–12:00 · บ่าย 13:00–17:00)
    const isHalfDayAny = isHalfAbsent || isHalfDayLeave;
    // 🆕 ส่ง date (work_date ของแถวนี้) เข้าไป → กฎเสาร์ทำงานตอนกดแก้ด้วย
    const timeArgs = {
      checkIn: am_in || null,
      lunchOut: am_out || null,
      lunchIn: pm_in || null,
      checkOut: pm_out || null,
      empCode: emp?.emp_code || "",
      date: editRow.work_date,
    };
    const { lateMin, otHours } = isHalfDayAny ? calcHalfDay(timeArgs) : calcDay(timeArgs);

    // 🔵 ทำงาน 1 วัน ไม่เอา OT/สาย → HR อนุมัติว่าเป็นวันทำงานปกติ (คงเวลาสแกน แต่ล้าง สาย/OT เป็น 0)
    const isNormalNoOt = !!HR_NOTE_PRESETS.find(p => p.noOt && p.value === noteBase);
    // 🆕 v7.10 ออกระหว่างวัน → ไม่คิด "ออกก่อน 17:00" เป็นสาย (payrollCalc คิดค่าแรงตามชั่วโมงให้แล้ว)
    //   หักเฉพาะ "สายตอนเช้า" จริง (มาหลัง 08:00) เท่านั้น + ล้าง OT
    const isMidLeave = !!editValues.hr_note && /ออกระหว่างวัน/.test(editValues.hr_note);
    const _amInMin = (() => { const m = String(am_in || "").match(/(\d{1,2}):(\d{2})/); return m ? (+m[1] * 60 + +m[2]) : null; })();
    const midLeaveLate = (isMidLeave && _amInMin != null) ? Math.max(0, _amInMin - 480) : 0;
    const amFilled = am_in !== "" && am_out !== "";
    const pmFilled = pm_in !== "" && pm_out !== "";

    const allFilled = amFilled && pmFilled;
    // "ตรวจเสร็จ" ถ้า: กรอกเวลาครบ 4 จุด / ลา-ขาดทั้งวัน / ลาครึ่งวันที่กรอกครึ่งเดียวครบ
    // 🆕 30 ก.ย.69 ออกระหว่างวัน = มีเวลาเข้า + เวลาออก (พักออก หรือ ออกเย็น) ก็ถือว่าตรวจเสร็จ
    const midLeaveDone = isMidLeave && am_in !== "" && (am_out !== "" || pm_out !== "");
    const isDone = allFilled || isFullDayAbsence || isHalfAbsent || (isHalfDayLeave && (amFilled || pmFilled || noWorkHalf)) || isDeliveryDuty || isNormalNoOt || midLeaveDone;

    const { error } = await supabase
      .from("attendance_logs")
      .update({
        // ลา/ขาดทั้งวัน = ไม่มาทำงาน → ล้างเวลา + สาย/OT เป็น 0
        scan_am_in: clearTimes ? null : (am_in || null),
        scan_am_out: clearTimes ? null : (am_out || null),
        scan_pm_in: clearTimes ? null : (pm_in || null),
        scan_pm_out: clearTimes ? null : (pm_out || null),
        late_minutes: clearTimes ? 0 : (isNormalNoOt ? 0 : (isMidLeave ? midLeaveLate : lateMin)),
        ot_hours: clearTimes ? 0 : ((isNormalNoOt || isMidLeave) ? 0 : otHours),
        hr_note: storedNote || null,
        hr_extra_deduct: parseFloat(editValues.hr_extra_deduct) || 0,
        hr_extra_note: editValues.hr_extra_note || null,
        needs_hr_review: isDone ? false : true,
        is_confirmed: isDone ? true : false,
        updated_at: new Date().toISOString(),
        hr_edited_at: new Date().toISOString(),
        hr_edited_by: role || null,
      })
      .eq("id", editRow.id);

    if (error) {
      setEditMsg({ type: "error", text: "❌ " + error.message });
    } else {
      // 🆕 #1.2 ลาป่วย/ลากิจ (เต็ม/ครึ่ง) → บันทึกลงหน้า "การลา" + ตัดสิทธิ์
      let leaveSyncErr = null;
      // 🔑 22 ก.ย.69 โน้ตเปลี่ยน = ต้องถอนใบลาเดิมของวันนั้น + คืนสิทธิ์ก่อนเสมอ
      //   เดิมไม่มีขั้นนี้ → แก้ "ลาป่วย → ขาดงาน" แล้วสิทธิ์ลายังถูกตัดค้างอยู่ ต้องมาแก้หลังบ้านทุกครั้ง
      const noteChanged = (editRow.hr_note || "") !== (storedNote || "");
      if (noteChanged) {
        const { error: revErr } = await supabase.rpc("revert_leave_of_day", {
          p_employee_id: editRow.employee_id,
          p_date: editRow.work_date,
        });
        if (revErr) {
          setEditMsg({ type: "error", text: "⚠️ บันทึกเวลาแล้ว แต่คืนสิทธิ์ลาเดิมไม่สำเร็จ: " + revErr.message + " — อย่าเพิ่งปิด แจ้งผู้ดูแลก่อน" });
          setSavingEdit(false);
          return;
        }
      }
      if (leavePreset && isDone) {
        try {
          // ⚠️ ใช้ปีของ "วันที่ทำงาน" ไม่ใช่ปีปัจจุบัน (ถ้าย้อนแก้ข้ามปีจะเข้าโควตาผิดปี)
          const cy = Number(String(editRow.work_date).slice(0, 4)) || new Date().getFullYear();
          const deductDays = leavePreset.half ? 0.5 : 1.0;
          const usedField = leavePreset.leaveType === "sick" ? "sick_used" : "personal_used";
          const quotaField = leavePreset.leaveType === "sick" ? "sick_quota" : "personal_quota";
          const { data: exist } = await supabase.from("leave_requests")
            .select("id").eq("employee_id", editRow.employee_id)
            .eq("leave_date", editRow.work_date).limit(1);
          if (exist && exist.length > 0 && sickDocPath) {
            // ใบลาวันนี้มีอยู่แล้ว (แก้วันเดิม) → ผูกไฟล์ใหม่เข้าใบเดิม
            const { error: rcErr } = await supabase.from("leave_requests")
              .update({ receipt_url: sickDocPath, receipt_size_kb: sickDocKb }).eq("id", exist[0].id);
            if (rcErr) throw new Error(rcErr.message);
          }
          if (!exist || exist.length === 0) {
            const { data: bal } = await supabase.from("leave_balances")
              .select("*").eq("employee_id", editRow.employee_id).eq("year", cy).maybeSingle();
            const remain = bal ? (Number(bal[quotaField]) - Number(bal[usedField])) : (leavePreset.leaveType === "sick" ? 30 : 3);
            const { error: leaveErr } = await supabase.from("leave_requests").insert({
              employee_id: editRow.employee_id,
              leave_type: leavePreset.leaveType,
              leave_date: editRow.work_date,
              unit: "day",
              hours: leavePreset.half ? 4 : null,
              is_within_quota: remain >= deductDays,
              deduct_amount: 0,
              note: (storedNote || "") + " (จากบันทึกเวลา)",
              receipt_url: sickDocPath,
              receipt_size_kb: sickDocKb,
            });
            // ❗ ห้ามกลืน error เงียบ — เคส 7 ก.ค.69 RLS บล็อกแล้วไม่มีใครรู้ ต้องมาคีย์ซ้ำ
            if (leaveErr) throw new Error(leaveErr.message);
            if (bal) {
              await supabase.from("leave_balances")
                .update({ [usedField]: (Number(bal[usedField]) || 0) + deductDays })
                .eq("employee_id", editRow.employee_id).eq("year", cy);
            } else {
              await supabase.from("leave_balances").insert({
                employee_id: editRow.employee_id, year: cy, start_date: `${cy}-01-01`,
                sick_quota: 30, sick_used: leavePreset.leaveType === "sick" ? deductDays : 0,
                personal_quota: 3, personal_used: leavePreset.leaveType === "personal" ? deductDays : 0,
              });
            }
          }
        } catch (e) {
          console.error("leave sync", e);
          leaveSyncErr = e.message || String(e);
        }
      }
      // ❗ ห้ามกลืน error เงียบ — เคส 7 ก.ค.69 RLS บล็อกแล้วไม่มีใครรู้ ต้องมาคีย์ซ้ำ
      if (leaveSyncErr) {
        setEditMsg({ type: "error", text: '⚠️ บันทึกเวลาแล้ว แต่ลงหน้า "การลา" ไม่สำเร็จ: ' + leaveSyncErr + " — กรุณาไปคีย์ที่หน้าการลาเอง" });
        setSavingEdit(false);
        return;
      }
      const doneText = isFullDayAbsence
        ? ` — ${editValues.hr_note} (ทั้งวัน) ปลด 🟡 แล้ว`
        : isHalfAbsent
        ? ` — ขาดงานครึ่งวัน ปลด 🟡 แล้ว (หักครึ่งค่าแรง${lateMin > 0 ? ` + สาย ${lateMin} น.` : " · ไม่มีสาย"})`
        : (noWorkHalf && isDone)
        ? ` — ${storedNote} ปลด 🟡 แล้ว (ได้ค่าแรงครึ่งวันจากสิทธิ์ลา · อีกครึ่งไม่ได้ค่าแรง · ตัดสิทธิ์ลา 0.5 วัน)`
        : (isHalfDayLeave && isDone)
        ? ` — ${editValues.hr_note} ปลด 🟡 แล้ว (จ่ายเต็มวัน · ลงหน้าการลาแล้ว${lateMin > 0 ? ` · สาย ${lateMin} น.` : ""})`
        : (isDone ? " — ปลด 🟡 แล้ว" : " (ยังไม่ครบ 4 จุด)");
      setEditMsg({ type: "ok", text: "✅ บันทึกแล้ว" + doneText });
      setReviewLogs(prev => prev.filter(l => l.id !== editRow.id || !isDone));
      if (isDone) setTimeout(() => { setEditRow(null); loadReviewLogs(); }, 800);
    }
    setSavingEdit(false);
  };

  const handleFile = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setScanMsg(null);
    setFileName(file.name);
    setSaveResult(null);
    const text = await file.text();
    const { rows, skipped } = parseZKTecoCSV(text, deviceMap);
    // 🆕 v4 รวมเลขเครื่องที่ไม่รู้จัก (เดิมถูกข้ามเงียบๆ) → ขึ้นกล่องเตือนสีแดง
    const uniq = {};
    (skipped || []).forEach((k) => {
      const key = String(k.devUid);
      if (!uniq[key]) uniq[key] = { devUid: key, devName: k.devName || "—", count: 0 };
      uniq[key].count += 1;
    });
    setSkippedRows(Object.values(uniq));
    setProcessed(processAttendance(rows, employees));
  };

  const okCount = processed.filter(r => !r.needs_hr_review).length;
  const reviewCount = processed.filter(r => r.needs_hr_review).length;

  // 🔧 v3 [import guard] กดบันทึก → เช็คก่อนว่าจะทับข้อมูลสำคัญไหม ถ้าใช่เปิด modal
  const handleSave = async () => {
    if (processed.length === 0) return;
    // 🆕 v4 กันบันทึกแถวที่จับคู่พนักงานไม่ได้ (employee_id ว่าง) — บันทึกไปก็ไม่เข้าใคร
    const noEmp = processed.filter((r) => !r.employee_id);
    if (noEmp.length > 0) {
      window.alert(
        `⚠️ มี ${noEmp.length} แถวที่ยังจับคู่พนักงานไม่ได้ (${[...new Set(noEmp.map(r=>r.emp_code))].join(", ")})\n` +
        `กรุณาเพิ่มพนักงานในแท็บพนักงาน / ผูกเลขเครื่องสแกนนิ้วก่อน แล้วเลือกไฟล์ใหม่อีกครั้ง`
      );
      return;
    }
    if (reviewCount > 0) {
      const ok = window.confirm(
        `⚠️ มี ${reviewCount} รายการต้องตรวจ\nบันทึกทั้งหมด ${processed.length} รายการเลยไหม?\n(แก้ภายหลังได้ในแท็บ "แก้ไขย้อนหลัง")`
      );
      if (!ok) return;
    }
    const dates = processed.map(r => r.work_date).sort();
    const df = dates[0], dt = dates[dates.length - 1];
    try {
      const conflicts = await findProtectedConflicts(processed, df, dt);
      if (conflicts.length > 0) {
        setConflictRows(conflicts); // เปิด modal ให้ผู้ใช้เลือก ทับ/เก็บของเดิม
        return;
      }
    } catch (e) {
      // เช็คไม่ได้ก็ไม่บล็อก — บันทึกตามปกติ
      console.error(e);
    }
    doSave(new Set());
  };

  // ทำการบันทึกจริง (skipKeys = รายการสำคัญที่เลือก "เก็บของเดิม")
  const doSave = async (skipKeys) => {
    setConflictRows(null);
    setSaving(true); setSaveResult(null);
    try {
      const dates = processed.map(r => r.work_date).sort();
      const result = await saveAttendanceToSupabase(
        processed, fileName, dates[0], dates[dates.length-1], role, skipKeys
      );
      setSaveResult({ ...result, success: true });
      setProcessed([]); setFileName("");
      loadHistory();
    } catch (err) {
      setSaveResult({ success: false, message: err.message });
    } finally { setSaving(false); }
  };

  const handleDelete = async (importId, name) => {
    if (!window.confirm(`ลบไฟล์ "${name}" และข้อมูลทั้งหมดในนั้นเลยไหม?`)) return;
    try { await deleteImport(importId); setImports(p => p.filter(i => i.id !== importId)); }
    catch (e) { alert("ลบไม่สำเร็จ: " + e.message); }
  };

  const SECTIONS = [
    { id: "upload", label: "📤 อัพโหลด CSV" },
    { id: "review", label: "🟡 แก้ไขย้อนหลัง" },
    { id: "history", label: "📁 คลังไฟล์" },
  ];

  // 🔍 ค้นหา + จัดกลุ่มรายการเวลาตามพนักงาน (เรียงตามชื่อ)
  const reviewQ = reviewQuery.trim().toLowerCase();
  const matchLog = (log) => {
    if (!reviewQ) return true;
    const hay = [log.employees?.nickname, log.employees?.emp_code, log.hr_note, log.work_date]
      .filter(Boolean).join(" ").toLowerCase();
    return hay.includes(reviewQ);
  };
  const reviewGroups = (() => {
    const map = {};
    for (const log of reviewLogs) {
      if (reviewMonth !== "all" && monthKeyOf(log.work_date) !== reviewMonth) continue;
      if (!matchLog(log)) continue;
      const key = log.employee_id || log.employees?.emp_code || "unknown";
      if (!map[key]) map[key] = {
        name: log.employees?.nickname || log.employee_id || "—",
        code: log.employees?.emp_code || "",
        logs: [],
      };
      map[key].logs.push(log);
    }
    return Object.entries(map).sort((a, b) =>
      String(a[1].name).localeCompare(String(b[1].name), "th"));
  })();

  // 📅 คลังไฟล์: รายชื่อเดือนที่มี + รายการที่กรองแล้ว
  const histMonths = Array.from(new Set([currentMonthKey(), ...imports.map(i => monthKeyOf(i.date_from)).filter(Boolean)])).sort().reverse();
  const filteredImports = histMonth === "all" ? imports : imports.filter(i => monthKeyOf(i.date_from) === histMonth);
  // 📅 แก้ไขย้อนหลัง: รายชื่อเดือนที่มี
  const reviewMonths = Array.from(new Set([currentMonthKey(), ...reviewLogs.map(l => monthKeyOf(l.work_date)).filter(Boolean)])).sort().reverse();

  return (
    <div style={s.page}>
      {/* 🆕 22 ก.ย.69 คำขอแก้ไขที่รออนุมัติ — เจ้าของกดอนุมัติได้จากตรงนี้เลย */}
      <EditRequestBar
        role={role}
        refreshKey={reqKey}
        onApplied={() => { loadReviewLogs(); }}
      />
      <div style={s.sectionTabs}>
        {SECTIONS.map(sec => (
          <button key={sec.id}
            onClick={() => { setActiveSection(sec.id); if (sec.id==="review") loadReviewLogs(); }}
            style={{ ...s.secTab, ...(activeSection===sec.id ? s.secTabActive : {}) }}>
            {sec.label}
          </button>
        ))}
      </div>

      {/* ══ UPLOAD ══ */}
      {activeSection === "upload" && (
        <div style={s.section}>
          {/* 🆕 📡 ดึงจากเครื่องสแกน — ข้อมูลเดียวกับ CSV แต่ไม่ต้อง export จาก ZKTime.Net */}
          {(() => {
            const recv = scanSync?.received_at_th ? new Date(scanSync.received_at_th.replace(" ", "T") + "+07:00") : null;
            const ageMin = recv ? Math.round((Date.now() - recv.getTime()) / 60000) : null;
            const stale = ageMin === null || ageMin > 30;
            return (
              <div style={s.scanBox}>
                <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:10 }}>
                  <span style={{ fontSize:22 }}>📡</span>
                  <span style={{ fontSize:14, color:"#065f46", fontWeight:700 }}>ดึงจากเครื่องสแกน</span>
                </div>
                <div style={{ display:"flex", alignItems:"center", gap:8, flexWrap:"wrap" }}>
                  <span style={{ fontSize:13, color:"#374151" }}>วันที่</span>
                  <input type="date" value={scanFrom} max={thTodayISO()}
                    onChange={(e) => { setScanDatesTouched(true); setScanFrom(e.target.value); if (!scanTo || e.target.value > scanTo) setScanTo(e.target.value); }}
                    style={s.scanDate} />
                  <span style={{ fontSize:13, color:"#374151" }}>ถึง</span>
                  <input type="date" value={scanTo} min={scanFrom} max={thTodayISO()}
                    onChange={(e) => { setScanDatesTouched(true); setScanTo(e.target.value); }}
                    style={s.scanDate} />
                  <button onClick={handlePullScanner} disabled={scanLoading}
                    style={{ ...s.scanBtn, opacity: scanLoading ? 0.6 : 1 }}>
                    {scanLoading ? "⏳ กำลังดึง..." : "ดึงข้อมูล"}
                  </button>
                </div>
                <p style={{ margin:"8px 0 0", fontSize:12, color: stale ? "#b45309" : "#047857" }}>
                  {recv
                    ? `ข้อมูลส่งเข้ามาล่าสุด ${dayLabelTH(scanSync.received_at_th.slice(0,10))} ${scanSync.received_at_th.slice(11,16)} น.` +
                      (stale ? " ⚠️ นานกว่า 30 นาที — เครื่องแม่อาจปิดอยู่ เวลาสแกนล่าสุดอาจยังไม่เข้า" : " ✅")
                    : "ยังอ่านสถานะการส่งข้อมูลไม่ได้"}
                  {scanSync?.scanner_error ? ` · ❌ ต่อเครื่องสแกนไม่ได้: ${scanSync.scanner_error}` : ""}
                </p>
                {scanMsg && (
                  <p style={{ margin:"8px 0 0", fontSize:13, whiteSpace:"pre-line", fontWeight:600,
                    color: scanMsg.kind === "error" ? "#991b1b" : "#92400e" }}>
                    {scanMsg.kind === "error" ? "❌ " : "⚠️ "}{scanMsg.text}
                  </p>
                )}
              </div>
            );
          })()}

          {linkMsg && (
            <div style={{ background: linkMsg.error ? "#fef2f2" : "#f0fdf4", border: `1px solid ${linkMsg.error ? "#fca5a5" : "#86efac"}`, borderRadius:10, padding:"10px 12px", marginBottom:12, fontSize:13, color: linkMsg.error ? "#991b1b" : "#166534", lineHeight:1.6 }}>
              {linkMsg.error
                ? <>❌ ผูกเลขเครื่องไม่สำเร็จ: {linkMsg.error}</>
                : <>✓ ผูกเลขเครื่อง <b>{linkMsg.uid}</b> กับ <b>{linkMsg.nickname}</b> แล้ว · ตั้งช่วงวันที่ในกล่อง 📡 เป็น {dayLabelTH(linkMsg.from)} – วันนี้ให้แล้ว → <b>กด "ดึงข้อมูล" เพื่อให้เวลาสแกนของคนนี้เข้ามา</b> แล้วตรวจก่อนบันทึก</>}
              <button onClick={() => setLinkMsg(null)} style={{ marginLeft:8, background:"none", border:"none", cursor:"pointer", color:"#666" }}>×</button>
            </div>
          )}

          {/* 🆕 25ก.ย.69 เลขเครื่องใหม่ที่ยังไม่ผูก — เช็กย้อน 14 วันถึงวันนี้ ไม่ขึ้นกับวันที่เลือกดึง · ค้างจนกว่าจะผูก */}
          {unmappedUids.length > 0 && (
            <div style={{ background:"#fef2f2", border:"1px solid #fca5a5", borderRadius:10, padding:"10px 12px", marginBottom:12 }}>
              <p style={{ margin:"0 0 6px", fontWeight:700, color:"#991b1b", fontSize:14 }}>
                🆕 มีเลขเครื่องสแกนที่ยังไม่ผูกกับพนักงาน {unmappedUids.length} เลข (14 วันล่าสุด)
              </p>
              <ul style={{ margin:"0 0 6px 18px", padding:0, color:"#7f1d1d", fontSize:13 }}>
                {unmappedUids.map((r) => (
                  <li key={r.uid}>
                    เลขเครื่อง <b>{r.uid}</b> · เริ่มสแกน {dayLabelTH(r.first.slice(0,10))} {r.first.slice(11,16)} น.
                    · สแกน {r.days.size} วัน · ล่าสุด {dayLabelTH(r.last.slice(0,10))} {r.last.slice(11,16)} น.
                    <div style={{ display:"flex", gap:6, margin:"4px 0 6px", flexWrap:"wrap" }}>
                      {onAddFromScanner && (
                        <button onClick={() => onAddFromScanner({ uid: r.uid, from: r.first.slice(0,10) })}
                          style={{ background:"#991b1b", color:"#fff", border:"none", borderRadius:6, padding:"4px 10px", cursor:"pointer", fontSize:12, fontWeight:600 }}>
                          ➕ เพิ่มเป็นพนักงานใหม่
                        </button>
                      )}
                      <button onClick={() => { setLinkMsg(null); setLinkPick({ uid: r.uid, from: r.first.slice(0,10), emp: "" }); }}
                        style={{ background:"#fff", color:"#991b1b", border:"1px solid #fca5a5", borderRadius:6, padding:"4px 10px", cursor:"pointer", fontSize:12 }}>
                        🔗 ผูกกับพนักงานที่มีอยู่
                      </button>
                    </div>
                    {linkPick?.uid === r.uid && (
                      <div style={{ display:"flex", gap:6, alignItems:"center", flexWrap:"wrap", background:"#fff", border:"1px solid #fca5a5", borderRadius:8, padding:"6px 8px", marginBottom:6 }}>
                        <select value={linkPick.emp} onChange={(e) => setLinkPick((p) => ({ ...p, emp: e.target.value }))}
                          style={{ height:30, borderRadius:6, border:"1px solid #ddd", fontSize:13 }}>
                          <option value="">— เลือกพนักงาน —</option>
                          {employees.filter((e) => e.is_active !== false).map((e) => <option key={e.id} value={e.id}>{e.emp_code} {e.nickname}</option>)}
                        </select>
                        <span style={{ fontSize:12 }}>เริ่มใช้</span>
                        <input type="date" value={linkPick.from} onChange={(e) => setLinkPick((p) => ({ ...p, from: e.target.value }))}
                          style={{ height:30, borderRadius:6, border:"1px solid #ddd" }} />
                        <button onClick={confirmLink} disabled={!linkPick.emp || linkBusy}
                          style={{ background:"#111", color:"#fff", border:"none", borderRadius:6, padding:"5px 12px", cursor:"pointer", fontSize:12, opacity: (!linkPick.emp || linkBusy) ? 0.5 : 1 }}>
                          {linkBusy ? "กำลังผูก..." : "ยืนยันผูก"}
                        </button>
                        <button onClick={() => setLinkPick(null)} style={{ background:"none", border:"none", cursor:"pointer", fontSize:12, color:"#666" }}>ยกเลิก</button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <p style={{ margin:0, fontSize:12, color:"#7f1d1d", lineHeight:1.6 }}>
                เวลาสแกนของเลขนี้<b>จะไม่ถูกนำเข้า</b>จนกว่าจะผูก → ถ้าเป็นพนักงานใหม่: เพิ่มชื่อในแท็บ 👤 พนักงาน แล้วผูกเลขเครื่องในตาราง device_user_map
                (วันเริ่มใช้ = วันที่เริ่มสแกนข้างบน เผื่อเลขนี้เคยเป็นของคนเก่า) · ผูกแล้วกล่องนี้หายเอง
              </p>
            </div>
          )}

          <label style={s.uploadZone}>
            <input type="file" accept=".csv,.txt" onChange={handleFile} style={{ display:"none" }} />
            <span style={{ fontSize:28 }}>📂</span>
            <span style={{ fontSize:14, color:"#1e40af", fontWeight:600 }}>
              {fileName ? `✅ ${fileName}` : "แตะเพื่อเลือกไฟล์ CSV จาก ZKTime.Net"}
            </span>
          </label>

          {/* 🆕 v4 [device map] เตือนแถวที่ไม่รู้จักเลขเครื่อง — เดิมถูกข้ามทิ้งเงียบๆ */}
          {skippedRows.length > 0 && (
            <div style={{ background:"#fef2f2", border:"1px solid #fca5a5", borderRadius:10, padding:"10px 12px", marginBottom:12 }}>
              <p style={{ margin:"0 0 6px", fontWeight:700, color:"#991b1b", fontSize:14 }}>
                ⚠️ มี {skippedRows.reduce((t,r)=>t+r.count,0)} แถวในไฟล์ที่ยังไม่รู้จัก — ไม่ได้ถูกนำเข้า
              </p>
              <ul style={{ margin:"0 0 6px 18px", padding:0, color:"#7f1d1d", fontSize:13 }}>
                {skippedRows.map((r) => (
                  <li key={r.devUid}>เลขเครื่อง <b>{r.devUid}</b> · ชื่อในเครื่อง “{r.devName}” · {r.count} แถว</li>
                ))}
              </ul>
              <p style={{ margin:0, fontSize:12, color:"#7f1d1d" }}>
                ถ้าเป็นพนักงานใหม่ → เพิ่มชื่อในแท็บ 👤 พนักงาน แล้วผูกเลขเครื่องในตาราง device_user_map
                (ถ้าเป็นคนลาออก/เครื่อง PC ปล่อยผ่านได้)
              </p>
            </div>
          )}

          {processed.length > 0 && (
            <div style={s.summaryBar}>
              <span style={{ ...s.badge, background:"#f0fdf4", color:"#166534" }}>🟢 ครบ {okCount}</span>
              {reviewCount > 0 && <span style={{ ...s.badge, background:"#fffbeb", color:"#92400e" }}>🟡 ต้องตรวจ {reviewCount}</span>}
              <span style={{ ...s.badge, background:"#f1f5f9", color:"#475569" }}>รวม {processed.length}</span>
            </div>
          )}

          {saveResult && (
            <div style={{ ...s.resultBox,
              background: saveResult.success ? "#f0fdf4" : "#fef2f2",
              border: `1px solid ${saveResult.success ? "#86efac":"#fca5a5"}` }}>
              <p style={{ margin:0, fontWeight:600, color: saveResult.success?"#166534":"#991b1b" }}>
                {saveResult.success ? "✅ " : "❌ "}{saveResult.message}
              </p>
            </div>
          )}

          {processed.length > 0 && (
            <>
              <div style={{ overflowX:"auto", marginBottom:12 }}>
                <table style={s.table}>
                  <thead><tr>
                    {["พนักงาน","วันที่","เข้า","พักออก","พักกลับ","ออก","สาย(น.)","OT(ชม.)","สถานะ"].map(h=>(
                      <th key={h} style={s.th}>{h}</th>
                    ))}
                  </tr></thead>
                  <tbody>
                    {processed.map((r,i) => (
                      <tr key={i} style={{ background: r.needs_hr_review?"#fffbeb":"#f0fdf4" }}>
                        <td style={s.td}>{r.nickname}</td>
                        <td style={s.td}>{r.work_date}</td>
                        <td style={s.td}>{r.scan_am_in || "—"}</td>
                        <td style={s.td}>{r.scan_am_out || "—"}</td>
                        <td style={s.td}>{r.scan_pm_in || "—"}</td>
                        <td style={s.td}>{r.scan_pm_out || "—"}</td>
                        <td style={{ ...s.td, color: r.late_minutes>0?"#dc2626":"inherit", fontWeight: r.late_minutes>0?700:400 }}>
                          {r.late_minutes||0}
                        </td>
                        <td style={s.td}>{r.ot_hours||0}</td>
                        <td style={{ ...s.td, fontWeight:600, color: r.needs_hr_review?"#92400e":"#166534" }}>
                          {r.needs_hr_review ? `🟡 ${r.hr_note||"ตรวจ"}` : "🟢"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button onClick={handleSave} disabled={saving}
                style={{ ...s.saveBtn, opacity: saving?0.6:1 }}>
                {saving ? "⏳ กำลังบันทึก..." : `💾 บันทึกลง Supabase (${processed.length} รายการ)`}
              </button>
            </>
          )}
        </div>
      )}

      {/* ══ REVIEW ══ */}
      {activeSection === "review" && (
        <div style={s.section}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
            <div>
              <h3 style={{ margin:0, fontSize:15 }}>📋 รายการเวลาทั้งหมด (จัดกลุ่มตามชื่อ)</h3>
              <p style={{ margin:"4px 0 0", fontSize:12, color:"#64748b" }}>
                กรอกเวลาให้ครบ 4 จุด → ระบบคำนวณสาย/OT ใหม่อัตโนมัติ + ปลด 🟡 · คลิกชื่อเพื่อย่อ/ขยาย
              </p>
            </div>
            <button onClick={loadReviewLogs} style={s.refreshBtn}>🔄 โหลดใหม่</button>
          </div>

          {/* 📅 เลือกเดือน (default = เดือนปัจจุบัน) */}
          <div style={s.monthBar}>
            <span style={s.monthBarLabel}>📅 เดือน</span>
            <select value={reviewMonth} onChange={e => setReviewMonth(e.target.value)} style={s.monthSelect}>
              {reviewMonths.map(mk => (
                <option key={mk} value={mk}>{monthLabelBE(mk)}{mk === currentMonthKey() ? " (เดือนนี้)" : ""}</option>
              ))}
              <option value="all">— แสดงทั้งหมด —</option>
            </select>
            {reviewMonth !== "all" && reviewMonth !== currentMonthKey() && (
              <button onClick={() => setReviewMonth(currentMonthKey())} style={s.monthTodayBtn}>กลับเดือนนี้</button>
            )}
          </div>

          {/* 🔍 ช่องค้นหา */}
          <input type="text" value={reviewQuery}
            onChange={e => setReviewQuery(e.target.value)}
            placeholder="🔍 ค้นหา — ชื่อพนักงาน / หมายเหตุ / วันที่"
            style={s.searchInput} />

          {loadingReview && <p style={{ color:"#6b7280" }}>กำลังโหลด...</p>}
          {!loadingReview && reviewGroups.length === 0 && (
            <p style={{ color:"#9ca3af", textAlign:"center", padding:32 }}>
              {reviewQ ? "ไม่พบรายการที่ค้นหา" : (reviewMonth === "all" ? "🎉 ยังไม่มีรายการเวลา" : `ไม่มีรายการเวลาในเดือน ${monthLabelBE(reviewMonth)}`)}
            </p>
          )}

          {/* จัดกลุ่มตามพนักงาน — หัวชื่อพับได้ */}
          {reviewGroups.map(([empKey, grp]) => {
            const isCol = collapsedEmp[empKey];
            const reviewN = grp.logs.filter(l => l.needs_hr_review).length;
            return (
              <div key={empKey} style={s.empBlock}>
                <div style={s.empHeaderRow}
                  onClick={() => setCollapsedEmp(p => ({ ...p, [empKey]: !isCol }))}>
                  <span style={{ fontWeight:700, fontSize:14 }}>{isCol ? "▶" : "▼"} {grp.name}</span>
                  {grp.code && <span style={{ marginLeft:8, color:"#94a3b8", fontSize:12 }}>{grp.code}</span>}
                  <span style={{ marginLeft:"auto", display:"flex", gap:6, alignItems:"center" }}>
                    {reviewN > 0 && <span style={s.empReviewBadge}>🟡 {reviewN}</span>}
                    <span style={s.empCountBadge}>{grp.logs.length} วัน</span>
                  </span>
                </div>

                {!isCol && grp.logs.map(log => {
                  const locked = !log.needs_hr_review && !!log.hr_edited_at;
                  return (
                    <div key={log.id} style={{ ...s.reviewCard, ...(locked ? s.reviewCardLocked : (log.needs_hr_review ? {} : s.reviewCardClean)) }}>
                      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                        <div>
                          <span style={{ fontWeight:600, fontSize:13, color:"#475569" }}>{log.work_date}</span>
                          {log.hr_note && (
                            <span style={{ marginLeft:8, fontSize:12, color:"#92400e",
                              background:"#fffbeb", padding:"1px 8px", borderRadius:4 }}>
                              {log.hr_note}
                            </span>
                          )}
                        </div>
                        {/* 🆕 22 ก.ย.69 แถวที่ล็อกแล้ว: HR ยื่น "ขอแก้ไข" · เจ้าของปลดล็อกแก้ได้เลย */}
                        {locked ? (
                          <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <span style={s.lockedTag}>✏️ แก้ไขแล้ว 🔒</span>
                            {role === "owner"
                              ? <button onClick={() => openEdit(log)} style={s.unlockBtn}>🔓 แก้เลย</button>
                              : <button onClick={() => setReqRow(log)} style={s.reqBtn}>📨 ขอแก้ไข</button>}
                          </span>
                        ) : (
                          <button onClick={() => openEdit(log)} style={s.editBtn}>✏️ แก้ไข</button>
                        )}
                      </div>
                      <div style={{ display:"flex", gap:16, marginTop:8, fontSize:13 }}>
                        {[["เข้าเช้า", log.scan_am_in], ["พักออก", log.scan_am_out],
                          ["พักกลับ", log.scan_pm_in], ["ออกเย็น", log.scan_pm_out]].map(([label, val]) => (
                          <div key={label}>
                            <span style={{ color:"#94a3b8", fontSize:11 }}>{label}</span>
                            <p style={{ margin:"2px 0 0", fontWeight: val?600:400,
                              color: val?"#1e293b":"#dc2626" }}>{val || "❌ ขาด"}</p>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {/* ══ HISTORY ══ */}
      {activeSection === "history" && (
        <div style={s.section}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
            <h3 style={{ margin:0, fontSize:15 }}>📁 ไฟล์ที่บันทึกไปแล้ว</h3>
            <button onClick={loadHistory} style={s.refreshBtn}>🔄 โหลดใหม่</button>
          </div>

          {/* 📅 เลือกเดือน (default = เดือนปัจจุบัน) */}
          <div style={s.monthBar}>
            <span style={s.monthBarLabel}>📅 เดือน</span>
            <select value={histMonth} onChange={e => setHistMonth(e.target.value)} style={s.monthSelect}>
              {histMonths.map(mk => (
                <option key={mk} value={mk}>{monthLabelBE(mk)}{mk === currentMonthKey() ? " (เดือนนี้)" : ""}</option>
              ))}
              <option value="all">— แสดงทั้งหมด —</option>
            </select>
            {histMonth !== "all" && histMonth !== currentMonthKey() && (
              <button onClick={() => setHistMonth(currentMonthKey())} style={s.monthTodayBtn}>กลับเดือนนี้</button>
            )}
          </div>
          {loadingImports && <p style={{ color:"#6b7280" }}>กำลังโหลด...</p>}
          {!loadingImports && filteredImports.length === 0 && (
            <p style={{ color:"#9ca3af", textAlign:"center", marginTop:32 }}>
              {histMonth === "all" ? "ยังไม่มีไฟล์ที่บันทึก" : `ไม่มีไฟล์ในเดือน ${monthLabelBE(histMonth)}`}
            </p>
          )}
          {filteredImports.map(imp => (
            <div key={imp.id} style={s.importCard}>
              <div style={{ flex:1 }}>
                <p style={{ margin:0, fontWeight:700, fontSize:14 }}>{imp.file_name}</p>
                <p style={{ margin:"2px 0 0", fontSize:12, color:"#6b7280" }}>
                  {imp.date_from} → {imp.date_to} · {imp.total_rows} รายการ ·{" "}
                  {new Date(imp.uploaded_at).toLocaleString("th-TH")}
                </p>
                {imp.has_errors && (
                  <span style={{ fontSize:11, background:"#fffbeb", color:"#92400e",
                    border:"1px solid #fde68a", borderRadius:4, padding:"1px 8px" }}>
                    ⚠️ มีรายการต้องตรวจ
                  </span>
                )}
              </div>
              {role === "owner" && (
                <button onClick={() => handleDelete(imp.id, imp.file_name)} style={s.deleteBtn}>🗑</button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ══ MODAL แก้ไข ══ */}
      {editRow && (
        <div style={s.modalOverlay} onClick={() => setEditRow(null)}>
          <div style={s.modal} onClick={e => e.stopPropagation()}>
            <div style={s.modalHeader}>
              <span style={{ fontWeight:700, color:"#fff" }}>
                ✏️ แก้ไข — {editRow.employees?.nickname} · {editRow.work_date}
              </span>
              <button onClick={() => setEditRow(null)} style={s.closeBtn}>✕</button>
            </div>
            <div style={{ padding:"12px 14px" }}>
              <p style={{ margin:"0 0 8px", fontSize:12, color:"#64748b" }}>
                กรอกเวลาให้ครบ 4 จุด → ระบบคำนวณสาย/OT ใหม่ + ปลด 🟡 อัตโนมัติ
              </p>

              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8, marginBottom:8 }}>
                {[
                  ["scan_am_in", "🕐 เข้าเช้า"],
                  ["scan_am_out", "🍱 พักออก"],
                  ["scan_pm_in", "🍱 พักกลับ"],
                  ["scan_pm_out", "🕔 ออกเย็น"],
                ].map(([key, label]) => (
                  <div key={key}>
                    <label style={{ display:"block", fontSize:12, color:"#64748b",
                      fontWeight:600, marginBottom:2 }}>{label}</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="เช่น 08:00"
                      value={editValues[key]}
                      onChange={e => {
                        let v = e.target.value.replace(/[^0-9:]/g,"");
                        if (v.length === 2 && !v.includes(":")) v = v + ":";
                        if (v.length > 5) v = v.slice(0,5);
                        setEditValues(p => ({ ...p, [key]: v }));
                      }}
                      style={{
                        width:"100%", padding:"7px", boxSizing:"border-box",
                        border:`2px solid ${editValues[key]?.length===5?"#86efac":"#fca5a5"}`,
                        borderRadius:8, fontSize:16, textAlign:"center",
                        letterSpacing:1, fontWeight:700,
                      }}
                    />
                  </div>
                ))}
              </div>

              {/* ── ปุ่ม preset หมายเหตุ HR ── */}
              <div style={{ marginBottom:8 }}>
                <label style={{ display:"block", fontSize:12, color:"#64748b",
                  fontWeight:600, marginBottom:3 }}>หมายเหตุ HR</label>
                <p style={{ margin:"0 0 6px", fontSize:11, color:"#475569",
                  background:"#f8fafc", padding:"4px 8px", borderRadius:6,
                  border:"1px solid #e2e8f0" }}>
                  💡 เลือกปุ่มตามกลุ่ม — สีเดียวกัน = ผลต่อเงินเหมือนกัน
                </p>

                {/* 🆕 โควตาลาคงเหลือ — โควตาไม่พอ = ปิดปุ่มลานั้น */}
                {editBal && (
                  <div style={{ margin:"0 0 6px", fontSize:11, padding:"5px 8px", borderRadius:6,
                    border:`1px solid ${(editBal.sickRemain < 1 || editBal.personalRemain < 1) ? "#fca5a5" : "#bbf7d0"}`,
                    background:(editBal.sickRemain < 1 || editBal.personalRemain < 1) ? "#fef2f2" : "#f0fdf4",
                    color:"#334155" }}>
                    📋 สิทธิ์ลาคงเหลือปี {editBal.year + 543}:{" "}
                    🩺 ลาป่วย <strong>{fmtDays(editBal.sickRemain)}</strong> วัน ·{" "}
                    🧾 ลากิจ <strong>{fmtDays(editBal.personalRemain)}</strong> วัน
                    {(editBal.sickRemain < 1 || editBal.personalRemain < 1) && (
                      <div style={{ marginTop:3, color:"#b91c1c", fontWeight:600 }}>
                        ⚠️ โควตาไม่พอ — ปุ่มลาที่เกินสิทธิ์ถูกปิดไว้ · ถ้าไม่มาทำงานให้ใช้ 🔴 “ขาดงาน” แทน
                      </div>
                    )}
                  </div>
                )}
                {PRESET_GROUPS.map(g => {
                  const items = HR_NOTE_PRESETS.filter(p => p.cat === g.key);
                  if (items.length === 0) return null;
                  const catStyle = {
                    paid:   [s.presetBtnFullDay, s.presetBtnFullDayActive],
                    half:   [s.presetBtnHalf,    s.presetBtnHalfActive],
                    deduct: [s.presetBtnDeduct,  s.presetBtnDeductActive],
                    other:  [s.presetBtnOther,   s.presetBtnOtherActive],
                  }[g.key] || [{}, s.presetBtnActive];
                  const icon = { paid:"🟢 ", half:"🔵 ", deduct:"🔴 ", other:"🟠 " }[g.key] || "";
                  return (
                    <div key={g.key} style={{ marginBottom:6 }}>
                      <div style={{ fontSize:11, fontWeight:700, color:"#334155", marginBottom:3 }}>
                        {g.title}
                        {g.hint && <span style={{ fontWeight:400, color:"#94a3b8" }}> · {g.hint}</span>}
                      </div>
                      <div style={{ display:"grid",
                        gridTemplateColumns:"repeat(auto-fit, minmax(100px, 1fr))", gap:5 }}>
                        {items.map(p => {
                          const isActive = editValues.hr_note === p.value;
                          const blocked = presetBlocked(p);   // 🆕 โควตาไม่พอ → กดไม่ได้
                          return (
                            <button key={p.value}
                              disabled={blocked}
                              title={blocked
                                ? `โควตา${p.leaveType === "sick" ? "ลาป่วย" : "ลากิจ"}ไม่พอ (เหลือ ${fmtDays(leaveRemainOf(p.leaveType))} วัน)`
                                : undefined}
                              onClick={() => { if (blocked) return; setEditValues(prev => ({ ...prev, hr_note: p.value })); }}
                              style={{
                                ...s.presetBtn, textAlign:"center", borderRadius:10,
                                ...catStyle[0],
                                ...(isActive ? catStyle[1] : {}),
                                ...(blocked ? { opacity:0.4, filter:"grayscale(1)", cursor:"not-allowed" } : {}),
                              }}>
                              {blocked ? "🚫 " : (p.deliveryDuty ? "🚚 " : icon)}{p.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
                <input type="text" value={editValues.hr_note}
                  onChange={e => setEditValues(p => ({ ...p, hr_note: e.target.value }))}
                  placeholder="หรือพิมพ์เองได้"
                  style={{ width:"100%", padding:"8px 10px", border:"1.5px solid #e2e8f0",
                    borderRadius:8, fontSize:14, boxSizing:"border-box" }} />
              </div>

              {/* ── 🆕 1 ธ.ค.69 ใบรับรองแพทย์/ใบนัดแพทย์ (บังคับเมื่อเลือกลาป่วย) ── */}
              {HR_NOTE_PRESETS.some(p => p.leaveType === "sick" && p.value === baseNoteOf(editValues.hr_note)) && (
                <div style={{ marginBottom:8, padding:"8px 10px", background: (sickFile || sickHasDoc) ? "#f0fdf4" : "#fef2f2",
                  borderRadius:8, border:`1.5px dashed ${(sickFile || sickHasDoc) ? "#86efac" : "#fca5a5"}` }}>
                  <label style={{ display:"block", fontSize:13, fontWeight:700, color:"#334155", marginBottom:4 }}>
                    🩺 ใบรับรองแพทย์ / ใบนัดแพทย์ <span style={{ color:"#dc2626" }}>(บังคับ)</span>
                  </label>
                  <label style={{ display:"block", fontSize:13, color:"#2563eb", cursor:"pointer", textDecoration:"underline" }}>
                    <input type="file" accept="image/*,application/pdf" style={{ display:"none" }}
                      onChange={e => setSickFile(e.target.files[0] || null)} />
                    {sickFile ? `✅ ${sickFile.name}` : (sickHasDoc ? "✅ แนบไว้แล้ว · แตะเพื่อเปลี่ยนไฟล์" : "📎 แตะเพื่อแนบรูป / PDF")}
                  </label>
                  {!sickFile && !sickHasDoc && (
                    <div style={{ fontSize:11, color:"#991b1b", marginTop:4 }}>
                      ยังไม่มีเอกสาร → ลงเป็น “ขาดงาน” ไปก่อน แล้วกด “ขอแก้ไข” พร้อมแนบทีหลัง
                    </div>
                  )}
                </div>
              )}

              {/* ── ช่องหักเพิ่ม (ออกระหว่างวัน / ลารายชั่วโมง) ── */}
              <div style={{ marginBottom:8, padding:"8px 10px",
                background:"#fafafa", borderRadius:8, border:"1px solid #e2e8f0" }}>
                <label style={{ display:"block", fontSize:12, color:"#64748b",
                  fontWeight:600, marginBottom:2 }}>💸 หักเพิ่ม (บาท)</label>
                <p style={{ margin:"0 0 8px", fontSize:11, color:"#92400e",
                  background:"#fffbeb", padding:"4px 8px", borderRadius:6,
                  border:"1px solid #fde68a" }}>
                  ⚠️ ปกติใส่ 0 — ออกระหว่างวัน ระบบจ่ายตามชั่วโมงให้เองแล้ว
                  (ใส่แค่เวลาเข้า + เวลาออก) · เข้าสาย/ออกก่อน/พักนาน ก็หักอัตโนมัติ ใส่เงินเฉพาะหักพิเศษจริงๆ
                </p>
                <div style={{ display:"flex", gap:8, alignItems:"center" }}>
                  <input
                    type="text" inputMode="decimal"
                    placeholder="0.00"
                    value={editValues.hr_extra_deduct}
                    onChange={e => {
                      const v = e.target.value.replace(/[^0-9.]/g,"");
                      setEditValues(p => ({ ...p, hr_extra_deduct: v }));
                    }}
                    style={{ width:100, padding:"8px 10px", border:"1.5px solid #e2e8f0",
                      borderRadius:8, fontSize:16, textAlign:"right",
                      fontWeight:700, boxSizing:"border-box" }}
                  />
                  <span style={{ fontSize:13, color:"#64748b" }}>บาท</span>
                  <input
                    type="text"
                    placeholder="เหตุผล เช่น ออกระหว่างวัน 55 นาที"
                    value={editValues.hr_extra_note}
                    onChange={e => setEditValues(p => ({ ...p, hr_extra_note: e.target.value }))}
                    style={{ flex:1, padding:"8px 10px", border:"1.5px solid #e2e8f0",
                      borderRadius:8, fontSize:13, boxSizing:"border-box" }}
                  />
                </div>
              </div>

              {editMsg && (
                <div style={{ padding:"8px 12px", borderRadius:8, marginBottom:12,
                  background: editMsg.type==="ok"?"#f0fdf4":"#fef2f2",
                  color: editMsg.type==="ok"?"#166534":"#991b1b",
                  fontWeight:600, fontSize:13 }}>
                  {editMsg.text}
                </div>
              )}

              <div style={{ display:"flex", gap:8, position:"sticky", bottom:0,
                background:"#fff", paddingTop:8, marginTop:4, borderTop:"1px solid #f1f5f9" }}>
                <button onClick={saveEdit} disabled={savingEdit}
                  style={{ flex:1, padding:12, borderRadius:10, border:"none",
                    background:"#2563eb", color:"#fff", fontWeight:700,
                    fontSize:15, cursor:"pointer", opacity:savingEdit?0.6:1 }}>
                  {savingEdit ? "⏳ กำลังบันทึก..." : "💾 บันทึก"}
                </button>
                <button onClick={() => setEditRow(null)}
                  style={{ padding:"12px 20px", borderRadius:10,
                    border:"1.5px solid #e2e8f0", background:"#f8fafc",
                    cursor:"pointer", fontWeight:600 }}>
                  ยกเลิก
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ══ MODAL ขอแก้ไข (HR) ══ */}
      {reqRow && (
        <EditRequestModal
          log={reqRow}
          emp={employees.find(e => e.id === reqRow.employee_id)}
          role={role}
          onClose={() => setReqRow(null)}
          onSent={() => setReqKey(k => k + 1)}
        />
      )}

      {/* ══ MODAL เตือนทับข้อมูลสำคัญ (import guard) ══ */}
      <ImportConflictModal
        rows={conflictRows}
        saving={saving}
        onOverwrite={() => doSave(new Set())}
        onKeep={() => doSave(new Set((conflictRows || []).map(c => c.key)))}
        onCancel={() => setConflictRows(null)}
      />
    </div>
  );
}

const s = {
  page: { maxWidth:1640, margin:"0 auto" },
  sectionTabs: { display:"flex", gap:8, marginBottom:12, flexWrap:"wrap" },
  secTab: { padding:"8px 18px", borderRadius:8, border:"1.5px solid #e2e8f0",
    background:"#fff", cursor:"pointer", fontWeight:600, fontSize:14, color:"#64748b" },
  secTabActive: { background:"#2563eb", color:"#fff", borderColor:"#2563eb" },
  section: { background:"#fff", borderRadius:12, padding:16, boxShadow:"0 1px 4px rgba(0,0,0,0.08)" },
  scanBox: { border:"2px solid #6ee7b7", borderRadius:12, padding:"14px 16px", background:"#ecfdf5", marginBottom:12 },
  scanDate: { padding:"6px 8px", borderRadius:8, border:"1px solid #cbd5e1", fontSize:14 },
  scanBtn: { padding:"8px 18px", borderRadius:8, background:"#059669", color:"#fff", border:"none", fontWeight:700, fontSize:14, cursor:"pointer" },
  uploadZone: { display:"flex", alignItems:"center", gap:12, border:"2px dashed #93c5fd",
    borderRadius:12, padding:"20px 16px", cursor:"pointer", background:"#eff6ff", marginBottom:12 },
  summaryBar: { display:"flex", gap:8, flexWrap:"wrap", marginBottom:12 },
  badge: { padding:"4px 12px", borderRadius:20, fontSize:13, fontWeight:600 },
  resultBox: { padding:12, borderRadius:8, marginBottom:12 },
  table: { width:"100%", borderCollapse:"collapse", fontSize:13 },
  th: { padding:"8px 10px", textAlign:"left", background:"#f8fafc",
    borderBottom:"2px solid #e2e8f0", fontWeight:700, color:"#374151", whiteSpace:"nowrap" },
  td: { padding:"7px 10px", borderBottom:"1px solid #f1f5f9", whiteSpace:"nowrap" },
  saveBtn: { width:"100%", padding:14, borderRadius:10, background:"#2563eb",
    color:"#fff", border:"none", fontSize:16, fontWeight:700, cursor:"pointer" },
  refreshBtn: { padding:"6px 14px", borderRadius:8, border:"1px solid #e2e8f0",
    background:"#f8fafc", cursor:"pointer", fontSize:13 },
  searchInput: { width:"100%", padding:"10px 14px", border:"1.5px solid #e2e8f0", borderRadius:10,
    fontSize:14, boxSizing:"border-box", marginBottom:12, background:"#fff" },
  empBlock: { border:"1px solid #e2e8f0", borderRadius:10, overflow:"hidden", marginBottom:10 },
  empHeaderRow: { display:"flex", alignItems:"center", padding:"10px 12px",
    background:"#f8fafc", cursor:"pointer", borderBottom:"1px solid #eef2f7" },
  empCountBadge: { background:"#eff6ff", color:"#1d4ed8", padding:"2px 10px",
    borderRadius:20, fontSize:12, fontWeight:700 },
  empReviewBadge: { background:"#fffbeb", color:"#92400e", padding:"2px 10px",
    borderRadius:20, fontSize:12, fontWeight:700 },
  reviewCard: { padding:"12px 14px", borderRadius:10,
    border:"1.5px solid #fde68a", background:"#fffbeb", margin:"8px 10px" },
  editBtn: { padding:"6px 14px", borderRadius:8, border:"1.5px solid #e2e8f0",
    background:"#fff", cursor:"pointer", fontWeight:600, fontSize:13 },
  reviewCardLocked: { border:"1.5px solid #bbf7d0", background:"#f0fdf4" }, reviewCardClean: { border:"1.5px solid #e2e8f0", background:"#fff" },
  lockedTag: { padding:"6px 12px", borderRadius:8, background:"#dcfce7",
    color:"#166534", fontWeight:700, fontSize:12, whiteSpace:"nowrap" },
  // 🆕 ปุ่มบนแถวที่ล็อก
  reqBtn: { padding:"6px 12px", borderRadius:8, border:"1.5px solid #fcd34d", background:"#fffbeb",
    color:"#92400e", cursor:"pointer", fontWeight:700, fontSize:12, whiteSpace:"nowrap" },
  unlockBtn: { padding:"6px 12px", borderRadius:8, border:"1.5px solid #bfdbfe", background:"#eff6ff",
    color:"#1d4ed8", cursor:"pointer", fontWeight:700, fontSize:12, whiteSpace:"nowrap" },
  importCard: { display:"flex", alignItems:"flex-start", gap:12,
    padding:"12px 14px", borderRadius:10, border:"1px solid #e2e8f0", marginBottom:8 },
  monthBar:      { display:"flex", alignItems:"center", gap:10, flexWrap:"wrap", background:"#f8fafc", padding:"8px 12px", borderRadius:10, border:"1px solid #e2e8f0", marginBottom:12 },
  monthBarLabel: { fontSize:14, fontWeight:700, color:"#1e3a5f" },
  monthSelect:   { padding:"7px 12px", border:"1.5px solid #cbd5e1", borderRadius:8, fontSize:14, fontWeight:600, color:"#1e3a5f", background:"#fff", cursor:"pointer" },
  monthTodayBtn: { padding:"6px 12px", borderRadius:8, border:"1px solid #bfdbfe", background:"#eff6ff", color:"#1d4ed8", cursor:"pointer", fontWeight:600, fontSize:13 },
  deleteBtn: { background:"#fef2f2", border:"1px solid #fecaca", color:"#dc2626",
    borderRadius:8, padding:"6px 10px", cursor:"pointer", fontSize:16, flexShrink:0 },
  modalOverlay: { position:"fixed", inset:0, background:"rgba(0,0,0,0.45)",
    display:"flex", alignItems:"center", justifyContent:"center", zIndex:1000 },
  modal: { background:"#fff", borderRadius:16, width:440, maxWidth:"92vw",
    maxHeight:"90vh", overflowY:"auto", WebkitOverflowScrolling:"touch",
    boxShadow:"0 20px 60px rgba(0,0,0,0.3)" },
  modalHeader: { display:"flex", justifyContent:"space-between", alignItems:"center",
    padding:"10px 14px", background:"#1e3a5f", borderRadius:"16px 16px 0 0",
    position:"sticky", top:0, zIndex:3 },
  closeBtn: { background:"none", border:"none", color:"#fff", fontSize:20, cursor:"pointer", lineHeight:1 },

  // ── preset buttons ──
  presetBtn: {
    padding:"5px 8px", borderRadius:20, border:"1.5px solid #e2e8f0",
    background:"#f8fafc", cursor:"pointer", fontSize:13, fontWeight:600,
    color:"#475569", transition:"all 0.15s",
  },
  presetBtnActive: {
    background:"#dbeafe", borderColor:"#93c5fd", color:"#1e40af",
  },
  // ── ปุ่มกลุ่ม "ลา/ขาดทั้งวัน" (กดแล้วบันทึกจบ) ──
  presetBtnFullDay: {
    borderColor:"#bbf7d0", color:"#166534", background:"#f0fdf4",
  },
  presetBtnFullDayActive: {
    background:"#16a34a", borderColor:"#16a34a", color:"#fff",
  },
  // ── 🔵 ลาครึ่งวัน ──
  presetBtnHalf: {
    borderColor:"#bfdbfe", color:"#1e40af", background:"#eff6ff",
  },
  presetBtnHalfActive: {
    background:"#2563eb", borderColor:"#2563eb", color:"#fff",
  },
  // ── 🔴 หักเงิน ──
  presetBtnDeduct: {
    borderColor:"#fecaca", color:"#b91c1c", background:"#fef2f2",
  },
  presetBtnDeductActive: {
    background:"#dc2626", borderColor:"#dc2626", color:"#fff",
  },
  // ── 🟠 อื่นๆ ──
  presetBtnOther: {
    borderColor:"#fed7aa", color:"#9a3412", background:"#fff7ed",
  },
  presetBtnOtherActive: {
    background:"#ea580c", borderColor:"#ea580c", color:"#fff",
  },
};
