import { useState, useEffect } from 'react'
import { supabase } from './supabase'
import { ResignSettleBanner, ResignSettleChip, ResignSettleModal, loadResignVouchers, SETTLE_WINDOW_DAYS } from './ResignSettlePanel'
import BankAccountPanel from './BankAccountPanel'

const COLORS = [
  { bg: '#E6F1FB', fg: '#0C447C' },
  { bg: '#EAF3DE', fg: '#27500A' },
  { bg: '#FAEEDA', fg: '#633806' },
  { bg: '#FBEAF0', fg: '#72243E' },
  { bg: '#E1F5EE', fg: '#085041' },
]

const fmtRate = (n) => n ? Number(n).toLocaleString('th-TH') : '-'
const fmtMoney = (n) => Number(n || 0).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const getInitials = (name) => (name || '??').substring(0, 2)
const getColor = (i) => COLORS[i % COLORS.length]

// จำนวนวันในเดือนปัจจุบัน (ใช้คิดค่าแรงวันของพนักงานประจำ = เงินเดือน ÷ วันในเดือน)
// 🆕 ให้ตรงกับ payrollCalc ที่คิด dailyPerm = monthly_salary / daysInMonth
const daysInCurMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate()

// แปลงวันที่ ค.ศ. → แสดง พ.ศ. (เช่น 2026-06-17 → 17/06/2569)
const toBE = (iso) => {
  if (!iso) return '-'
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${Number(y) + 543}`
}


// 🆕 ทดลองงาน: ครบ 120 วัน (นับตามปฏิทินจากวันเริ่มทดลองงาน) แล้วพิจารณาปรับประจำ
const PROBATION_DAYS = 120
// คืน { dayCount, remaining, dueIso } — dayCount นับวันเริ่ม = วันที่ 1 (inclusive)
//   remaining < 0 = เลยกำหนดมาแล้ว, dueIso = วันครบ 120 (วันที่ทำงานครบวันที่ 120)
function trialProgress(startIso) {
  if (!startIso) return null
  const [y, m, d] = String(startIso).slice(0, 10).split('-').map(Number)
  if (!y || !m || !d) return null
  const MS = 86400000
  const start = new Date(y, m - 1, d)                          // parse แบบ local กัน UTC เพี้ยน
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const dayCount = Math.round((today - start) / MS) + 1        // วันเริ่ม = วันที่ 1
  const remaining = PROBATION_DAYS - dayCount
  const due = new Date(start.getTime() + (PROBATION_DAYS - 1) * MS)
  const dueIso = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`
  return { dayCount, remaining, dueIso }
}

// 🆕 25 ก.ย.69 ตำแหน่งงาน (employees.job_roles) → โปรแกรมที่ควรอยู่
//   หลัก "โปรแกรมตรวจ ไม่ทำแทน": ระบบเสนอ HR กดยืนยันเอง · ยังไม่ส่ง = ป้ายส้มค้างไว้
const ROLE_OPTS = [
  { key: 'front', label: 'หน้าร้าน/บริการ' },
  { key: 'sales', label: 'ฝ่ายขาย' },
  { key: 'driver', label: 'คนขับรถ' },
  { key: 'warehouse', label: 'คลังสินค้า' },
]
const ROLE_LABEL = Object.fromEntries(ROLE_OPTS.map(r => [r.key, r.label]))
const PROG_LABEL = { eval_front: 'ประเมินหน้าร้าน', svc100: 'ประเมิน KPI', eval_sales: 'ประเมินฝ่ายขาย' }
const PROG_KEYS = ['eval_front', 'svc100', 'eval_sales']

const EMPTY_FORM = {
  job_roles: [],
  emp_code: '', nickname: '', full_name: '',
  emp_type: 'trial', monthly_salary: '', daily_rate: '',
  position_allowance: '0', pay_schedule: 'saturday',
  default_pay_method: 'transfer', insurance_level: 'none',
  // 🆕 v3 [ค่าสมัคร] ห้ามมีค่าเริ่มต้น — HR ต้องเลือกเองทุกครั้ง (เดิม default 'held' = ระบบข้ามการหัก 100 เงียบๆ)
  app_fee_status: '', trial_start_date: '', permanent_start_date: '',
}

export default function EmployeesPage({ role, scanPrefill, onPrefillUsed, onDeviceLinked, onGoAttendance } = {}) {
  const [employees, setEmployees] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [filterType, setFilterType] = useState('')
  const [filterStatus, setFilterStatus] = useState('active')
  const [modalOpen, setModalOpen] = useState(false)
  const [editId, setEditId] = useState(null)
  const [editIsActive, setEditIsActive] = useState(true)   // 🆕 เก็บสถานะเดิม กันบั๊กปลุกกลับมา
  // 🆕 31 ต.ค. 69 ปรับเงินเดือนพร้อมวันที่มีผล (มีผลวันที่ 1 ของเดือนเท่านั้น · ตาราง salary_changes)
  const [salaryLocked, setSalaryLocked] = useState(false)    // ประจำเดิมที่มีเงินเดือนแล้ว → แก้ผ่านปุ่มปรับเงินเดือนเท่านั้น
  const [salChanges, setSalChanges] = useState([])
  const [salForm, setSalForm] = useState(null)               // { amount, month, note } · null = ปิดกล่อง
  const [salSaving, setSalSaving] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState(null)

  // 🆕 state สำหรับ popup ลาออก
  const [resignModal, setResignModal] = useState(null)   // { emp } | null
  const [resignDate, setResignDate] = useState('')
  const [insBalance, setInsBalance] = useState(null)     // ยอดประกันคงเหลือ (null = กำลังโหลด)
  const [appFeePaid, setAppFeePaid] = useState(false)    // 🆕 ระบบเคยหักค่าสมัครงานในงวดใดงวดหนึ่ง
  const [resignSaving, setResignSaving] = useState(false)

  // 🆕 เชื่อมกับโปรแกรมประเมินพนักงานหน้าร้าน (staff_eval_roster) — ใช้ชุดข้อมูลพนักงานเดียวกัน
  const [evalRoster, setEvalRoster] = useState({})   // { [emp_code]: row }
  const [evalBusy, setEvalBusy] = useState(null)     // emp_code ที่กำลังบันทึก

  // 🆕 สถานะโปรแกรมตามตำแหน่ง (RPC emp_program_status)
  const [progStatus, setProgStatus] = useState({})   // { [emp_id]: row }
  const [progOrphans, setProgOrphans] = useState([])
  const [enrollModal, setEnrollModal] = useState(null) // { emp_id, isNew }
  const [enrollPick, setEnrollPick] = useState({})     // { [prog]: true } ที่ติ๊ก
  const [enrollBusy, setEnrollBusy] = useState(false)

  // 🆕 16ต.ค.69 ใบยืนยันเลขบัญชี (RPC bank_acc_list — เห็นแค่ 4 ตัวท้าย, เฉพาะเจ้าของ/HR)
  const [bankMap, setBankMap] = useState({})    // { employee_id: row }
  const [bankEmp, setBankEmp] = useState(null)
  async function fetchBank() {
    const { data, error } = await supabase.rpc('bank_acc_list')
    if (error || !data) return
    setBankMap(Object.fromEntries(data.map(r => [r.employee_id, r])))
  }

  useEffect(() => { fetchEmployees(); fetchEvalRoster(); fetchProgStatus(); fetchBank() }, [])

  // 🆕 25ก.ย.69 เคลียเงินพนักงานลาออก (payout_vouchers kind='resign')
  const [settleMap, setSettleMap] = useState({})    // { employee_id: voucher|null }
  const [settleEmp, setSettleEmp] = useState(null)
  const resignedRecent = employees.filter(e => !e.is_active && e.resigned_date &&
    (Date.now() - new Date(e.resigned_date).getTime()) / 86400000 <= SETTLE_WINDOW_DAYS)
  const resignedKey = resignedRecent.map(e => e.id).join(',')
  async function fetchSettle() { setSettleMap(await loadResignVouchers(resignedRecent.map(e => e.id), resignedRecent)) }
  useEffect(() => { fetchSettle() }, [resignedKey])

  // 🆕 25ก.ย.69 มาจากกล่องแดงหน้าบันทึกเวลา → เปิดฟอร์มเพิ่มพนักงานพร้อมเลขเครื่อง/วันเริ่มใช้
  const [devLink, setDevLink] = useState(null)       // { uid, from } ของฟอร์มที่เปิดอยู่
  const [linkedNote, setLinkedNote] = useState(null) // { uid, from, nickname } หลังผูกสำเร็จ
  useEffect(() => {
    if (!scanPrefill) return
    openModal()
    setDevLink({ uid: String(scanPrefill.uid), from: scanPrefill.from })
    setForm(f => ({ ...f, trial_start_date: scanPrefill.from || '' }))
    onPrefillUsed && onPrefillUsed()
  }, [scanPrefill])

  async function fetchProgStatus() {
    const { data, error } = await supabase.rpc('emp_program_status')
    if (error || !data) return null
    const map = {}
    for (const r of (data.rows || [])) map[r.emp_id] = r
    setProgStatus(map)
    setProgOrphans(data.orphans || [])
    return map
  }

  const progIssues = (st) => st ? PROG_KEYS.filter(k => st.programs?.[k] === 'missing' || st.programs?.[k] === 'extra') : []

  // เปิดกล่องยืนยัน — ติ๊กให้เฉพาะ "ยังไม่ได้ส่ง" (นำออกต้องติ๊กเอง)
  function openEnroll(empId, map, isNew = false) {
    const st = (map || progStatus)[empId]
    if (!st) return
    const pick = {}
    for (const k of PROG_KEYS) if (st.programs?.[k] === 'missing') pick[k] = true
    setEnrollPick(pick)
    setEnrollModal({ emp_id: empId, isNew })
  }

  async function confirmEnroll() {
    const st = progStatus[enrollModal.emp_id]
    if (!st) return
    const add = PROG_KEYS.filter(k => enrollPick[k] && st.programs[k] === 'missing')
    const del = PROG_KEYS.filter(k => enrollPick[k] && st.programs[k] === 'extra')
    if (del.includes('svc100') && st.door_queue === 'in' &&
        !window.confirm(`นำ ${st.nickname} ออกจากประเมิน KPI จะถอดออกจากคิวเวรเปิดประตูด้วย (ระบบจัดเวรตั้งแต่พรุ่งนี้ใหม่) ยืนยันไหม?`)) return
    setEnrollBusy(true)
    const msgs = []
    if (add.length) {
      const { data, error } = await supabase.rpc('emp_enroll_programs', { p_emp: st.emp_id, p_targets: add })
      if (error || !data?.ok) { setEnrollBusy(false); showToast('ส่งไม่สำเร็จ: ' + (error?.message || data?.error), 'error'); return }
      msgs.push('ส่งเข้า ' + add.map(k => PROG_LABEL[k]).join(', '))
    }
    for (const k of del) {
      const { data, error } = await supabase.rpc('emp_unenroll_program', { p_emp: st.emp_id, p_target: k })
      if (error || !data?.ok) { setEnrollBusy(false); showToast('นำออกไม่สำเร็จ: ' + (error?.message || data?.error), 'error'); return }
      msgs.push('นำออกจาก ' + PROG_LABEL[k] + (data.removed_from_queue ? ' (+คิวเวร)' : ''))
    }
    setEnrollBusy(false)
    setEnrollModal(null)
    if (msgs.length) showToast(`${st.nickname}: ${msgs.join(' · ')} ✓`)
    fetchProgStatus(); fetchEvalRoster()
  }

  // 🆕 ออโต้เติม "ค่าแรงวัน" สำหรับพนักงานประจำ = เงินเดือน ÷ วันในเดือนปัจจุบัน
  //    (พนักงานประจำไม่ต้องกรอกค่าแรงวันเอง — ระบบคำนวณให้จากเงินเดือน)
  //    กันลูป: อัปเดตเฉพาะเมื่อค่าที่คำนวณต่างจากค่าปัจจุบัน
  useEffect(() => {
    if (form.emp_type === 'permanent' && form.monthly_salary) {
      const rate = (Number(form.monthly_salary) / daysInCurMonth).toFixed(2)
      if (form.daily_rate !== rate) setF('daily_rate', rate)
    }
  }, [form.emp_type, form.monthly_salary])

  async function fetchEmployees() {
    setLoading(true)
    const { data, error } = await supabase
      .from('employees')
      .select('*')
      .order('emp_code', { ascending: true })
    if (error) showToast('โหลดข้อมูลไม่ได้: ' + error.message, 'error')
    else setEmployees(data || [])
    setLoading(false)
  }

  // ── 🆕 โปรแกรมประเมินหน้าร้าน: อ่าน/ส่งชื่อ ────────────────────────────────
  async function fetchEvalRoster() {
    const { data, error } = await supabase
      .from('staff_eval_roster')
      .select('id,name,emp_code,active,sort,bonus_eligible')
    if (error) return
    const map = {}
    for (const r of (data || [])) if (r.emp_code) map[r.emp_code] = r
    setEvalRoster(map)
  }

  // ส่งชื่อพนักงานเข้าโปรแกรมประเมินหน้าร้าน (ผูกด้วยรหัสพนักงาน ไม่ผูกด้วยชื่อ)
  async function sendToEval(emp) {
    if (!emp.emp_code) {
      showToast('ต้องใส่รหัสพนักงานก่อน (กดแก้ไข → รหัสพนักงาน)', 'error'); return
    }
    setEvalBusy(emp.emp_code)
    const maxSort = Math.max(0, ...Object.values(evalRoster).map(r => Number(r.sort) || 0))
    const { error } = await supabase.from('staff_eval_roster').insert({
      name: emp.nickname,
      emp_code: emp.emp_code,
      active: true,
      sort: maxSort + 1,
      bonus_eligible: emp.emp_type === 'permanent',   // ทดลองงาน = ร่วมประเมินได้ แต่ยังไม่นับโบนัส
    })
    setEvalBusy(null)
    if (error) showToast('ส่งไม่สำเร็จ: ' + error.message, 'error')
    else {
      showToast(`ส่ง ${emp.nickname} เข้าโปรแกรมประเมินหน้าร้านแล้ว ✓` +
        (emp.emp_type === 'permanent' ? '' : ' (ทดลองงาน — ยังไม่นับโบนัส)'))
      fetchEvalRoster()
    }
  }

  async function setEvalActive(emp, on) {
    if (!on && !window.confirm(`นำ ${emp.nickname} ออกจากโปรแกรมประเมินหน้าร้าน?\n(ประวัติที่ขีดไว้ยังอยู่ครบ กดกลับเข้าใหม่ได้)`)) return
    setEvalBusy(emp.emp_code)
    const { error } = await supabase.from('staff_eval_roster')
      .update({ active: on }).eq('emp_code', emp.emp_code)
    setEvalBusy(null)
    if (error) showToast('บันทึกไม่ได้: ' + error.message, 'error')
    else { showToast(on ? `${emp.nickname} กลับเข้าประเมินแล้ว` : `นำ ${emp.nickname} ออกจากประเมินแล้ว`); fetchEvalRoster() }
  }

  async function toggleEvalBonus(emp) {
    const cur = evalRoster[emp.emp_code]
    if (!cur) return
    const next = !(cur.bonus_eligible !== false)
    setEvalBusy(emp.emp_code)
    const { error } = await supabase.from('staff_eval_roster')
      .update({ bonus_eligible: next }).eq('emp_code', emp.emp_code)
    setEvalBusy(null)
    if (error) showToast('บันทึกไม่ได้: ' + error.message, 'error')
    else { showToast(next ? `${emp.nickname} เริ่มนับโบนัสความกระตือรือร้นแล้ว` : `${emp.nickname} ยังไม่นับโบนัส (ร่วมประเมินได้ตามปกติ)`); fetchEvalRoster() }
  }

  function showToast(msg, type = 'success') {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 3500)
  }

  const filtered = employees.filter(e => {
    const q = search.toLowerCase()
    const matchQ = !q || e.nickname?.toLowerCase().includes(q) ||
      e.full_name?.toLowerCase().includes(q) || e.emp_code?.toLowerCase().includes(q)
    const matchType = !filterType || e.emp_type === filterType
    const matchStatus = filterStatus === 'active' ? e.is_active : filterStatus === 'inactive' ? !e.is_active : true
    return matchQ && matchType && matchStatus
  })

  const stats = {
    total: employees.filter(e => e.is_active).length,
    perm: employees.filter(e => e.is_active && e.emp_type === 'permanent').length,
    trial: employees.filter(e => e.is_active && e.emp_type === 'trial').length,
    eom: employees.filter(e => e.is_active && e.pay_schedule === 'end_of_month').length,
  }

  function openModal(emp = null) {
    if (emp) {
      setEditId(emp.id)
      setEditIsActive(emp.is_active)   // 🆕 จำสถานะเดิมไว้
      setSalaryLocked(emp.emp_type === 'permanent' && !!emp.monthly_salary)
      setSalForm(null)
      loadSalChanges(emp.id)
      setForm({
        job_roles: Array.isArray(emp.job_roles) ? emp.job_roles : [],
        emp_code: emp.emp_code || '',
        nickname: emp.nickname || '',
        full_name: emp.full_name || '',
        emp_type: emp.emp_type || 'trial',
        monthly_salary: emp.monthly_salary || '',
        daily_rate: emp.daily_rate || '',
        position_allowance: emp.position_allowance || '0',
        pay_schedule: emp.pay_schedule || 'saturday',
        default_pay_method: emp.default_pay_method || 'transfer',
        insurance_level: emp.insurance_level || 'none',
        app_fee_status: emp.app_fee_status || '',   // 🆕 v3 ไม่เดาให้ ถ้าว่างต้องเลือกเอง
        trial_start_date: emp.trial_start_date || '',
        permanent_start_date: emp.permanent_start_date || '',
      })
    } else {
      setEditId(null)
      setEditIsActive(true)            // 🆕 เพิ่มใหม่ = active
      setSalaryLocked(false); setSalForm(null); setSalChanges([])
      setForm(EMPTY_FORM)
    }
    setModalOpen(true)
  }

  function closeModal() { setModalOpen(false); setDevLink(null) }

  // ── 🆕 ปรับเงินเดือน ──
  const TH_MONTHS = ['','ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.']
  function monthLabel(d) { const [y, m] = String(d).slice(0, 7).split('-').map(Number); return `1 ${TH_MONTHS[m]} ${y + 543}` }
  function curMonthKey(add = 0) { const n = new Date(); const d = new Date(n.getFullYear(), n.getMonth() + add, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
  async function loadSalChanges(empId) {
    const { data, error } = await supabase.from('salary_changes')
      .select('id, effective_month, old_salary, new_salary, note, status, created_by_role, created_at')
      .eq('employee_id', empId).neq('status', 'cancelled').order('effective_month', { ascending: false })
    setSalChanges(error ? [] : (data || []))
  }
  async function saveSalaryChange() {
    const amt = Number(salForm?.amount)
    if (!amt || amt <= 0) { showToast('ใส่เงินเดือนใหม่ก่อน', 'error'); return }
    if (!salForm.month) { showToast('เลือกเดือนที่มีผล', 'error'); return }
    if (salForm.month < curMonthKey(1)) { showToast('เลือกได้ตั้งแต่เดือนหน้าเป็นต้นไป', 'error'); return }
    const isNow = false
    const msg = `ปรับเงินเดือน ${form.nickname} เป็น ${amt.toLocaleString('th-TH')} บาท\nมีผลตั้งแต่ ${monthLabel(salForm.month + '-01')}` +
      (isNow ? '\n\n⚠️ เป็นเดือนปัจจุบัน — มีผลทันทีทั้งเดือน ต้องกดคำนวณเงินเดือนเดือนนี้ใหม่' : '\n\nระบบจะเปลี่ยนให้เองเมื่อถึงวันที่ 1')
    if (!window.confirm(msg)) return
    setSalSaving(true)
    const { data, error } = await supabase.rpc('salary_change_schedule', {
      p_employee: editId, p_month: salForm.month + '-01', p_salary: amt, p_note: salForm.note || null })
    setSalSaving(false)
    if (error || !data?.ok) { showToast('บันทึกไม่ได้: ' + (error?.message || data?.error), 'error'); return }
    showToast(data.applied ? 'ปรับเงินเดือนแล้ว มีผลเดือนนี้ ✓' : `ตั้งปรับเงินเดือนแล้ว มีผล ${monthLabel(salForm.month + '-01')} ✓`)
    setSalForm(null)
    if (data.applied) {
      setF('monthly_salary', String(amt))
      fetchEmployees()
    }
    loadSalChanges(editId)
  }
  async function cancelSalaryChange(row) {
    if (!window.confirm(`ยกเลิกการปรับเงินเดือนเป็น ${Number(row.new_salary).toLocaleString('th-TH')} (มีผล ${monthLabel(row.effective_month)}) ?`)) return
    const { data, error } = await supabase.rpc('salary_change_cancel', { p_id: row.id })
    if (error || !data?.ok) { showToast('ยกเลิกไม่ได้: ' + (error?.message || data?.error), 'error'); return }
    showToast('ยกเลิกแล้ว ✓')
    loadSalChanges(editId)
  }

  function setF(k, v) { setForm(f => ({ ...f, [k]: v })) }

  async function saveEmployee() {
    if (!form.nickname || !form.full_name) {
      showToast('กรุณากรอก: ชื่อเล่น / ชื่อ-นามสกุล', 'error')
      return
    }
    // 🆕 พนักงานประจำ: ต้องกรอกเงินเดือน (ค่าแรงวันคำนวณให้เอง)
    if (form.emp_type === 'permanent' && !form.monthly_salary) {
      showToast('กรุณากรอกเงินเดือน (พนักงานประจำ)', 'error')
      return
    }
    // พนักงานทดลองงาน: ต้องกรอกค่าแรงวัน
    if (!form.daily_rate) {
      showToast('กรุณากรอกค่าแรงวัน', 'error')
      return
    }
    // 🆕 v3 [ค่าสมัคร] ต้องเลือกก่อนบันทึก (ถ้าข้าม เงิน 100 จะไม่ถูกหักแบบเงียบๆ)
    if (!form.app_fee_status) {
      showToast('เลือกค่าสมัครงาน 100 บ. ด้วยนะคะ', 'error')
      return
    }
    if (!editId && devLink && !form.emp_code) {
      showToast('ใส่รหัสพนักงานด้วย — ระบบบันทึกเวลาจับคู่เลขเครื่องด้วยรหัส', 'error')
      return
    }
    setSaving(true)
    const payload = {
      job_roles: form.job_roles || [],
      emp_code: form.emp_code || null,
      nickname: form.nickname,
      full_name: form.full_name,
      emp_type: form.emp_type,
      monthly_salary: form.emp_type === 'permanent' ? Number(form.monthly_salary) || null : null,
      daily_rate: Number(form.daily_rate),
      position_allowance: Number(form.position_allowance) || 0,
      pay_schedule: form.pay_schedule,
      default_pay_method: form.default_pay_method,
      insurance_level: form.insurance_level,
      app_fee_status: form.app_fee_status,
      trial_start_date: form.trial_start_date || null,
      permanent_start_date: form.emp_type === 'permanent' ? form.permanent_start_date || null : null,
      // 🔧 บั๊กเดิม: เคย hardcode true เสมอ → คนลาออกจะถูกปลุกกลับมา
      //    แก้: ตอนแก้ไข ใช้สถานะเดิม / ตอนเพิ่มใหม่ = true
      is_active: editId ? editIsActive : true,
    }
    // 🆕 เงินเดือนถูกล็อก → ไม่ส่งเงินเดือน/ค่าแรงวันไปทับ (กันค่าเก่าในฟอร์มทับเงินเดือนที่ระบบปรับให้ตอนวันที่ 1)
    if (editId && salaryLocked && form.emp_type === 'permanent') {
      delete payload.monthly_salary
      delete payload.daily_rate
    }
    let error, savedId = editId
    if (editId) {
      ({ error } = await supabase.from('employees').update(payload).eq('id', editId))
    } else {
      let row
      ({ data: row, error } = await supabase.from('employees').insert(payload).select('id').single())
      savedId = row?.id
    }
    setSaving(false)
    if (error) { showToast('บันทึกไม่ได้: ' + error.message, 'error'); return }
    showToast(editId ? 'แก้ไขข้อมูลสำเร็จ ✓' : 'เพิ่มพนักงานสำเร็จ ✓')
    const wasNew = !editId
    // 🆕 ผูกเลขเครื่องสแกน (มาจากกล่องแดงหน้าบันทึกเวลา)
    if (wasNew && devLink && savedId) {
      const { data: lk, error: lkErr } = await supabase.rpc('emp_link_device', { p_emp: savedId, p_uid: devLink.uid, p_from: devLink.from })
      if (lkErr || !lk?.ok) {
        showToast('บันทึกพนักงานแล้ว แต่ผูกเลขเครื่องไม่สำเร็จ: ' + (lkErr?.message || lk?.error), 'error')
      } else {
        const note = { uid: devLink.uid, from: devLink.from, nickname: lk.nickname }
        setLinkedNote(note)
        onDeviceLinked && onDeviceLinked(note)
      }
    }
    closeModal()
    fetchEmployees()
    // 🆕 ตำแหน่งไม่ตรงกับโปรแกรม → เด้งกล่องให้ HR ยืนยันเอง (ระบบไม่ส่งให้เอง)
    const map = await fetchProgStatus()
    if (map && savedId && payload.is_active && progIssues(map[savedId]).length) openEnroll(savedId, map, wasNew)
  }

  // 🆕 เปิด popup ลาออก + โหลดยอดประกันสด
  async function openResign(emp) {
    setResignModal({ emp })
    // default วันลาออก = วันนี้ (รูปแบบ YYYY-MM-DD)
    const today = new Date()
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    setResignDate(iso)
    setInsBalance(null)
    setAppFeePaid(false)
    // 🆕 ระบบหักค่าสมัครงานไปแล้วไหม (สถานะยังเป็น none ได้ เพราะระบบไม่เปลี่ยนเป็น held ให้)
    supabase.from('payroll_records').select('id').eq('employee_id', emp.id).gt('app_fee_deduct', 0).limit(1)
      .then(({ data }) => setAppFeePaid(!!(data && data.length)))
    // โหลดยอดประกันคงเหลือจากวิว v_insurance_balance
    const { data, error } = await supabase
      .from('v_insurance_balance')
      .select('balance')
      .eq('employee_id', emp.id)
      .maybeSingle()
    if (error) {
      setInsBalance(0)   // ดึงไม่ได้ → ถือว่า 0 ไว้ก่อน
    } else {
      setInsBalance(Number(data?.balance || 0))
    }
  }

  function closeResign() {
    setResignModal(null)
    setResignDate('')
    setInsBalance(null)
  }

  // 🆕 ยืนยันลาออก: บันทึก resigned_date + ปิด is_active
  async function confirmResign() {
    if (!resignModal) return
    if (!resignDate) { showToast('กรุณาเลือกวันที่ลาออก', 'error'); return }
    setResignSaving(true)
    const { error } = await supabase
      .from('employees')
      .update({ resigned_date: resignDate, is_active: false })
      .eq('id', resignModal.emp.id)
    setResignSaving(false)
    if (error) { showToast('บันทึกลาออกไม่ได้: ' + error.message, 'error'); return }
    showToast(`บันทึกการลาออก ${resignModal.emp.nickname} (${toBE(resignDate)}) แล้ว ✓ — ขั้นต่อไป: กด 💼 เคลียเงินลาออก`)
    closeResign()
    fetchEmployees()
  }

  // 🆕 กลับมาทำงาน (ล้างวันลาออก)
  async function reactivate(emp) {
    if (!window.confirm(`ให้ ${emp.nickname} กลับมาทำงานใช่ไหม? (จะล้างวันลาออกออก)`)) return
    const { error } = await supabase
      .from('employees')
      .update({ is_active: true, resigned_date: null })
      .eq('id', emp.id)
    if (error) showToast('แก้ไขไม่ได้: ' + error.message, 'error')
    else { showToast(`${emp.nickname} กลับมาทำงานแล้ว`); fetchEmployees() }
  }

  // ── ยอดคืนใน popup ลาออก ──
  const resignEmp = resignModal?.emp
  const appRefund = (resignEmp?.app_fee_status === 'held' || (appFeePaid && resignEmp?.app_fee_status !== 'refunded')) ? 100 : 0
  const totalRefund = (insBalance || 0) + appRefund

  return (
    <div style={{ maxWidth: 1640, margin: '0 auto', padding: '1rem', fontFamily: 'sans-serif', fontSize: 14 }}>

      {/* Toast */}
      {toast && (
        <div style={{
          position: 'fixed', top: 16, right: 16, zIndex: 999,
          background: toast.type === 'error' ? '#FCEBEB' : '#EAF3DE',
          color: toast.type === 'error' ? '#A32D2D' : '#27500A',
          border: `0.5px solid ${toast.type === 'error' ? '#F09595' : '#C0DD97'}`,
          borderRadius: 8, padding: '10px 16px', fontWeight: 500, maxWidth: 360,
        }}>{toast.msg}</div>
      )}

      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 18 }}>ทะเบียนลูกจ้าง KMMH</div>
          <div style={{ color: '#888', fontSize: 12 }}>บจก.กิจมั่งมีโฮม</div>
        </div>
        <button onClick={() => openModal()} style={{
          background: '#111', color: '#fff', border: 'none', borderRadius: 8,
          padding: '8px 16px', cursor: 'pointer', fontWeight: 500, fontSize: 13,
        }}>+ เพิ่มพนักงาน</button>
      </div>

      {/* Stats */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 10, marginBottom: 16 }}>
        {[
          { label: 'พนักงานทั้งหมด', value: stats.total, sub: 'ที่ยังทำงาน' },
          { label: 'พนักงานประจำ', value: stats.perm, sub: 'คน' },
          { label: 'ทดลองงาน', value: stats.trial, sub: 'คน' },
          { label: 'จ่ายสิ้นเดือน', value: stats.eom, sub: 'คน' },
        ].map((s, i) => (
          <div key={i} style={{ background: '#f5f5f3', borderRadius: 8, padding: '10px 14px' }}>
            <div style={{ fontSize: 11, color: '#888' }}>{s.label}</div>
            <div style={{ fontSize: 22, fontWeight: 600 }}>{s.value}</div>
            <div style={{ fontSize: 11, color: '#aaa' }}>{s.sub}</div>
          </div>
        ))}
      </div>

      {/* Toolbar */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <input value={search} onChange={e => setSearch(e.target.value)}
          placeholder="ค้นหาชื่อ / รหัส..."
          style={{ flex: 1, minWidth: 160, height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px' }} />
        <select value={filterType} onChange={e => setFilterType(e.target.value)}
          style={{ height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 8px' }}>
          <option value="">ประเภท: ทั้งหมด</option>
          <option value="permanent">ประจำ</option>
          <option value="trial">ทดลองงาน</option>
        </select>
        <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}
          style={{ height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 8px' }}>
          <option value="">สถานะ: ทั้งหมด</option>
          <option value="active">ยังทำงาน</option>
          <option value="inactive">ลาออกแล้ว</option>
        </select>
      </div>

      <ResignSettleBanner resigned={resignedRecent} settleMap={settleMap} onOpen={setSettleEmp} />

      {linkedNote && (
        <div style={{ background: '#EAF3DE', border: '0.5px solid #C0DD97', borderRadius: 8, padding: '10px 12px', marginBottom: 12, fontSize: 13, color: '#27500A', lineHeight: 1.6, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1 }}>✓ ผูกเลขเครื่อง <b>{linkedNote.uid}</b> กับ <b>{linkedNote.nickname}</b> แล้ว (ตั้งแต่ {toBE(linkedNote.from)}) — ขั้นต่อไป: กลับไปหน้าบันทึกเวลา แล้ว<b>ดึงข้อมูลตั้งแต่ {toBE(linkedNote.from)} ใหม่</b> เพื่อให้เวลาสแกนของคนนี้เข้ามา</span>
          {onGoAttendance && (
            <button onClick={onGoAttendance} style={{ background: '#27500A', color: '#fff', border: 'none', borderRadius: 6, padding: '5px 12px', cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap' }}>⏱ ไปหน้าบันทึกเวลา</button>
          )}
        </div>
      )}

      {/* 🆕 ตรวจรายชื่อโปรแกรมเทียบตำแหน่ง */}
      {(() => {
        const bad = Object.values(progStatus).filter(st => progIssues(st).length)
        if (!bad.length && !progOrphans.length) return null
        return (
          <div style={{ background: '#FBF3E6', border: '0.5px solid #E8C98C', borderRadius: 8, padding: '10px 12px', marginBottom: 12, fontSize: 12, color: '#7A5418', lineHeight: 1.6 }}>
            {bad.length > 0 && (
              <div>
                ⚠️ <b>รายชื่อในโปรแกรมยังไม่ตรงกับตำแหน่ง {bad.length} คน:</b>{' '}
                {bad.map((st, i) => (
                  <span key={st.emp_id}>{i > 0 && ' · '}
                    <button onClick={() => openEnroll(st.emp_id)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: '#7A5418', textDecoration: 'underline', fontSize: 12 }}>{st.nickname}</button>
                  </span>
                ))}
              </div>
            )}
            {progOrphans.length > 0 && (
              <div>
                ℹ️ ชื่อในโปรแกรมที่ไม่ผูกกับพนักงานใน payroll:{' '}
                {progOrphans.map(o => `${o.name} (${PROG_LABEL[o.program]}${o.emp_code ? ' · ' + o.emp_code : ' · ไม่มีรหัส'})`).join(', ')}
              </div>
            )}
          </div>
        )
      })()}

      {/* Table */}
      <div style={{ border: '0.5px solid #e5e5e5', borderRadius: 10, overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ background: '#fafafa' }}>
              {['พนักงาน','ประเภท','ค่าแรงวัน','เงินเดือน','รอบจ่าย','ประกันงาน','สถานะ','ประเมินหน้าร้าน',''].map((h, i) => (
                <th key={i} style={{ textAlign: 'left', padding: '10px 12px', fontWeight: 500, color: '#888', fontSize: 12, borderBottom: '0.5px solid #e5e5e5', whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={9} style={{ textAlign: 'center', padding: 32, color: '#aaa' }}>กำลังโหลด...</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={9} style={{ textAlign: 'center', padding: 32, color: '#aaa' }}>ไม่พบพนักงาน</td></tr>
            ) : filtered.map((e, i) => {
              const col = getColor(i)
              return (
                <tr key={e.id} style={{ borderBottom: '0.5px solid #f0f0f0' }}
                  onMouseEnter={ev => ev.currentTarget.style.background = '#fafafa'}
                  onMouseLeave={ev => ev.currentTarget.style.background = ''}>
                  <td style={{ padding: '10px 12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ width: 32, height: 32, borderRadius: '50%', background: col.bg, color: col.fg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 600, flexShrink: 0 }}>
                        {getInitials(e.nickname)}
                      </div>
                      <div>
                        <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span>{e.nickname} — {e.full_name}</span>
                          {(() => {
                            const b = bankMap[e.id]
                            const done = b?.pay_method && (b.pay_method === 'cash' || b.account_last4)
                            const docsOk = b?.has_passbook && b?.has_signed
                            return (
                              <button onClick={() => setBankEmp(e)} title="หนังสือยืนยันหมายเลขบัญชี: กรอก · ปริ้น · แนบรูป"
                                style={{ background: done ? (docsOk ? '#EAF3DE' : '#E6F1FB') : '#FBF3E6', color: done ? (docsOk ? '#27500A' : '#0C447C') : '#B26A00', border: 'none', borderRadius: 99, padding: '1px 8px', fontSize: 10.5, cursor: 'pointer', fontWeight: 500, whiteSpace: 'nowrap' }}>
                                🏦 {!done ? 'ยังไม่มีบัญชี'
                                  : b.pay_method === 'cash' ? 'เงินสด'
                                  : `•••${b.account_last4}`}
                                {done && !docsOk ? ' · รูปยังไม่ครบ' : ''}
                              </button>
                            )
                          })()}
                        </div>
                        <div style={{ fontSize: 11, color: '#aaa' }}>
                          {e.emp_code || 'ยังไม่มีรหัส'}
                          {!e.is_active && e.resigned_date && (
                            <span style={{ color: '#A32D2D', marginLeft: 6 }}>· ออก {toBE(e.resigned_date)}</span>
                          )}
                        </div>
                        {!e.is_active && e.resigned_date && e.id in settleMap && (
                          <ResignSettleChip emp={e} voucher={settleMap[e.id]} onOpen={setSettleEmp} />
                        )}
                        {/* 🆕 ตำแหน่ง + สถานะโปรแกรม */}
                        {e.is_active && (() => {
                          const st = progStatus[e.id]
                          const roles = Array.isArray(e.job_roles) ? e.job_roles : []
                          const issues = progIssues(st)
                          return (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                              {roles.length === 0 && <span style={{ fontSize: 10.5, color: '#aaa' }}>ยังไม่ระบุตำแหน่ง</span>}
                              {roles.map(r => (
                                <span key={r} style={{ background: '#F1EFE8', color: '#555', padding: '1px 7px', borderRadius: 99, fontSize: 10.5 }}>{ROLE_LABEL[r] || r}</span>
                              ))}
                              {st && issues.map(k => (
                                <button key={k} onClick={() => openEnroll(e.id)}
                                  style={{ background: st.programs[k] === 'missing' ? '#FBF3E6' : '#FCEBEB', color: st.programs[k] === 'missing' ? '#B26A00' : '#A32D2D', border: 'none', padding: '1px 7px', borderRadius: 99, fontSize: 10.5, cursor: 'pointer', fontWeight: 600 }}>
                                  {st.programs[k] === 'missing' ? `ยังไม่ส่ง: ${PROG_LABEL[k]}` : `ตำแหน่งไม่ใช่แล้ว: ${PROG_LABEL[k]}`}
                                </button>
                              ))}
                              {st && st.door_queue === 'not_in' && (
                                <span title="ลำดับคิว HR จัดเองที่หน้าเวรเปิดประตู" style={{ background: '#FBF3E6', color: '#B26A00', padding: '1px 7px', borderRadius: 99, fontSize: 10.5 }}>ยังไม่อยู่ในคิวเวรเปิดประตู</span>
                              )}
                              {st && !st.scanner && (
                                <span style={{ background: '#FBF3E6', color: '#B26A00', padding: '1px 7px', borderRadius: 99, fontSize: 10.5 }}>ยังไม่ผูกเครื่องสแกนนิ้ว</span>
                              )}
                            </div>
                          )
                        })()}
                      </div>
                    </div>
                  </td>
                  <td style={{ padding: '10px 12px' }}>
                    <span style={{ background: e.emp_type === 'permanent' ? '#E6F1FB' : '#FAEEDA', color: e.emp_type === 'permanent' ? '#0C447C' : '#633806', padding: '3px 8px', borderRadius: 99, fontSize: 11, fontWeight: 500 }}>
                      {e.emp_type === 'permanent' ? 'ประจำ' : 'ทดลองงาน'}
                    </span>
                    {e.emp_type === 'trial' && (() => {
                      const p = trialProgress(e.trial_start_date)
                      if (!p) return (
                        <div style={{ fontSize: 10.5, color: '#B26A00', marginTop: 4 }}>ยังไม่ระบุวันเริ่มทดลองงาน</div>
                      )
                      const over = p.remaining <= 0
                      const near = p.remaining > 0 && p.remaining <= 14
                      const col = over ? '#A32D2D' : near ? '#B26A00' : '#777'
                      return (
                        <div style={{ fontSize: 10.5, color: col, marginTop: 4, lineHeight: 1.45, fontWeight: (over || near) ? 600 : 400 }}>
                          {over
                            ? `⚠️ ครบ 120 วันแล้ว (เกิน ${Math.abs(p.remaining)} วัน)`
                            : `ทำงาน ${p.dayCount}/120 วัน · เหลือ ${p.remaining} วัน`}
                          <div style={{ color: '#999', fontWeight: 400 }}>ครบกำหนด {toBE(p.dueIso)}</div>
                        </div>
                      )
                    })()}
                  </td>
                  <td style={{ padding: '10px 12px' }}>{fmtRate(e.daily_rate)} บ.</td>
                  <td style={{ padding: '10px 12px' }}>{e.monthly_salary ? fmtRate(e.monthly_salary) + ' บ.' : '-'}</td>
                  <td style={{ padding: '10px 12px' }}>{e.pay_schedule === 'saturday' ? 'รายเสาร์' : 'สิ้นเดือน'}</td>
                  <td style={{ padding: '10px 12px' }}>{e.insurance_level === 'none' ? '-' : e.insurance_level + ' บ.'}</td>
                  <td style={{ padding: '10px 12px' }}>
                    <span style={{ background: e.is_active ? '#EAF3DE' : '#F1EFE8', color: e.is_active ? '#27500A' : '#444', padding: '3px 8px', borderRadius: 99, fontSize: 11, fontWeight: 500 }}>
                      {e.is_active ? 'ทำงานอยู่' : 'ลาออกแล้ว'}
                    </span>
                  </td>
                  {/* 🆕 โปรแกรมประเมินพนักงานหน้าร้าน */}
                  <td style={{ padding: '10px 12px' }}>
                    {(() => {
                      const ev = e.emp_code ? evalRoster[e.emp_code] : null
                      const busy = evalBusy === e.emp_code
                      if (!ev) return (
                        <button disabled={busy || !e.is_active} onClick={() => sendToEval(e)}
                          title="ส่งชื่อคนนี้เข้าโปรแกรมประเมินความขยันพนักงานหน้าร้าน"
                          style={{ background: 'none', border: '0.5px solid #ddd', borderRadius: 6, padding: '3px 10px', cursor: (busy || !e.is_active) ? 'default' : 'pointer', fontSize: 12, color: e.is_active ? '#0C447C' : '#bbb', whiteSpace: 'nowrap' }}>
                          {busy ? 'กำลังส่ง...' : '➕ ส่งเข้าประเมิน'}
                        </button>
                      )
                      if (!ev.active) return (
                        <button disabled={busy} onClick={() => setEvalActive(e, true)}
                          style={{ background: 'none', border: '0.5px solid #ddd', borderRadius: 6, padding: '3px 10px', cursor: 'pointer', fontSize: 12, color: '#666', whiteSpace: 'nowrap' }}>
                          ปิดอยู่ · เปิดใหม่
                        </button>
                      )
                      const bonus = ev.bonus_eligible !== false
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                          <span style={{ background: '#EAF3DE', color: '#27500A', padding: '3px 8px', borderRadius: 99, fontSize: 11, fontWeight: 500, whiteSpace: 'nowrap' }}>
                            ✓ อยู่ในประเมิน
                          </span>
                          <button disabled={busy} onClick={() => toggleEvalBonus(e)}
                            title="สลับว่านับเงินรางวัลรายเดือนหรือยัง"
                            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 10.5, color: bonus ? '#888' : '#B26A00', textDecoration: 'underline', whiteSpace: 'nowrap' }}>
                            {bonus ? 'นับโบนัส' : '⏳ ยังไม่นับโบนัส'}
                          </button>
                          <button disabled={busy} onClick={() => setEvalActive(e, false)}
                            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 10.5, color: '#A32D2D', whiteSpace: 'nowrap' }}>
                            นำออก
                          </button>
                        </div>
                      )
                    })()}
                  </td>
                  <td style={{ padding: '10px 12px' }}>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button onClick={() => openModal(e)} style={{ background: 'none', border: '0.5px solid #ddd', borderRadius: 6, padding: '3px 10px', cursor: 'pointer', fontSize: 12, color: '#555' }}>แก้ไข</button>
                      {e.is_active ? (
                        <button onClick={() => openResign(e)} style={{ background: 'none', border: '0.5px solid #ddd', borderRadius: 6, padding: '3px 10px', cursor: 'pointer', fontSize: 12, color: '#A32D2D' }}>
                          ลาออก
                        </button>
                      ) : (
                        <button onClick={() => reactivate(e)} style={{ background: 'none', border: '0.5px solid #ddd', borderRadius: 6, padding: '3px 10px', cursor: 'pointer', fontSize: 12, color: '#27500A' }}>
                          กลับมา
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* ═══ Modal แก้ไข/เพิ่ม (เดิม) ═══ */}
      {modalOpen && (
        <div onClick={e => e.target === e.currentTarget && closeModal()} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ background: '#fff', borderRadius: 12, padding: '1.5rem', width: '100%', maxWidth: 520, maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <span style={{ fontWeight: 600, fontSize: 16 }}>{editId ? 'แก้ไขข้อมูลพนักงาน' : 'เพิ่มพนักงานใหม่'}</span>
              <button onClick={closeModal} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#aaa' }}>×</button>
            </div>

            {/* 🆕 มาจากเครื่องสแกน */}
            {!editId && devLink && (
              <div style={{ background: '#EAF1FB', border: '0.5px solid #B9D3F0', borderRadius: 8, padding: '8px 12px', marginBottom: 16, fontSize: 12, color: '#1A4B82', lineHeight: 1.6 }}>
                📡 จากเครื่องสแกน: <b>เลขเครื่อง {devLink.uid}</b> · เริ่มใช้ตั้งแต่{' '}
                <input type="date" value={devLink.from || ''} onChange={e => setDevLink(d => ({ ...d, from: e.target.value }))}
                  style={{ height: 26, borderRadius: 6, border: '0.5px solid #B9D3F0', padding: '0 6px' }} />
                <div>บันทึกแล้วระบบจะผูกเลขเครื่องนี้กับคนนี้ให้ · <b>ต้องใส่รหัสพนักงาน</b></div>
              </div>
            )}

            {/* 🆕 แจ้งเตือนถ้ากำลังแก้คนที่ลาออกแล้ว */}
            {editId && !editIsActive && (
              <div style={{ background: '#FBF3E6', border: '0.5px solid #E8C98C', borderRadius: 8, padding: '8px 12px', marginBottom: 16, fontSize: 12, color: '#7A5418' }}>
                ⚠️ พนักงานคนนี้ลาออกแล้ว — การแก้ไขนี้จะไม่ทำให้กลับมาทำงาน (สถานะคงเดิม)
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              {[
                { label: 'รหัสพนักงาน', key: 'emp_code', placeholder: 'K001', full: false },
                { label: 'ชื่อเล่น *', key: 'nickname', placeholder: 'เช่น จ๋า', full: false },
                { label: 'ชื่อ-นามสกุล *', key: 'full_name', placeholder: 'สมใจ ใจดี', full: true },
              ].map(f => (
                <div key={f.key} style={{ gridColumn: f.full ? '1/-1' : undefined }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>{f.label}</div>
                  <input value={form[f.key]} onChange={e => setF(f.key, e.target.value)} placeholder={f.placeholder}
                    style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
              ))}

              {/* 🆕 ตำแหน่งงาน → ใช้เสนอว่าควรส่งเข้าโปรแกรมไหน */}
              <div style={{ gridColumn: '1/-1' }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>ตำแหน่งงาน (เลือกได้หลายอัน)</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                  {ROLE_OPTS.map(r => (
                    <label key={r.key} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
                      <input type="checkbox" checked={(form.job_roles || []).includes(r.key)}
                        onChange={ev => setF('job_roles', ev.target.checked
                          ? [...(form.job_roles || []), r.key]
                          : (form.job_roles || []).filter(x => x !== r.key))} />
                      {r.label}
                    </label>
                  ))}
                </div>
                <div style={{ fontSize: 10.5, color: '#999', marginTop: 3 }}>บันทึกแล้วระบบจะถามว่าจะส่งเข้าโปรแกรมไหน — ไม่ส่งให้เอง</div>
              </div>

              <div style={{ gridColumn: '1/-1', borderTop: '0.5px solid #eee', paddingTop: 10, fontSize: 11, fontWeight: 600, color: '#aaa', textTransform: 'uppercase', letterSpacing: '0.05em' }}>ประเภทและค่าแรง</div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>ประเภทพนักงาน *</div>
                <select value={form.emp_type} onChange={e => setF('emp_type', e.target.value)}
                  style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 8px' }}>
                  <option value="trial">ทดลองงาน</option>
                  <option value="permanent">ประจำ</option>
                </select>
              </div>

              {form.emp_type === 'permanent' && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>เงินเดือน (บาท) *</div>
                  <input type="number" value={form.monthly_salary} onChange={e => setF('monthly_salary', e.target.value)} placeholder="เช่น 13000"
                    readOnly={salaryLocked}
                    title={salaryLocked ? 'แก้ผ่านปุ่ม "ปรับเงินเดือน" เพื่อใส่วันที่มีผล' : ''}
                    style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px', boxSizing: 'border-box',
                      background: salaryLocked ? '#f2f2f0' : '#fff', color: salaryLocked ? '#666' : '#000' }} />
                  {salaryLocked && !salForm && (
                    <button type="button" onClick={() => setSalForm({ amount: '', month: curMonthKey(1), note: '' })}
                      style={{ marginTop: 6, fontSize: 12, padding: '4px 10px', borderRadius: 8, border: '1px solid #7c3aed', background: '#f5f3ff', color: '#5b21b6', cursor: 'pointer' }}>
                      📅 ปรับเงินเดือน
                    </button>
                  )}
                </div>
              )}

              {form.emp_type === 'permanent' && salaryLocked && (salForm || salChanges.length > 0) && (
                <div style={{ gridColumn: '1/-1', background: '#faf8ff', border: '1px solid #ddd6fe', borderRadius: 10, padding: 12 }}>
                  {salForm && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>เงินเดือนใหม่ (บาท)</div>
                        <input type="number" value={salForm.amount} onChange={e => setSalForm(f => ({ ...f, amount: e.target.value }))} placeholder="เช่น 10000"
                          style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px', boxSizing: 'border-box' }} />
                      </div>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>มีผลตั้งแต่วันที่ 1 ของเดือน</div>
                        <input type="month" value={salForm.month} min={curMonthKey(1)} onChange={e => setSalForm(f => ({ ...f, month: e.target.value }))}
                          style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px', boxSizing: 'border-box' }} />
                      </div>
                      <div style={{ gridColumn: '1/-1' }}>
                        <input type="text" value={salForm.note} onChange={e => setSalForm(f => ({ ...f, note: e.target.value }))} placeholder="หมายเหตุ (ถ้ามี) เช่น ปรับประจำปี"
                          style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px', boxSizing: 'border-box' }} />
                      </div>
                      <div style={{ gridColumn: '1/-1', fontSize: 11.5, color: '#6b21a8', lineHeight: 1.5 }}>
                        {salForm.month ? `มีผล ${monthLabel(salForm.month + '-01')} · ` : ''}ทั้งเดือนนั้นคิดด้วยเงินเดือนใหม่ (ค่าแรงวัน วันอาทิตย์ ประกันสังคม ตามไปด้วย) · เดือนก่อนหน้ายังใช้เงินเดือนเดิม
                      </div>
                      <div style={{ gridColumn: '1/-1', display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                        <button type="button" onClick={() => setSalForm(null)} style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8, border: '0.5px solid #ccc', background: '#fff', cursor: 'pointer' }}>ยกเลิก</button>
                        <button type="button" disabled={salSaving} onClick={saveSalaryChange}
                          style={{ fontSize: 12, padding: '6px 12px', borderRadius: 8, border: 'none', background: '#7c3aed', color: '#fff', cursor: 'pointer', opacity: salSaving ? 0.6 : 1 }}>
                          {salSaving ? 'กำลังบันทึก…' : 'บันทึกการปรับเงินเดือน'}
                        </button>
                      </div>
                    </div>
                  )}
                  {salChanges.length > 0 && (
                    <div style={{ marginTop: salForm ? 12 : 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: '#5b21b6', marginBottom: 6 }}>ประวัติการปรับเงินเดือน</div>
                      {salChanges.map(c => (
                        <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, padding: '4px 0', borderTop: '0.5px solid #ede9fe' }}>
                          <span style={{ minWidth: 92 }}>{monthLabel(c.effective_month)}</span>
                          <span style={{ flex: 1 }}>
                            {c.old_salary != null ? Number(c.old_salary).toLocaleString('th-TH') + ' → ' : ''}<b>{Number(c.new_salary).toLocaleString('th-TH')}</b>
                            {c.note ? <span style={{ color: '#888' }}> · {c.note}</span> : null}
                          </span>
                          {c.status === 'pending'
                            ? <><span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 10, background: '#fef3c7', color: '#92400e' }}>รอถึงวันที่ 1</span>
                                <button type="button" onClick={() => cancelSalaryChange(c)} style={{ fontSize: 11, border: 'none', background: 'none', color: '#b91c1c', cursor: 'pointer' }}>ยกเลิก</button></>
                            : <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 10, background: '#dcfce7', color: '#166534' }}>มีผลแล้ว</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>
                  ค่าแรงวัน (บาท) {form.emp_type === 'permanent' ? '' : '*'}
                </div>
                <input type="number" value={form.daily_rate}
                  onChange={e => setF('daily_rate', e.target.value)}
                  readOnly={form.emp_type === 'permanent'}
                  placeholder="เช่น 400"
                  title={form.emp_type === 'permanent' ? 'คำนวณอัตโนมัติจากเงินเดือน — แก้ไม่ได้' : ''}
                  style={{
                    width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc',
                    padding: '0 10px', boxSizing: 'border-box',
                    background: form.emp_type === 'permanent' ? '#f2f2f0' : '#fff',
                    color: form.emp_type === 'permanent' ? '#666' : '#000',
                  }} />
                {form.emp_type === 'permanent' && (
                  <div style={{ fontSize: 10.5, color: '#999', marginTop: 3, lineHeight: 1.4 }}>
                    คิดจากเงินเดือน ÷ {daysInCurMonth} วัน (เดือนนี้) อัตโนมัติ · ตอนคิดเงินจริงระบบหารตามจำนวนวันของแต่ละเดือน
                  </div>
                )}
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>เงินประจำตำแหน่ง</div>
                <input type="number" value={form.position_allowance} onChange={e => setF('position_allowance', e.target.value)}
                  style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px', boxSizing: 'border-box' }} />
              </div>

              <div style={{ gridColumn: '1/-1', borderTop: '0.5px solid #eee', paddingTop: 10, fontSize: 11, fontWeight: 600, color: '#aaa', textTransform: 'uppercase', letterSpacing: '0.05em' }}>วันที่เริ่มงาน</div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>วันเริ่มทดลองงาน</div>
                <input type="date" value={form.trial_start_date} onChange={e => setF('trial_start_date', e.target.value)}
                  style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px', boxSizing: 'border-box' }} />
                {form.emp_type === 'trial' && form.trial_start_date && (() => {
                  const p = trialProgress(form.trial_start_date)
                  if (!p) return null
                  const over = p.remaining <= 0
                  return (
                    <div style={{ fontSize: 10.5, color: over ? '#A32D2D' : '#0C447C', marginTop: 3, lineHeight: 1.45 }}>
                      {over
                        ? `⚠️ ครบ 120 วันแล้ว (เกิน ${Math.abs(p.remaining)} วัน) — ควรพิจารณาปรับประจำ`
                        : `ทดลองงานมาแล้ว ${p.dayCount} วัน · เหลืออีก ${p.remaining} วันครบ 120 (ครบ ${toBE(p.dueIso)})`}
                    </div>
                  )
                })()}
              </div>

              {form.emp_type === 'permanent' && (
                <div>
                  <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>วันเข้าประจำ</div>
                  <input type="date" value={form.permanent_start_date} onChange={e => setF('permanent_start_date', e.target.value)}
                    style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
              )}

              <div style={{ gridColumn: '1/-1', borderTop: '0.5px solid #eee', paddingTop: 10, fontSize: 11, fontWeight: 600, color: '#aaa', textTransform: 'uppercase', letterSpacing: '0.05em' }}>การจ่ายเงิน</div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>รอบจ่ายเงิน</div>
                <select value={form.pay_schedule} onChange={e => setF('pay_schedule', e.target.value)}
                  style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 8px' }}>
                  <option value="saturday">รายเสาร์</option>
                  <option value="end_of_month">สิ้นเดือน</option>
                </select>
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>ช่องทางรับเงิน</div>
                <select value={form.default_pay_method} onChange={e => setF('default_pay_method', e.target.value)}
                  style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 8px' }}>
                  <option value="transfer">โอนธนาคาร</option>
                  <option value="cash">รับสด</option>
                </select>
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>ประกันงาน</div>
                <select value={form.insurance_level} onChange={e => setF('insurance_level', e.target.value)}
                  style={{ width: '100%', height: 34, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 8px' }}>
                  <option value="none">ไม่มี</option>
                  <option value="200">200 บ./เดือน</option>
                  <option value="500">500 บ./เดือน</option>
                </select>
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>
                  ค่าสมัครงาน 100 บ. <span style={{ color:'#dc2626' }}>*</span>
                </div>
                <select value={form.app_fee_status} onChange={e => setF('app_fee_status', e.target.value)}
                  style={{ width: '100%', height: 34, borderRadius: 8, padding: '0 8px', background:'#fff',
                    border: form.app_fee_status ? '0.5px solid #ccc' : '0.5px solid #f0a5a5' }}>
                  <option value="">— เลือก —</option>
                  <option value="none">ยังไม่ได้เก็บ → ระบบหัก 100 ให้ในงวดเดือนแรก</option>
                  <option value="held">เก็บไว้แล้ว → ไม่หักซ้ำ (คืนให้ตอนลาออก)</option>
                  <option value="refunded">คืนไปแล้ว</option>
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
              <button onClick={closeModal} style={{ height: 36, padding: '0 16px', borderRadius: 8, border: '0.5px solid #ccc', background: 'none', cursor: 'pointer', fontSize: 14 }}>ยกเลิก</button>
              <button onClick={saveEmployee} disabled={saving} style={{ height: 36, padding: '0 20px', borderRadius: 8, border: 'none', background: '#111', color: '#fff', cursor: 'pointer', fontWeight: 500, fontSize: 14, opacity: saving ? 0.6 : 1 }}>
                {saving ? 'กำลังบันทึก...' : editId ? 'บันทึกการแก้ไข' : 'บันทึก'}
              </button>
            </div>
          </div>
        </div>
      )}

      {settleEmp && (
        <ResignSettleModal emp={settleEmp} role={role} onClose={() => setSettleEmp(null)}
          onDone={(m) => { setSettleEmp(null); showToast(m); fetchSettle() }} />
      )}

      {/* 🆕 ใบยืนยันเลขบัญชี */}
      {bankEmp && (
        <BankAccountPanel emp={bankEmp}
          position={(Array.isArray(bankEmp.job_roles) ? bankEmp.job_roles : []).map(r => ROLE_LABEL[r] || r).join(', ')}
          onClose={() => setBankEmp(null)} onSaved={fetchBank} />
      )}

      {/* ═══ 🆕 Modal ส่งเข้าโปรแกรมตามตำแหน่ง ═══ */}
      {enrollModal && progStatus[enrollModal.emp_id] && (() => {
        const st = progStatus[enrollModal.emp_id]
        const rows = PROG_KEYS.filter(k => st.programs[k] !== 'none')
        const nPick = rows.filter(k => enrollPick[k] && st.programs[k] !== 'ok').length
        return (
          <div onClick={ev => ev.target === ev.currentTarget && !enrollBusy && setEnrollModal(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 110 }}>
            <div style={{ background: '#fff', borderRadius: 12, padding: '1.5rem', width: '100%', maxWidth: 460 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontWeight: 600, fontSize: 16 }}>ส่งเข้าโปรแกรมตามตำแหน่ง</span>
                <button onClick={() => setEnrollModal(null)} disabled={enrollBusy} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#aaa' }}>×</button>
              </div>
              <div style={{ background: '#F7F7F5', borderRadius: 8, padding: '10px 14px', marginBottom: 14 }}>
                <div style={{ fontWeight: 600 }}>{st.nickname} <span style={{ color: '#888', fontWeight: 400 }}>· {st.emp_code || 'ไม่มีรหัส'}</span></div>
                <div style={{ fontSize: 12, color: '#666' }}>ตำแหน่ง: {(st.roles || []).map(r => ROLE_LABEL[r] || r).join(', ') || '— ยังไม่ระบุ —'}</div>
              </div>
              {!st.emp_code && (
                <div style={{ background: '#FCEBEB', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 12, color: '#A32D2D' }}>ต้องใส่รหัสพนักงานก่อน (กดแก้ไข → รหัสพนักงาน)</div>
              )}
              {rows.length === 0 && <div style={{ fontSize: 13, color: '#888', marginBottom: 12 }}>ตำแหน่งนี้ไม่มีโปรแกรมที่ต้องส่งชื่อ</div>}
              {rows.map(k => {
                const s = st.programs[k]
                return (
                  <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: '0.5px solid #f0f0f0', fontSize: 13, cursor: s === 'ok' ? 'default' : 'pointer' }}>
                    <input type="checkbox" disabled={s === 'ok' || !st.emp_code} checked={s === 'ok' || !!enrollPick[k]}
                      onChange={ev => setEnrollPick(p => ({ ...p, [k]: ev.target.checked }))} />
                    <span style={{ flex: 1 }}>{s === 'extra' ? 'นำออกจาก ' : ''}{PROG_LABEL[k]}</span>
                    <span style={{ fontSize: 11, color: s === 'ok' ? '#27500A' : s === 'missing' ? '#B26A00' : '#A32D2D' }}>
                      {s === 'ok' ? '✓ อยู่แล้ว' : s === 'missing' ? 'ยังไม่ได้ส่ง' : 'ตำแหน่งไม่ใช่แล้ว (ประวัติไม่หาย)'}
                    </span>
                  </label>
                )
              })}
              {(st.programs.svc100 !== 'none' || st.door_queue === 'in') && (
                <div style={{ fontSize: 12, color: '#555', marginTop: 10, lineHeight: 1.5 }}>
                  🔑 คิวเวรเปิดประตู: {st.door_queue === 'in' ? 'อยู่ในคิวแล้ว' : 'ยังไม่อยู่ — ลำดับคิว HR จัดเองที่หน้าเวรเปิดประตู (ต้องอยู่ในประเมิน KPI ก่อน)'}
                </div>
              )}
              {!st.scanner && (
                <div style={{ fontSize: 12, color: '#B26A00', marginTop: 6 }}>🖐 ยังไม่ผูกเลขเครื่องสแกนนิ้ว — เพิ่มที่ตารางจับคู่เครื่องสแกน</div>
              )}
              {enrollModal.isNew && st.programs.eval_front === 'missing' && (
                <div style={{ fontSize: 11, color: '#888', marginTop: 6 }}>ทดลองงาน = ร่วมประเมินได้ แต่ยังไม่นับโบนัส (ปรับประจำแล้วระบบเปิดให้เอง)</div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
                <button onClick={() => setEnrollModal(null)} disabled={enrollBusy} style={{ height: 36, padding: '0 16px', borderRadius: 8, border: '0.5px solid #ccc', background: 'none', cursor: 'pointer', fontSize: 14 }}>ไว้ทีหลัง</button>
                <button onClick={confirmEnroll} disabled={enrollBusy || nPick === 0 || !st.emp_code} style={{ height: 36, padding: '0 20px', borderRadius: 8, border: 'none', background: '#111', color: '#fff', cursor: 'pointer', fontWeight: 500, fontSize: 14, opacity: (enrollBusy || nPick === 0 || !st.emp_code) ? 0.5 : 1 }}>
                  {enrollBusy ? 'กำลังบันทึก...' : `ยืนยัน (${nPick})`}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ═══ 🆕 Modal ลาออก ═══ */}
      {resignModal && (
        <div onClick={e => e.target === e.currentTarget && closeResign()} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ background: '#fff', borderRadius: 12, padding: '1.5rem', width: '100%', maxWidth: 460 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <span style={{ fontWeight: 600, fontSize: 16 }}>บันทึกการลาออก</span>
              <button onClick={closeResign} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#aaa' }}>×</button>
            </div>

            <div style={{ background: '#F7F7F5', borderRadius: 8, padding: '10px 14px', marginBottom: 16 }}>
              <div style={{ fontWeight: 600, fontSize: 15 }}>{resignEmp?.nickname} — {resignEmp?.full_name}</div>
              <div style={{ fontSize: 12, color: '#888' }}>
                {resignEmp?.emp_code} · {resignEmp?.emp_type === 'permanent' ? 'ประจำ' : 'ทดลองงาน'}
              </div>
            </div>

            {/* วันที่ลาออก */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 500, color: '#666', marginBottom: 4 }}>วันสุดท้ายที่ทำงาน *</div>
              <input type="date" value={resignDate} onChange={e => setResignDate(e.target.value)}
                style={{ width: '100%', height: 36, borderRadius: 8, border: '0.5px solid #ccc', padding: '0 10px', boxSizing: 'border-box' }} />
              {resignDate && (
                <div style={{ fontSize: 11, color: '#888', marginTop: 4 }}>= {toBE(resignDate)} (พ.ศ.)</div>
              )}
            </div>

            {/* สรุปยอดคืน */}
            <div style={{ border: '0.5px solid #e5e5e5', borderRadius: 10, overflow: 'hidden', marginBottom: 16 }}>
              <div style={{ background: '#fafafa', padding: '8px 14px', fontSize: 12, fontWeight: 600, color: '#666' }}>
                ยอดที่ต้องคืนพนักงาน
              </div>
              <div style={{ padding: '4px 14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '0.5px solid #f0f0f0' }}>
                  <span>ประกันงานคงเหลือ</span>
                  <span style={{ fontWeight: 600 }}>
                    {insBalance === null ? 'กำลังโหลด...' : `${fmtMoney(insBalance)} บ.`}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '0.5px solid #f0f0f0' }}>
                  <span>คืนค่าสมัครงาน</span>
                  <span style={{ fontWeight: 600 }}>
                    {appRefund > 0 ? `${fmtMoney(appRefund)} บ.` : '— (ไม่ได้หักไว้)'}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', fontWeight: 700 }}>
                  <span>รวมคืน</span>
                  <span style={{ color: '#085041' }}>
                    {insBalance === null ? '...' : `${fmtMoney(totalRefund)} บ.`}
                  </span>
                </div>
              </div>
            </div>

            {/* คำเตือนเรื่องค่าแรงงวดสุดท้าย */}
            <div style={{ background: '#EAF1FB', border: '0.5px solid #B9D3F0', borderRadius: 8, padding: '10px 12px', marginBottom: 16, fontSize: 12, color: '#1A4B82', lineHeight: 1.6 }}>
              💡 ยอดข้างบนคือ <b>เงินคืนที่ผูกกับการลาออก</b> เท่านั้น<br />
              <b>ค่าแรงงวดสุดท้าย</b> (ตามวันทำงานจริง − สาย − ปกส.) ให้ไปกดคำนวณที่หน้า <b>เงินเดือน</b> เดือนที่ลาออก — ระบบจะรวมเงินคืนข้างบนให้อัตโนมัติ
            </div>

            {insBalance === 0 && resignEmp?.insurance_level !== 'none' && (
              <div style={{ background: '#FBF3E6', border: '0.5px solid #E8C98C', borderRadius: 8, padding: '10px 12px', marginBottom: 16, fontSize: 12, color: '#7A5418', lineHeight: 1.6 }}>
                ⚠️ คนนี้ตั้งหักประกัน {resignEmp.insurance_level} บ./เดือน แต่กระปุกมียอด 0 — อาจยังไม่ได้ใส่ยอดที่หักสะสมมา ตรวจสอบก่อนยืนยัน
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button onClick={closeResign} style={{ height: 36, padding: '0 16px', borderRadius: 8, border: '0.5px solid #ccc', background: 'none', cursor: 'pointer', fontSize: 14 }}>ยกเลิก</button>
              <button onClick={confirmResign} disabled={resignSaving || insBalance === null} style={{ height: 36, padding: '0 20px', borderRadius: 8, border: 'none', background: '#A32D2D', color: '#fff', cursor: 'pointer', fontWeight: 500, fontSize: 14, opacity: (resignSaving || insBalance === null) ? 0.6 : 1 }}>
                {resignSaving ? 'กำลังบันทึก...' : 'ยืนยันลาออก'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
