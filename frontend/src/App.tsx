import { lazy, Suspense, useEffect } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { homeFor } from './access'
import { AuthProvider, useAuth } from './auth'
import { AskHost } from './components/AskHost'
import { Layout } from './components/Layout'
import { ChooseSecret } from './pages/ChooseSecret'
import { Login } from './pages/Login'
import type { User } from './types'

/** Pages still to be fetched, in the order they are listed below. */
const waiting: Array<() => Promise<unknown>> = []

function LoadFailed() {
  return (
    <p className="loading">
      This page could not be opened. Check the internet connection, then{' '}
      <button type="button" className="link" onClick={() => window.location.reload()}>try again</button>.
    </p>
  )
}

/**
 * A page that is fetched the first time it is opened instead of with the sign-in screen,
 * so the first screen does not wait for every other screen in the hospital.
 */
function page<M extends Record<K, ComponentType>, K extends string>(load: () => Promise<M>, name: K) {
  waiting.push(load)
  return lazy(() =>
    load().then(
      (m) => ({ default: m[name] as ComponentType }),
      () => {
        // After a new release the old file names are gone: loading the page afresh picks up the new ones.
        const last = Number(sessionStorage.getItem('hms_reloaded') ?? 0)
        if (navigator.onLine && Date.now() - last > 60_000) {
          sessionStorage.setItem('hms_reloaded', String(Date.now()))
          window.location.reload()
          return new Promise<never>(() => {})
        }
        return { default: LoadFailed }
      },
    ),
  )
}

const BillPrint = page(() => import('./pages/BillPrint'), 'BillPrint')
const DayBillsPrint = page(() => import('./pages/DayBillsPrint'), 'DayBillsPrint')
const DoctorConsults = page(() => import('./pages/DoctorConsults'), 'DoctorConsults')
const DoctorResults = page(() => import('./pages/DoctorResults'), 'DoctorResults')
const DoctorLibrary = page(() => import('./pages/DoctorLibrary'), 'DoctorLibrary')
const DoctorQueue = page(() => import('./pages/DoctorQueue'), 'DoctorQueue')
const Calendar = page(() => import('./pages/Calendar'), 'Calendar')
const FrontDesk = page(() => import('./pages/FrontDesk'), 'FrontDesk')
const Account = page(() => import('./pages/Account'), 'Account')
const Admin = page(() => import('./pages/Admin'), 'Admin')
const AllBills = page(() => import('./pages/AllBills'), 'AllBills')
const Expenses = page(() => import('./pages/Expenses'), 'Expenses')
const Todo = page(() => import('./pages/Todo'), 'Todo')
const MedicalReps = page(() => import('./pages/MedicalReps'), 'MedicalReps')
const RepReferencePrint = page(() => import('./pages/RepReferencePrint'), 'RepReferencePrint')
const FormPrint = page(() => import('./pages/FormPrint'), 'FormPrint')
const Ipd = page(() => import('./pages/ipd/Ipd'), 'Ipd')
const IpdCase = page(() => import('./pages/ipd/IpdCase'), 'IpdCase')
const IpdChartPrint = page(() => import('./pages/ipd/IpdChartPrint'), 'IpdChartPrint')
const IpdPrint = page(() => import('./pages/ipd/IpdPrint'), 'IpdPrint')
const IpdBillsPrint = page(() => import('./pages/ipd/IpdBillsPrint'), 'IpdBillsPrint')
const IpdReceiptPrint = page(() => import('./pages/ipd/IpdReceiptPrint'), 'IpdReceiptPrint')
const IpdReports = page(() => import('./pages/ipd/IpdReports'), 'IpdReports')
const IpdSummaryPrint = page(() => import('./pages/ipd/IpdSummaryPrint'), 'IpdSummaryPrint')
const IpdAdmissionPagesPrint = page(() => import('./pages/ipd/AdmissionPagesPrint'), 'IpdAdmissionPagesPrint')
const IpdBookletPrint = page(() => import('./pages/ipd/IpdBookletPrint'), 'IpdBookletPrint')
const IpdSetup = page(() => import('./pages/ipd/IpdSetup'), 'IpdSetup')
const Lab = page(() => import('./pages/Lab'), 'Lab')
const LabReportPrint = page(() => import('./pages/LabReportPrint'), 'LabReportPrint')
const LabByDatePrint = page(() => import('./pages/LabByDatePrint'), 'LabByDatePrint')
const LabLabels = page(() => import('./pages/LabLabels'), 'LabLabels')
const LabPackages = page(() => import('./pages/LabPackages'), 'LabPackages')
const LabSettings = page(() => import('./pages/LabSettings'), 'LabSettings')
const LabTests = page(() => import('./pages/LabTests'), 'LabTests')
const CaseHistory = page(() => import('./pages/CaseHistory'), 'CaseHistory')
const DocumentPrint = page(() => import('./pages/DocumentPrint'), 'DocumentPrint')
const PastRecordCheck = page(() => import('./pages/PastRecordCheck'), 'PastRecordCheck')
const PastRecords = page(() => import('./pages/PastRecords'), 'PastRecords')
const PatientDashboard = page(() => import('./pages/PatientDashboard'), 'PatientDashboard')
const Patients = page(() => import('./pages/Patients'), 'Patients')
const PharmacyAudit = page(() => import('./pages/pharmacy/Audit'), 'PharmacyAudit')
const PharmacyBilling = page(() => import('./pages/pharmacy/Billing'), 'PharmacyBilling')
const StockCountPage = page(() => import('./pages/pharmacy/StockCountPage'), 'StockCountPage')
const PharmacyBills = page(() => import('./pages/pharmacy/Bills'), 'PharmacyBills')
const PharmacyDashboard = page(() => import('./pages/pharmacy/Dashboard'), 'PharmacyDashboard')
const PharmacyInventory = page(() => import('./pages/pharmacy/Inventory'), 'PharmacyInventory')
const PharmacyManager = page(() => import('./pages/pharmacy/Manager'), 'PharmacyManager')
const PharmacyMedicines = page(() => import('./pages/pharmacy/Medicines'), 'PharmacyMedicines')
const MedicinePage = page(() => import('./pages/pharmacy/MedicinePage'), 'MedicinePage')
const PharmacyNationalList = page(() => import('./pages/pharmacy/NationalList'), 'PharmacyNationalList')
const PharmacyShelves = page(() => import('./pages/pharmacy/Shelves'), 'PharmacyShelves')
const PharmacyOpeningStock = page(() => import('./pages/pharmacy/OpeningStock'), 'PharmacyOpeningStock')
const PharmacyOrders = page(() => import('./pages/pharmacy/Orders'), 'PharmacyOrders')
const PharmacySubscriptions = page(() => import('./pages/pharmacy/Subscriptions'), 'PharmacySubscriptions')
const PharmacyPurchaseOrders = page(() => import('./pages/pharmacy/PurchaseOrders'), 'PharmacyPurchaseOrders')
const PharmacyPurchases = page(() => import('./pages/pharmacy/Purchases'), 'PharmacyPurchases')
const PharmacyReports = page(() => import('./pages/pharmacy/Reports'), 'PharmacyReports')
const PharmacySalePrint = page(() => import('./pages/pharmacy/SalePrint'), 'PharmacySalePrint')
const PharmacyStockists = page(() => import('./pages/pharmacy/Stockists'), 'PharmacyStockists')
const PharmacyStockist = page(() => import('./pages/pharmacy/Stockists'), 'PharmacyStockist')
const PharmacyStockReturns = page(() => import('./pages/pharmacy/StockReturns'), 'PharmacyStockReturns')
const PrescriptionPrint = page(() => import('./pages/PrescriptionPrint'), 'PrescriptionPrint')
const QueueBoard = page(() => import('./pages/QueueBoard'), 'QueueBoard')
const Reports = page(() => import('./pages/Reports'), 'Reports')
const WorkforceOverview = page(() => import('./workforce/Overview'), 'WorkforceOverview')
const StaffDirectory = page(() => import('./workforce/StaffDirectory'), 'StaffDirectory')
const StaffCheck = page(() => import('./workforce/StaffCheck'), 'StaffCheck')
const WorkforceAttendance = page(() => import('./workforce/Attendance'), 'WorkforceAttendance')
const WorkforceLeave = page(() => import('./workforce/Leave'), 'WorkforceLeave')
const WorkforceSetup = page(() => import('./workforce/Setup'), 'WorkforceSetup')
const MyRecord = page(() => import('./workforce/MyRecord'), 'MyRecord')
const WorkforceSalaries = page(() => import('./workforce/Salaries'), 'WorkforceSalaries')
const WorkforcePayroll = page(() => import('./workforce/Payroll'), 'WorkforcePayroll')
const WorkforceAdvances = page(() => import('./workforce/Advances'), 'WorkforceAdvances')
const Consultants = page(() => import('./workforce/Consultants'), 'Consultants')
const ConsultantPrint = page(() => import('./workforce/ConsultantPrint'), 'ConsultantPrint')
const PayslipPrint = page(() => import('./workforce/PayslipPrint'), 'PayslipPrint')
const MyPayslipPrint = page(() => import('./workforce/PayslipPrint'), 'MyPayslipPrint')
const Services = page(() => import('./pages/Services'), 'Services')
const VisitPad = page(() => import('./pages/VisitPad'), 'VisitPad')

function Protected() {
  const { user, loading } = useAuth()
  if (loading) return <p className="loading">Loading…</p>
  if (!user) return <Navigate to="/login" replace />
  // Signed in with a starting PIN: their own must be chosen before anything else is shown.
  return user.must_change_secret ? <ChooseSecret /> : <Layout />
}

function PrintOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  if (loading) return <p className="loading">Loading…</p>
  if (!user) return <Navigate to="/login" replace />
  return user.must_change_secret ? <ChooseSecret /> : children
}

/** Shows a page only to roles with the given ability; everyone else goes to their own home screen. */
function Only({ when, children }: { when: keyof User; children: ReactNode }) {
  const { user } = useAuth()
  if (!user) return null
  return user[when] ? children : <Navigate to={homeFor(user)} replace />
}

/** Shows a workforce page only to someone with that permission; everyone else goes to their own record, or home. */
function OnlyWf({ permission, children }: { permission: string; children: ReactNode }) {
  const { user } = useAuth()
  if (!user) return null
  if (user.abilities?.[permission]) return children
  return <Navigate to={permission !== 'wf:self:view' && user.abilities?.['wf:self:view'] ? '/workforce/me' : homeFor(user)} replace />
}

function Home() {
  const { user } = useAuth()
  return <Navigate to={user ? homeFor(user) : '/login'} replace />
}

const loading = <p className="loading">Loading…</p>

export default function App() {
  // Once the first screen is up, quietly fetch the rest one by one, so moving between screens does not wait.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void waiting.reduce((before, load) => before.then(load).then(() => {}, () => {}), Promise.resolve())
    }, 2500)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <AuthProvider>
      <BrowserRouter>
        <Suspense fallback={loading}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/queue" element={<PrintOnly><QueueBoard /></PrintOnly>} />
          <Route path="/reps/reference/print" element={<PrintOnly><RepReferencePrint /></PrintOnly>} />
          <Route path="/bills/:id/print" element={<PrintOnly><BillPrint /></PrintOnly>} />
          <Route path="/front-desk/patients/:id/bills/:date/print" element={<PrintOnly><DayBillsPrint /></PrintOnly>} />
          <Route path="/visits/:id/print" element={<PrintOnly><PrescriptionPrint /></PrintOnly>} />
          <Route path="/lab/orders/:id/print" element={<PrintOnly><LabReportPrint /></PrintOnly>} />
          <Route path="/lab/patients/:id/results" element={<PrintOnly><LabByDatePrint /></PrintOnly>} />
          <Route path="/lab/orders/:id/labels" element={<PrintOnly><LabLabels /></PrintOnly>} />
          <Route path="/forms/:id/print" element={<PrintOnly><FormPrint /></PrintOnly>} />
          <Route path="/documents/:id/print" element={<PrintOnly><DocumentPrint /></PrintOnly>} />
          <Route path="/workforce/payslips/:id/print" element={<PrintOnly><PayslipPrint /></PrintOnly>} />
          <Route path="/workforce/me/payslips/:id/print" element={<PrintOnly><MyPayslipPrint /></PrintOnly>} />
          <Route path="/workforce/consultants/:id/print" element={<PrintOnly><ConsultantPrint /></PrintOnly>} />
          <Route path="/ipd/:id/print" element={<PrintOnly><IpdBillsPrint /></PrintOnly>} />
          <Route path="/ipd/:id/bills/:billId/print" element={<PrintOnly><IpdPrint /></PrintOnly>} />
          <Route path="/ipd/:id/receipt/:paymentId" element={<PrintOnly><IpdReceiptPrint /></PrintOnly>} />
          <Route path="/ipd/:id/summary/print" element={<PrintOnly><IpdSummaryPrint /></PrintOnly>} />
          <Route path="/ipd/:id/chart/print" element={<PrintOnly><IpdChartPrint /></PrintOnly>} />
          <Route path="/ipd/:id/admission-pages/print" element={<PrintOnly><IpdAdmissionPagesPrint /></PrintOnly>} />
          <Route path="/ipd/:id/booklet" element={<PrintOnly><IpdBookletPrint /></PrintOnly>} />
          <Route path="/pharmacy/bills/:id/print" element={<PrintOnly><PharmacySalePrint /></PrintOnly>} />
          <Route element={<Protected />}>
            <Route path="/account" element={<Account />} />
            <Route path="/todo" element={<Todo />} />
            <Route path="/reps" element={<MedicalReps />} />
            <Route path="/front-desk" element={<Only when="can_front_desk"><FrontDesk /></Only>} />
            <Route path="/front-desk/bills" element={<Only when="can_front_desk"><AllBills /></Only>} />
            <Route path="/expenses" element={<Only when="can_record_expenses"><Expenses /></Only>} />
            <Route path="/front-desk/calendar" element={<Only when="can_front_desk"><Calendar /></Only>} />
            <Route path="/doctor" element={<Only when="can_consult"><DoctorQueue /></Only>} />
            <Route path="/doctor/consults" element={<Only when="can_consult"><DoctorConsults /></Only>} />
            <Route path="/doctor/results" element={<Only when="can_consult"><DoctorResults /></Only>} />
            <Route path="/doctor/library" element={<Only when="can_consult"><DoctorLibrary /></Only>} />
            <Route path="/visits/:id" element={<Only when="can_consult"><VisitPad /></Only>} />
            <Route path="/lab" element={<Lab />} />
            <Route path="/lab/tests" element={<LabTests />} />
            <Route path="/lab/packages" element={<LabPackages />} />
            <Route path="/lab/settings" element={<LabSettings />} />
            <Route path="/pharmacy" element={<Only when="can_run_pharmacy"><PharmacyBilling /></Only>} />
            <Route path="/pharmacy/manager" element={<Only when="can_view_pharmacy"><PharmacyManager /></Only>} />
            <Route path="/pharmacy/audit" element={<Only when="can_view_pharmacy"><PharmacyAudit /></Only>} />
            <Route path="/pharmacy/audit/counts/:id" element={<Only when="can_view_pharmacy"><StockCountPage /></Only>} />
            <Route path="/pharmacy/bills" element={<Only when="can_view_pharmacy"><PharmacyBills /></Only>} />
            <Route path="/pharmacy/dashboard" element={<Only when="can_view_pharmacy"><PharmacyDashboard /></Only>} />
            <Route path="/pharmacy/orders" element={<Only when="can_view_pharmacy"><PharmacyOrders /></Only>} />
            <Route path="/pharmacy/subscriptions" element={<Only when="can_view_pharmacy"><PharmacySubscriptions /></Only>} />
            <Route path="/pharmacy/inventory" element={<Only when="can_view_pharmacy"><PharmacyInventory /></Only>} />
            <Route path="/pharmacy/opening-stock" element={<Only when="can_run_pharmacy"><PharmacyOpeningStock /></Only>} />
            <Route path="/pharmacy/stock-returns" element={<Only when="can_view_pharmacy"><PharmacyStockReturns /></Only>} />
            <Route path="/pharmacy/purchase-orders" element={<Only when="can_view_pharmacy"><PharmacyPurchaseOrders /></Only>} />
            <Route path="/pharmacy/reports" element={<Only when="can_view_pharmacy"><PharmacyReports /></Only>} />
            {/* "Stock by batch" became part of the inventory page; an old bookmark still lands in the right place. */}
            <Route path="/pharmacy/stock" element={<Navigate to="/pharmacy/inventory" replace />} />
            <Route path="/pharmacy/purchases" element={<Only when="can_view_pharmacy"><PharmacyPurchases /></Only>} />
            <Route path="/pharmacy/stockists" element={<Only when="can_view_pharmacy"><PharmacyStockists /></Only>} />
            <Route path="/pharmacy/stockists/:id" element={<Only when="can_view_pharmacy"><PharmacyStockist /></Only>} />
            <Route path="/pharmacy/medicines" element={<Only when="can_view_pharmacy"><PharmacyMedicines /></Only>} />
            <Route path="/pharmacy/medicines/:id" element={<Only when="can_view_pharmacy"><MedicinePage /></Only>} />
            <Route path="/pharmacy/national-list" element={<Only when="can_view_pharmacy"><PharmacyNationalList /></Only>} />
            <Route path="/pharmacy/shelves" element={<Only when="can_view_pharmacy"><PharmacyShelves /></Only>} />
            <Route path="/ipd" element={<Only when="can_ipd"><Ipd /></Only>} />
            <Route path="/ipd/reports" element={<Only when="can_ipd"><IpdReports /></Only>} />
            <Route path="/ipd/setup" element={<Only when="can_manage_setup"><IpdSetup /></Only>} />
            <Route path="/ipd/:id" element={<Only when="can_ipd"><IpdCase /></Only>} />
            <Route path="/past-records" element={<Only when="can_file_past_records"><PastRecords /></Only>} />
            <Route path="/past-records/:id" element={<Only when="can_file_past_records"><PastRecordCheck /></Only>} />
            <Route path="/patients" element={<Patients />} />
            <Route path="/patients/:id" element={<PatientDashboard />} />
            <Route path="/patients/:id/history" element={<CaseHistory />} />
            <Route path="/admin" element={<Only when="can_manage_setup"><Admin /></Only>} />
            <Route path="/services" element={<Only when="can_manage_setup"><Services /></Only>} />
            {/* The old Setup → Staff page: a person's login is now part of their page on the one Staff list. */}
            <Route path="/staff" element={<Navigate to="/workforce/staff" replace />} />
            <Route path="/reports" element={<Only when="can_view_reports"><Reports /></Only>} />
            <Route path="/workforce" element={<OnlyWf permission="wf:reports:view"><WorkforceOverview /></OnlyWf>} />
            <Route path="/workforce/staff" element={<OnlyWf permission="wf:staff:view"><StaffDirectory /></OnlyWf>} />
            <Route path="/workforce/staff/check" element={<Only when="can_manage_staff"><OnlyWf permission="wf:staff:edit"><StaffCheck /></OnlyWf></Only>} />
            <Route path="/workforce/attendance" element={<OnlyWf permission="wf:attendance:view"><WorkforceAttendance /></OnlyWf>} />
            <Route path="/workforce/leave" element={<OnlyWf permission="wf:leave:view"><WorkforceLeave /></OnlyWf>} />
            <Route path="/workforce/pay" element={<OnlyWf permission="wf:salary:view"><WorkforceSalaries /></OnlyWf>} />
            <Route path="/workforce/payroll" element={<OnlyWf permission="wf:payroll:view"><WorkforcePayroll /></OnlyWf>} />
            <Route path="/workforce/advances" element={<OnlyWf permission="wf:advances:view"><WorkforceAdvances /></OnlyWf>} />
            <Route path="/workforce/consultants" element={<Only when="can_pay_consultants"><Consultants /></Only>} />
            <Route path="/workforce/setup" element={<OnlyWf permission="wf:settings:admin"><WorkforceSetup /></OnlyWf>} />
            <Route path="/workforce/me" element={<OnlyWf permission="wf:self:view"><MyRecord /></OnlyWf>} />
          </Route>
          <Route path="*" element={<Protected />}>
            <Route path="*" element={<Home />} />
          </Route>
        </Routes>
        </Suspense>
        {/* Where every "are you sure?" and "why?" opens, over whichever screen asked. */}
        <AskHost />
      </BrowserRouter>
    </AuthProvider>
  )
}
