// src/App.jsx
import { useState, Fragment } from "react";
import LoginPage from "./LoginPage";
import { signOut } from "./supabase";
import AttendancePage from "./AttendancePage";
import EmployeesPage from "./EmployeesPage";
import DeductionsPage from "./DeductionsPage";
import ExtraIncomePage from "./ExtraIncomePage";
import LeavePage from "./LeavePage";
import InsurancePage from "./InsurancePage";
import PayrollPage from "./PayrollPage";
import WeeklyPage from "./WeeklyPage";
import SummaryPage from "./SummaryPage";
import AnnualSummaryPage from "./AnnualSummaryPage";
import SettingsPage from "./SettingsPage";

const TABS = [
  { id: "attendance",  label: "⏱ บันทึกเวลา" },
  { id: "employees",   label: "👥 พนักงาน" },
  { id: "deductions",  label: "📋 รายจ่ายพนักงาน" },
  { id: "extra",       label: "➕ รายได้พิเศษ" },
  { id: "leave",       label: "🏥 การลา" },
  { id: "insurance",   label: "🐷 ประกันงาน" },
  { id: "payroll",     label: "💰 เงินเดือน" },
  { id: "weekly",      label: "💸 รายจ่ายบริษัท" },
  { id: "summary",     label: "📑 สรุป/ปกส" },
  { id: "annual",      label: "📊 สรุปรายปี" },
  { id: "settings",    label: "⚙️ วันหยุด" },
];

// 🆕 26 ธ.ค. 69 เมนูซ้ายมือ (จอกว้าง ≥ 900px) หน้าตาเดียวกับโปรแกรมตรวจรายได้ · ชื่อและลำดับเมนูเหมือนเดิม
//   จอแคบ (มือถือ) ใช้แถบบนแบบเดิม · สลับกันด้วย CSS ใน index.css (.pr-side / .pr-top)
const GROUPS = [
  { name: "งานประจำวัน", ids: ["attendance", "employees", "deductions", "extra", "leave", "insurance"] },
  { name: "จ่ายเงิน",     ids: ["payroll", "weekly"] },
  { name: "สรุป",        ids: ["summary", "annual"] },
  { name: "ตั้งค่า",      ids: ["settings"] },
];
const ICONS = {
  attendance: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></>,
  employees:  <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c1-4 3.5-5.5 6.5-5.5s5.5 1.5 6.5 5.5" /><path d="M15.5 4.8a3.5 3.5 0 0 1 0 6.4M18 14.8c2 .8 3 2.6 3.5 5.2" /></>,
  deductions: <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 8h6M9 12h6M9 16h3" /></>,
  extra:      <><circle cx="12" cy="12" r="8.5" /><path d="M12 8v8M8 12h8" /></>,
  leave:      <><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M8 3v4M16 3v4M9.5 15h5" /></>,
  insurance:  <><path d="M12 3l7.5 3v5.5c0 4.5-3 7.7-7.5 9.5-4.5-1.800-7.5-5-7.5-9.5V6z" /><path d="M9 12l2.2 2.2L15.5 10" /></>,
  payroll:    <><rect x="3" y="6" width="18" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6.5 9.5v5M17.5 9.5v5" /></>,
  weekly:     <><path d="M4 8h14l-3.5-3.5" /><path d="M20 16H6l3.5 3.5" /></>,
  summary:    <><path d="M6 3h9l4 4v14H6z" /><path d="M14.5 3v5H19M9 13h7M9 17h5" /></>,
  annual:     <><path d="M4 20v-5h4v5M10 20v-8h4v8M16 20V9h4v11" /></>,
  settings:   <><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M8 3v4M16 3v4" /><circle cx="12" cy="15" r="1.5" /></>,
};
const Svg = ({ children }) => <svg viewBox="0 0 24 24" aria-hidden="true">{children}</svg>;
const plainLabel = (id) => TABS.find((t) => t.id === id).label.replace(/^\S+\s/, "");   // ตัดอีโมจิหน้าชื่อ (ใช้ไอคอนแทน)
const MINI_KEY = "kmmh-payroll-nav-mini";
function initialMini() {   // จำที่ผู้ใช้เลือก · ยังไม่เคยเลือก: จอไม่กว้าง (แท็บเล็ต) เริ่มแบบย่อ
  try { const v = localStorage.getItem(MINI_KEY); if (v) return v === "1"; } catch { /* เปิดแบบไม่จำค่า */ }
  return window.innerWidth < 1200;
}

export default function App() {
  const [role, setRole] = useState(null);
  const [activeTab, setActiveTab] = useState("attendance");
  // 🆕 25ก.ย.69 เพิ่มพนักงานใหม่จากเลขเครื่องสแกน: บันทึกเวลา → พนักงาน → (ผูกเสร็จ) กลับมาดึงข้อมูลใหม่
  const [scanPrefill, setScanPrefill] = useState(null);   // { uid, from }
  const [scanLinked, setScanLinked] = useState(null);     // { uid, from, nickname }
  const [mini, setMini] = useState(initialMini);
  const toggleMini = () => { const m = !mini; setMini(m); try { localStorage.setItem(MINI_KEY, m ? "1" : "0"); } catch { /* ไม่จำก็ใช้ได้ */ } };
  // ออก = ทิ้ง session ด้วย ไม่งั้นคนถัดไปที่เข้าเครื่องนี้ได้สิทธิ์ของคนเก่าค้างอยู่
  const logout = async () => { await signOut(); setRole(null); };
  if (!role) return <LoginPage onLogin={(r) => setRole(r)} />;
  return (
    <div className="pr-shell">
      <aside className={mini ? "pr-side pr-mini" : "pr-side"}>
        <div className="pr-brand"><span className="pr-logo">ก</span><span className="pr-txt"><b>เงินเดือน</b><small>กิจมั่งมีโฮม</small></span></div>
        <nav className="pr-nav" aria-label="เมนูหลัก">
          {GROUPS.map((g) => (
            <Fragment key={g.name}>
              <div className="pr-gt">{g.name}</div>
              {g.ids.map((id) => (
                <button key={id} type="button" className={activeTab === id ? "pr-it on" : "pr-it"} title={plainLabel(id)} aria-label={plainLabel(id)}
                  aria-current={activeTab === id ? "page" : undefined} onClick={() => setActiveTab(id)}>
                  <Svg>{ICONS[id]}</Svg><span className="pr-txt">{plainLabel(id)}</span>
                </button>
              ))}
            </Fragment>
          ))}
        </nav>
        <div className="pr-who">
          <span className="pr-txt">{role === "owner" ? "👑 เจ้าของ" : "🧑‍💼 HR"}</span>
          <button type="button" className="pr-out" onClick={logout} title="ออกจากระบบ" aria-label="ออกจากระบบ">
            <Svg><path d="M14 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4" /><path d="M10 8l-4 4 4 4M6 12h9" /></Svg><span className="pr-txt">ออก</span></button>
          <button type="button" className="pr-tog" onClick={toggleMini} title={mini ? "กางเมนู" : "ย่อเมนู"} aria-label={mini ? "กางเมนู" : "ย่อเมนู"}><Svg><path d="M15 6l-6 6 6 6" /></Svg></button>
        </div>
      </aside>
      <div style={styles.app}>
      <header className="pr-top" style={styles.header}>
        <span style={styles.headerTitle}>KMMH Payroll</span>
        <div style={styles.roleTag}>
          {role === "owner" ? "👑 เจ้าของ" : "🧑‍💼 HR"}
        </div>
        <button onClick={logout} style={styles.logoutBtn}>🔒 ออก</button>
      </header>
      <nav className="pr-top" style={styles.tabBar}>
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setActiveTab(t.id)}
            style={{ ...styles.tabBtn, ...(activeTab === t.id ? styles.tabBtnActive : {}) }}>
            {t.label}
          </button>
        ))}
      </nav>
      <main style={styles.main}>
        {activeTab === "attendance"  && <AttendancePage role={role}
          linkedHint={scanLinked} onHintDone={() => setScanLinked(null)}
          onAddFromScanner={(d) => { setScanPrefill(d); setActiveTab("employees"); }} />}
        {activeTab === "employees"   && <EmployeesPage role={role}
          scanPrefill={scanPrefill} onPrefillUsed={() => setScanPrefill(null)}
          onDeviceLinked={(d) => setScanLinked(d)}
          onGoAttendance={() => setActiveTab("attendance")} />}
        {activeTab === "deductions"  && <DeductionsPage role={role} />}
        {activeTab === "extra"       && <ExtraIncomePage role={role} />}
        {activeTab === "leave"       && <LeavePage role={role} />}
        {activeTab === "insurance"   && <InsurancePage role={role} />}
        {activeTab === "payroll"     && <PayrollPage role={role} />}
        {activeTab === "weekly"      && <WeeklyPage role={role} />}
        {activeTab === "summary"     && <SummaryPage role={role} />}
        {activeTab === "annual"      && <AnnualSummaryPage role={role} />}
        {activeTab === "settings"    && <SettingsPage role={role} />}
      </main>
      </div>
    </div>
  );
}

const styles = {
  app: { minHeight:"100vh", display:"flex", flexDirection:"column", flex:1, minWidth:0,
    background:"#f0f4f8", fontFamily:"'Sarabun', sans-serif" },
  header: { background:"#1e3a5f", color:"#fff", padding:"0.75rem 1rem",
    alignItems:"center", gap:"0.75rem" },
  headerTitle: { fontWeight:700, fontSize:18, flex:1 },
  roleTag: { background:"rgba(255,255,255,0.15)", borderRadius:20,
    padding:"2px 10px", fontSize:13 },
  logoutBtn: { background:"rgba(255,255,255,0.1)", border:"1px solid rgba(255,255,255,0.3)",
    color:"#fff", borderRadius:8, padding:"4px 10px", cursor:"pointer", fontSize:13 },
  tabBar: { background:"#fff", borderBottom:"2px solid #e2e8f0",
    padding:"0 1rem", overflowX:"auto" },
  tabBtn: { padding:"0.75rem 1rem", border:"none", background:"none",
    color:"#64748b", fontSize:13, fontWeight:600, cursor:"pointer",
    borderBottom:"3px solid transparent", marginBottom:-2,
    transition:"all 0.15s", whiteSpace:"nowrap" },
  tabBtnActive: { color:"#2563eb", borderBottom:"3px solid #2563eb" },
  main: { flex:1, minWidth:0, padding:"1rem" },
};
