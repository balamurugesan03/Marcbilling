// Employees, monthly salary (attendance / leave cut, advance recovery), advances, salary register and slip.
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import dayjs from 'dayjs';
import { Users, Plus, Printer, Ban, RefreshCw, Wallet } from 'lucide-react';
import { get, post, put, errMsg } from '../../lib/api';
import { useAuth } from '../../store/auth';
import { confirm } from '../../store/ui';
import { PageHeader, DataTable, SearchBox } from '../../components/common';
import { Modal, Loading, Empty, Tabs, Select, Input } from '../../components/ui';
import { inr, fdate, isoDate } from '../../lib/format';
import { printHtml, simpleDocHtml } from '../../lib/print';

const MODES = [{ value: 'cash', label: 'Cash' }, { value: 'bank', label: 'Bank transfer' }, { value: 'upi', label: 'UPI / GPay' }, { value: 'card', label: 'Card' }];
const thisMonth = () => dayjs().format('YYYY-MM');
const monthName = (m) => dayjs(`${m}-01`).format('MMMM YYYY');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const calc = (f) => {
  const wd = Number(f.workingDays) || 0;
  const leaveDays = r2((Number(f.fullDayLeaves) || 0) + (Number(f.halfDayLeaves) || 0) * 0.5);
  const leaveCut = wd > 0 ? r2((Number(f.monthlySalary) / wd) * leaveDays) : 0;
  const gross = r2(Number(f.monthlySalary) - leaveCut + (Number(f.allowances) || 0) + (Number(f.bonus) || 0));
  return { leaveDays, leaveCut, gross, net: r2(gross - (Number(f.otherDeductions) || 0) - (Number(f.advanceDeduction) || 0)) };
};
// "2 full + 1 half" (older slips only have leaveDays)
const leaveText = (s) => {
  if (!s.fullDayLeaves && !s.halfDayLeaves) return s.leaveDays ? `${s.leaveDays} day${s.leaveDays === 1 ? '' : 's'}` : '';
  return [s.fullDayLeaves && `${s.fullDayLeaves} full`, s.halfDayLeaves && `${s.halfDayLeaves} half`].filter(Boolean).join(' + ');
};

function usePrintCtx() {
  const company = useAuth((s) => s.company);
  const branch = useAuth((s) => s.branches.find((b) => b._id === s.branchId));
  return { company: { ...company, name: branch?.displayName || branch?.name || company?.name }, subtitle: branch?.name || 'All branches' };
}

export async function printSlip(id) {
  try {
    const { slip: s, employee: e, branch: b, company: c, advanceBalance } = await get(`/salary/slips/${id}`);
    const row = (k, v) => `<tr><td>${esc(k)}</td><td class="r">${esc(v)}</td></tr>`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(s.slipNo)}</title><style>
      @page { size: A5 landscape; margin: 10mm; } body { font: 12px/1.45 Arial, sans-serif; color: #111; }
      .hd { text-align: center; border-bottom: 2px solid #111; padding-bottom: 6px; } .hd h1 { margin: 0; font-size: 18px; }
      .t { text-align: center; font-weight: 800; font-size: 14px; margin: 8px 0; letter-spacing: 1px; }
      .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 20px; margin-bottom: 8px; }
      .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; } table { width: 100%; border-collapse: collapse; }
      th, td { border: 1px solid #777; padding: 4px 6px; } th { background: #eee; text-align: left; } .r { text-align: right; }
      .net { margin-top: 10px; font-size: 16px; font-weight: 900; border: 2px solid #111; padding: 6px 10px; display: flex; justify-content: space-between; }
      .sig { display: flex; justify-content: space-between; margin-top: 40px; }
    </style></head><body>
      <div class="hd"><h1>${esc(b?.displayName || b?.name || c?.name)}</h1><div>${esc([b?.address?.line1, b?.address?.city].filter(Boolean).join(', '))}</div></div>
      <div class="t">SALARY SLIP · ${esc(monthName(s.month).toUpperCase())}</div>
      <div class="meta">
        <div><b>Employee:</b> ${esc(s.employeeName)} (${esc(s.employeeCode || e?.code || '')})</div><div><b>Slip No:</b> ${esc(s.slipNo)}</div>
        <div><b>Designation:</b> ${esc(s.designation || e?.designation || '-')}</div><div><b>Paid on:</b> ${esc(fdate(s.paidOn))} · ${esc(MODES.find((m) => m.value === s.paymentMode)?.label)}</div>
        <div><b>Working days:</b> ${s.workingDays} · <b>Present:</b> ${s.presentDays ?? s.workingDays - s.leaveDays} · <b>Leave (unpaid):</b> ${esc(leaveText(s) || '0')}</div><div>${e?.bankDetails ? `<b>Bank:</b> ${esc(e.bankDetails)}` : ''}</div>
      </div>
      <div class="cols">
        <table><tr><th>Earnings</th><th class="r">₹</th></tr>${row('Monthly salary', inr(s.monthlySalary))}${row('Allowances / OT', inr(s.allowances))}${s.bonus ? row('Bonus', inr(s.bonus)) : ''}${row('Gross earnings', inr(r2(s.monthlySalary + s.allowances + (s.bonus || 0))))}</table>
        <table><tr><th>Deductions</th><th class="r">₹</th></tr>${row(`Leave cut (${leaveText(s) || '0 days'})`, inr(s.leaveCut))}${row('Advance recovered', inr(s.advanceDeduction))}${row('Other deductions', inr(s.otherDeductions))}${row('Total deductions', inr(r2(s.leaveCut + s.advanceDeduction + s.otherDeductions)))}</table>
      </div>
      <div class="net"><span>NET SALARY PAID</span><span>${esc(inr(s.net))}</span></div>
      <div style="margin-top:6px">Advance balance still due: <b>${esc(inr(advanceBalance))}</b>${s.notes ? ` · ${esc(s.notes)}` : ''}</div>
      <div class="sig"><div>Employee signature</div><div>Authorised signatory</div></div>
    </body></html>`;
    printHtml(html, { title: s.slipNo });
  } catch (err) { toast.error(errMsg(err)); }
}

export default function Salary() {
  const location = useLocation();
  const [tab, setTab] = useState(location.state?.tab || 'month');
  // F8 (any page) opens the Advance / Loan tab, even when this page is already open
  useEffect(() => { if (location.state?.tab) setTab(location.state.tab); }, [location.state?.fresh]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <PageHeader icon={Users} title="Employees & Salary" subtitle="Employee master, monthly salary with leave cut, advances and salary slips. Salary posts to the books automatically" />
      <div className="mb-3"><Tabs value={tab} onChange={setTab} tabs={[{ value: 'month', label: 'Monthly salary' }, { value: 'employees', label: 'Employees' }, { value: 'advances', label: 'Advance / Loan' }, { value: 'register', label: 'Salary register' }]} /></div>
      {tab === 'month' && <MonthSheet />}
      {tab === 'employees' && <Employees />}
      {tab === 'advances' && <Advances />}
      {tab === 'register' && <Register />}
    </div>
  );
}

/* ---------- monthly sheet ---------- */
function MonthSheet() {
  const can = useAuth((s) => s.can);
  const branchId = useAuth((s) => s.branchId);
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [payRow, setPayRow] = useState(null);
  const load = () => { setLoading(true); get('/salary/month', { month }).then(setData).catch((e) => toast.error(errMsg(e))).finally(() => setLoading(false)); };
  useEffect(load, [month, branchId]);
  const cancel = async (s) => {
    if (!(await confirm({ title: `Cancel salary slip ${s.slipNo}?`, message: 'The payment is removed from the books and the advance recovered goes back to the balance.', danger: true }))) return;
    try { await post(`/salary/slips/${s._id}/cancel`, { reason: 'Cancelled' }); toast.success('Cancelled'); load(); } catch (e) { toast.error(errMsg(e)); }
  };
  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-100 p-3 dark:border-ink-800">
        <label className="flex items-center gap-2 text-sm">Month <input type="month" className="input w-44" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        {data && <span className="text-sm text-ink-500">{data.totals.paid}/{data.totals.employees} paid · Net paid <b className="text-ink-900 dark:text-white">{inr(data.totals.net)}</b> · Advance recovered {inr(data.totals.advanceDeduction)}</span>}
        <div className="flex-1" /><button type="button" className="btn-ghost btn-sm" onClick={load}><RefreshCw className={clsx('h-4 w-4', loading && 'animate-spin')} /></button>
      </div>
      {loading && !data ? <Loading /> : !data?.rows.length ? <Empty title="No employees" hint="Add employees in the Employees tab" /> : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Employee</th><th className="num">Salary</th><th className="num">Days</th><th className="num">Leave</th><th className="num">Leave cut</th><th className="num">Allow. / Bonus</th><th className="num">Other ded.</th><th className="num bg-amber-100 dark:bg-amber-500/20">Balance advance</th><th className="num bg-emerald-100 dark:bg-emerald-500/20">Salary to pay</th><th /></tr></thead>
            <tbody>
              {data.rows.map((r) => {
                const s = r.slip || r;
                const extra = (s.allowances || 0) + (s.bonus || 0);
                return (
                  <tr key={String(r.employeeId)} className={clsx(r.paid && 'bg-emerald-50/50 dark:bg-emerald-500/5')}>
                    <td><div className="font-medium">{r.name}</div><div className="text-xs text-ink-500">{r.code}{r.designation ? ` · ${r.designation}` : ''}</div></td>
                    <td className="num">{inr(s.monthlySalary)}</td><td className="num">{s.workingDays}</td><td className="num text-xs">{leaveText(s)}</td><td className="num">{s.leaveCut ? inr(s.leaveCut) : ''}</td>
                    <td className="num">{extra ? inr(extra) : ''}</td><td className="num">{s.otherDeductions ? inr(s.otherDeductions) : ''}</td>
                    <td className="num bg-amber-50 font-semibold text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">{r.advanceBalance ? inr(r.advanceBalance) : '-'}</td>
                    <td className="num bg-emerald-50 dark:bg-emerald-500/10"><div className="text-base font-bold text-emerald-700 dark:text-emerald-300">{inr(s.net)}</div>{s.advanceDeduction ? <div className="text-[11px] text-ink-500">after {inr(s.advanceDeduction)} advance</div> : null}</td>
                    <td className="whitespace-nowrap text-right">
                      {r.paid ? (<>
                        <span className="badge-green mr-1">Paid {fdate(r.slip.paidOn)}</span>
                        <button type="button" className="btn-ghost btn-sm" title="Print slip" onClick={() => printSlip(r.slip._id)}><Printer className="h-3.5 w-3.5" /></button>
                        {can('salary.manage') && <button type="button" className="btn-ghost btn-sm text-rose-600" title="Cancel" onClick={() => cancel(r.slip)}><Ban className="h-3.5 w-3.5" /></button>}
                      </>) : can('salary.manage') && <button type="button" className="btn-primary btn-sm" onClick={() => setPayRow(r)}><Wallet className="h-3.5 w-3.5" /> Pay</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {payRow && <PayForm row={payRow} month={month} onClose={() => setPayRow(null)} onSaved={(doc) => { setPayRow(null); load(); printSlip(doc._id); }} />}
    </div>
  );
}

function PayForm({ row, month, onClose, onSaved }) {
  const bal = Number(row.advanceBalance) || 0;
  const [f, setF] = useState({ monthlySalary: row.monthlySalary, workingDays: row.workingDays, fullDayLeaves: '', halfDayLeaves: '', allowances: '', bonus: '', otherDeductions: '', advanceDeduction: bal ? String(Math.min(bal, Number(row.monthlySalary) || 0)) : '', paymentMode: 'cash', paidOn: isoDate(), notes: '' });
  const [advTouched, setAdvTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const c = calc(f);
  // until the user types their own advance recovery, keep it = full balance (capped so net does not go below 0)
  useEffect(() => {
    if (advTouched || !bal) return;
    const room = Math.max(0, r2(c.gross - (Number(f.otherDeductions) || 0)));
    const auto = String(r2(Math.min(bal, room)));
    if (auto !== String(f.advanceDeduction)) setF((x) => ({ ...x, advanceDeduction: auto }));
  }, [c.gross, f.otherDeductions, advTouched, bal]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k) => (e) => { if (k === 'advanceDeduction') setAdvTouched(true); setF({ ...f, [k]: e.target.value }); };
  const save = async () => {
    setBusy(true);
    try {
      const doc = await post('/salary/pay', { ...f, leaveDays: c.leaveDays, employeeId: row.employeeId, month });
      toast.success(`Salary paid · ${doc.slipNo}`);
      onSaved(doc);
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Pay salary · ${row.name} · ${monthName(month)}`} size="lg" closeOnBackdrop={false}
      footer={<><span className="mr-auto text-sm">Net to pay: <b className="text-lg">{inr(c.net)}</b></span><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={busy || c.net < 0} onClick={save}>Pay &amp; print slip</button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Input label="Monthly salary" type="number" value={f.monthlySalary} onChange={set('monthlySalary')} />
        <Input label="Working days in month" type="number" value={f.workingDays} onChange={set('workingDays')} />
        <Input label="Full day leave" type="number" min="0" step="1" value={f.fullDayLeaves} onChange={set('fullDayLeaves')} placeholder="0" />
        <Input label="Half day leave" type="number" min="0" step="1" value={f.halfDayLeaves} onChange={set('halfDayLeaves')} placeholder="0" />
        <Input label="Bonus" type="number" min="0" value={f.bonus} onChange={set('bonus')} placeholder="0" />
        <Input label="Allowance / OT" type="number" value={f.allowances} onChange={set('allowances')} />
        <Input label={`Advance recovery (bal ${inr(bal)})`} type="number" value={f.advanceDeduction} onChange={set('advanceDeduction')} className={bal ? 'rounded-lg bg-amber-50 p-1 dark:bg-amber-500/10' : ''} />
        <Input label="Other deductions" type="number" value={f.otherDeductions} onChange={set('otherDeductions')} />
        <Select label="Paid by" value={f.paymentMode} onChange={set('paymentMode')} options={MODES} />
        <Input label="Paid on" type="date" value={f.paidOn} onChange={set('paidOn')} />
        <Input label="Notes" value={f.notes} onChange={set('notes')} />
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 rounded-lg bg-ink-50 p-3 text-sm sm:grid-cols-4 dark:bg-ink-800">
        <div>Per day: <b>{inr(Number(f.workingDays) ? Number(f.monthlySalary) / Number(f.workingDays) : 0)}</b></div>
        <div>Leave cut ({c.leaveDays} day{c.leaveDays === 1 ? '' : 's'}): <b className="text-rose-600">{inr(c.leaveCut)}</b></div>
        <div>Gross: <b>{inr(c.gross)}</b></div>
        <div>Advance left after this: <b className="text-amber-700">{inr(Math.max(0, r2(bal - (Number(f.advanceDeduction) || 0))))}</b></div>
      </div>
    </Modal>
  );
}

/* ---------- employees ---------- */
function Employees() {
  const can = useAuth((s) => s.can);
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  return (
    <>
      <DataTable url="/salary/employees" params={{ search }} reloadKey={reloadKey}
        toolbar={<><SearchBox value={search} onChange={setSearch} className="w-60" /><div className="flex-1" />{can('salary.manage') && <button type="button" className="btn-primary" onClick={() => setEdit({})}><Plus className="h-4 w-4" /> New employee</button>}</>}
        columns={[
          { key: 'code', label: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span> },
          { key: 'name', label: 'Name', render: (r) => <div><div className="font-medium">{r.name}</div><div className="text-xs text-ink-500">{r.mobile}</div></div> },
          { key: 'designation', label: 'Designation' },
          { key: 'branchId', label: 'Branch', render: (r) => r.branchId?.name },
          { key: 'joinDate', label: 'Joined', render: (r) => (r.joinDate ? fdate(r.joinDate) : '-') },
          { key: 'monthlySalary', label: 'Monthly salary', num: true, render: (r) => <b>{inr(r.monthlySalary)}</b> },
          { key: 'advanceBalance', label: 'Advance due', num: true, render: (r) => (r.advanceBalance ? inr(r.advanceBalance) : '') },
          { key: 'active', label: 'Status', render: (r) => (r.active ? <span className="badge-green">Active</span> : <span className="badge-gray">Left</span>) },
          { key: 'x', label: '', render: (r) => can('salary.manage') && <button type="button" className="btn-ghost btn-sm" onClick={() => setEdit(r)}>Edit</button> },
        ]} />
      {edit && <EmployeeForm doc={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setReloadKey((k) => k + 1); }} />}
    </>
  );
}

function EmployeeForm({ doc, onClose, onSaved }) {
  const [f, setF] = useState({
    name: doc.name || '', mobile: doc.mobile || '', designation: doc.designation || '', joinDate: doc.joinDate ? isoDate(doc.joinDate) : '',
    monthlySalary: doc.monthlySalary ?? '', address: doc.address || '', bankDetails: doc.bankDetails || '', notes: doc.notes || '', active: doc.active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      if (doc._id) await put(`/salary/employees/${doc._id}`, f); else await post('/salary/employees', f);
      toast.success('Saved');
      onSaved();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={doc._id ? `Edit ${doc.name}` : 'New employee'} size="lg"
      footer={<><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={busy} onClick={save}>Save</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Name *" value={f.name} onChange={set('name')} autoFocus />
        <Input label="Mobile" value={f.mobile} onChange={set('mobile')} />
        <Input label="Designation" value={f.designation} onChange={set('designation')} placeholder="Salesman, Cashier, Manager…" />
        <Input label="Joining date" type="date" value={f.joinDate} onChange={set('joinDate')} />
        <Input label="Monthly salary *" type="number" value={f.monthlySalary} onChange={set('monthlySalary')} />
        <Input label="Bank / UPI details" value={f.bankDetails} onChange={set('bankDetails')} />
        <Input className="sm:col-span-2" label="Address" value={f.address} onChange={set('address')} />
        <Input label="Notes" value={f.notes} onChange={set('notes')} />
        {doc._id && <Select label="Status" value={f.active ? '1' : '0'} onChange={(e) => setF({ ...f, active: e.target.value === '1' })} options={[{ value: '1', label: 'Active' }, { value: '0', label: 'Left / inactive' }]} />}
      </div>
    </Modal>
  );
}

/* ---------- advances ---------- */
function Advances() {
  const can = useAuth((s) => s.can);
  const [open, setOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const cancel = async (a) => {
    if (!(await confirm({ title: `Cancel advance ${a.advanceNo}?`, danger: true }))) return;
    try { await post(`/salary/advances/${a._id}/cancel`); toast.success('Cancelled'); setReloadKey((k) => k + 1); } catch (e) { toast.error(errMsg(e)); }
  };
  return (
    <>
      <DataTable url="/salary/advances" params={{}} reloadKey={reloadKey}
        toolbar={<><span className="text-sm text-ink-500">Advance / loan given is recovered from salary (Advance recovery on the Pay form).</span><div className="flex-1" />{can('salary.manage') && <button type="button" className="btn-primary" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> Give advance</button>}</>}
        columns={[
          { key: 'advanceNo', label: 'No', render: (r) => <span className="font-mono text-xs">{r.advanceNo}</span> },
          { key: 'date', label: 'Date', render: (r) => fdate(r.date) },
          { key: 'employeeName', label: 'Employee' },
          { key: 'paymentMode', label: 'Mode', render: (r) => MODES.find((m) => m.value === r.paymentMode)?.label },
          { key: 'notes', label: 'Notes' },
          { key: 'amount', label: 'Amount', num: true, render: (r) => <b className={r.status === 'cancelled' ? 'line-through opacity-50' : ''}>{inr(r.amount)}</b> },
          { key: 'x', label: '', render: (r) => (r.status === 'cancelled' ? <span className="badge-red">Cancelled</span> : can('salary.manage') && <button type="button" className="btn-ghost btn-sm text-rose-600" onClick={() => cancel(r)}><Ban className="h-3.5 w-3.5" /></button>) },
        ]} />
      {open && <AdvanceForm onClose={() => setOpen(false)} onSaved={() => { setOpen(false); setReloadKey((k) => k + 1); }} />}
    </>
  );
}

function AdvanceForm({ onClose, onSaved }) {
  const [emps, setEmps] = useState([]);
  const [f, setF] = useState({ employeeId: '', amount: '', paymentMode: 'cash', date: isoDate(), notes: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { get('/salary/employees', { active: 'true', limit: 500 }).then((d) => setEmps(d.items)).catch(() => {}); }, []);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const emp = emps.find((e) => e._id === f.employeeId);
  const save = async () => {
    setBusy(true);
    try { const d = await post('/salary/advances', f); toast.success(`Advance saved · ${d.advanceNo}`); onSaved(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Give advance / loan" size="md"
      footer={<><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={busy || !f.employeeId} onClick={save}>Save</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select className="sm:col-span-2" label="Employee" value={f.employeeId} onChange={set('employeeId')} options={[{ value: '', label: 'Choose…' }, ...emps.map((e) => ({ value: e._id, label: `${e.name} (${e.code})` }))]} />
        {emp && <div className="text-xs text-ink-500 sm:col-span-2">Salary {inr(emp.monthlySalary)} · Advance already due {inr(emp.advanceBalance)}</div>}
        <Input label="Amount" type="number" value={f.amount} onChange={set('amount')} />
        <Select label="Paid by" value={f.paymentMode} onChange={set('paymentMode')} options={MODES} />
        <Input label="Date" type="date" value={f.date} onChange={set('date')} />
        <Input label="Notes" value={f.notes} onChange={set('notes')} />
      </div>
    </Modal>
  );
}

/* ---------- register ---------- */
function Register() {
  const branchId = useAuth((s) => s.branchId);
  const [fromMonth, setFrom] = useState(thisMonth());
  const [toMonth, setTo] = useState(thisMonth());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const pc = usePrintCtx();
  useEffect(() => { setLoading(true); get('/salary/register', { fromMonth, toMonth }).then(setData).catch((e) => toast.error(errMsg(e))).finally(() => setLoading(false)); }, [fromMonth, toMonth, branchId]);
  const cols = useMemo(() => [
    ['month', 'Month'], ['slipNo', 'Slip'], ['employeeName', 'Employee'], ['monthlySalary', 'Salary', 1], ['leaveDays', 'Leave', 2], ['leaveCut', 'Leave cut', 1],
    ['allowances', 'Allow.', 1], ['bonus', 'Bonus', 1], ['gross', 'Gross', 1], ['advanceDeduction', 'Adv. ded.', 1], ['otherDeductions', 'Other ded.', 1], ['net', 'Net paid', 1],
  ], []);
  const fmt = (k, v, t) => (t === 1 ? inr(v) : t === 2 ? (v || '') : k === 'month' ? monthName(v) : v);
  const print = () => data && printHtml(simpleDocHtml({
    title: 'Salary Register', company: pc.company, subtitle: pc.subtitle, meta: [['Months', `${monthName(fromMonth)} to ${monthName(toMonth)}`], ['Slips', data.rows.length]],
    columns: [...cols.map(([key, label, t]) => ({ key, label, right: Boolean(t) })), { key: 'mode', label: 'Mode' }],
    rows: data.rows.map((r) => ({ ...Object.fromEntries(cols.map(([k, , t]) => [k, fmt(k, r[k], t)])), mode: r.paymentMode })),
    totals: [['Gross', inr(data.totals.gross)], ['Leave cut', inr(data.totals.leaveCut)], ['Advance recovered', inr(data.totals.advanceDeduction)], ['Net paid', inr(data.totals.net)]],
  }));
  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-100 p-3 dark:border-ink-800">
        <label className="flex items-center gap-2 text-sm">From <input type="month" className="input w-40" value={fromMonth} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label className="flex items-center gap-2 text-sm">To <input type="month" className="input w-40" value={toMonth} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        <div className="flex-1" /><button type="button" className="btn-secondary" onClick={print} disabled={!data}><Printer className="h-4 w-4" /> Print</button>
      </div>
      {loading && !data ? <Loading /> : !data?.rows.length ? <Empty title="No salary paid in these months" /> : (
        <div className="table-wrap max-h-[calc(100vh-300px)]">
          <table className="tbl">
            <thead><tr>{cols.map(([k, l, t]) => <th key={k} className={t ? 'num' : ''}>{l}</th>)}<th>Mode</th><th /></tr></thead>
            <tbody>{data.rows.map((r) => <tr key={r._id}>{cols.map(([k, , t]) => <td key={k} className={clsx(t && 'num', k === 'net' && 'font-bold')}>{fmt(k, r[k], t)}</td>)}<td className="text-xs">{r.paymentMode}</td><td><button type="button" className="btn-ghost btn-sm" onClick={() => printSlip(r._id)}><Printer className="h-3.5 w-3.5" /></button></td></tr>)}</tbody>
            <tfoot><tr className="bg-ink-100 font-bold dark:bg-ink-800"><td colSpan={3}>TOTAL</td>{cols.slice(3).map(([k, , t]) => <td key={k} className="num">{fmt(k, data.totals[k], t)}</td>)}<td colSpan={2} /></tr></tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
