// Accounts core: chart of accounts, vouchers, ledger, day book, trial balance, P&L, balance sheet, outstanding.
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import { BookOpen, Plus, Printer, RefreshCw, Trash2, Ban, Scale, FileSpreadsheet, Landmark, CalendarDays, Clock, ListTree } from 'lucide-react';
import dayjs from 'dayjs';
import { get, post, put, del, errMsg } from '../../lib/api';
import { useAuth } from '../../store/auth';
import { confirm } from '../../store/ui';
import { PageHeader, DataTable, DateRange, AsyncSelect, SearchBox } from '../../components/common';
import { Modal, Loading, Empty, Tabs, Select, Input } from '../../components/ui';
import { inr, fdate, isoDate } from '../../lib/format';
import { printHtml, simpleDocHtml } from '../../lib/print';

/* ---------- helpers ---------- */
export const fyStart = () => { const d = dayjs(); return (d.month() >= 3 ? d.year() : d.year() - 1) + '-04-01'; };
const fyRange = () => ({ from: fyStart(), to: isoDate() });
const abs = (n) => Math.abs(Number(n) || 0);
const drcr = (n) => (Math.abs(n) < 0.005 ? inr(0) : `${inr(abs(n))} ${n > 0 ? 'Dr' : 'Cr'}`);
const amt = (n) => (n ? inr(n) : '');
export const fetchLedgers = (q) => get('/ledger/accounts', { search: q }).then((l) => l.map((a) => ({ value: a.key, label: a.name, sub: a.kind ? `${a.kind} · ${a.groupName}` : a.groupName, raw: a })));
const VTYPES = [{ value: 'journal', label: 'Journal' }, { value: 'contra', label: 'Contra (cash ↔ bank)' }, { value: 'payment', label: 'Payment' }, { value: 'receipt', label: 'Receipt' }];

function useLoad(url, params, deps = []) {
  const branchId = useAuth((s) => s.branchId);
  const [state, setState] = useState({ loading: true, data: null });
  const [tick, setTick] = useState(0);
  const key = JSON.stringify(params);
  useEffect(() => {
    if (!url) return undefined;
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    get(url, params).then((d) => alive && setState({ loading: false, data: d })).catch((e) => { if (alive) { setState({ loading: false, data: null }); toast.error(errMsg(e)); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, key, branchId, tick, ...deps]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}
const usePrintCtx = () => {
  const company = useAuth((s) => s.company);
  const branch = useAuth((s) => s.branches.find((b) => b._id === s.branchId));
  return { company: { ...company, name: branch?.displayName || branch?.name || company?.name }, subtitle: branch ? branch.name : 'All branches' };
};
const RefreshBtn = ({ onClick, loading }) => <button type="button" className="btn-ghost btn-sm" onClick={onClick}><RefreshCw className={clsx('h-4 w-4', loading && 'animate-spin')} /></button>;

/* ---------- chart of accounts ---------- */
export function ChartOfAccounts() {
  const can = useAuth((s) => s.can);
  const { data, loading, reload } = useLoad('/ledger/chart', {});
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState(null);
  const rows = useMemo(() => (data?.rows || []).filter((r) => !search || r.name.toLowerCase().includes(search.toLowerCase())), [data, search]);
  const byGroup = useMemo(() => {
    const m = new Map();
    rows.forEach((r) => { const a = m.get(r.groupName) || []; a.push(r); m.set(r.groupName, a); });
    return [...m.entries()];
  }, [rows]);
  return (
    <div>
      <PageHeader icon={ListTree} title="Chart of Accounts" subtitle="All ledgers with today's balance. Bills, purchases, payments, expenses and salary post here automatically"
        actions={can('ledger.edit') && <button type="button" className="btn-primary" onClick={() => setEdit({ new: true, group: 'indirect_expenses', opening: 0 })}><Plus className="h-4 w-4" /> New ledger</button>} />
      <div className="card">
        <div className="flex items-center gap-2 border-b border-ink-100 p-3 dark:border-ink-800"><SearchBox value={search} onChange={setSearch} className="w-64" /><div className="flex-1" /><RefreshBtn onClick={reload} loading={loading} /></div>
        {loading && !data ? <Loading /> : (
          <div className="table-wrap max-h-[calc(100vh-250px)]">
            <table className="tbl">
              <thead><tr><th>Ledger</th><th>Type</th><th className="num">Opening</th><th className="num">Balance today</th><th /></tr></thead>
              <tbody>
                {byGroup.map(([g, list]) => [
                  <tr key={g} className="bg-ink-50 dark:bg-ink-800"><td colSpan={5} className="font-bold">{g}</td></tr>,
                  ...list.map((r) => (
                    <tr key={r.key}>
                      <td className="pl-6"><Link className="font-medium text-brand-700 hover:underline dark:text-brand-300" to={`/accounts/ledger?key=${encodeURIComponent(r.key)}&name=${encodeURIComponent(r.name)}`}>{r.name}</Link></td>
                      <td className="text-xs text-ink-500">{r.custom ? 'Own ledger' : r.kind || 'System'}</td>
                      <td className="num">{r.opening ? drcr(r.opening) : ''}</td>
                      <td className={clsx('num font-semibold', r.balance < 0 && 'text-rose-600')}>{drcr(r.balance)}</td>
                      <td className="text-right">{can('ledger.edit') && !r.key.startsWith('supp:') && <button type="button" className="btn-ghost btn-sm" onClick={() => setEdit(r)}>Edit</button>}</td>
                    </tr>
                  )),
                ])}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {edit && <LedgerForm doc={edit} groups={data?.groups || []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

function LedgerForm({ doc, groups, onClose, onSaved }) {
  const isNew = Boolean(doc.new);
  const own = isNew || doc.custom;
  const [f, setF] = useState({ name: doc.name || '', group: doc.group, side: (doc.opening || 0) < 0 ? 'Cr' : 'Dr', opening: abs(doc.opening) || '', notes: doc.notes || '' });
  const [busy, setBusy] = useState(false);
  const opening = (Number(f.opening) || 0) * (f.side === 'Cr' ? -1 : 1);
  const save = async () => {
    setBusy(true);
    try {
      if (isNew) await post('/ledger/accounts', { name: f.name, group: f.group, opening, notes: f.notes });
      else await put(`/ledger/accounts/${encodeURIComponent(doc.key)}`, own ? { name: f.name, group: f.group, opening, notes: f.notes } : { opening, ...(doc.key.startsWith('exp:') ? { group: f.group } : {}) });
      toast.success('Saved');
      onSaved();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Delete ledger ${doc.name}?`, danger: true }))) return;
    try { await del(`/ledger/accounts/${encodeURIComponent(doc.key)}`); toast.success('Deleted'); onSaved(); } catch (e) { toast.error(errMsg(e)); }
  };
  const groupOpts = (doc.key || '').startsWith('exp:') ? groups.filter((g) => ['indirect_expenses', 'direct_expenses'].includes(g.key)) : groups;
  return (
    <Modal open onClose={onClose} title={isNew ? 'New ledger' : `Edit ${doc.name}`} size="md"
      footer={<>{doc.custom && <button type="button" className="btn-ghost mr-auto text-rose-600" onClick={remove}><Trash2 className="h-4 w-4" /> Delete</button>}<button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={busy} onClick={save}>Save</button></>}>
      <div className="grid grid-cols-2 gap-3">
        {own && <Input className="col-span-2" label="Ledger name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. HDFC Bank, Shop Rent, Owner Capital, Furniture" />}
        {(own || (doc.key || '').startsWith('exp:')) && <Select className="col-span-2" label="Group" value={f.group} onChange={(e) => setF({ ...f, group: e.target.value })} options={groupOpts.map((g) => ({ value: g.key, label: g.name }))} />}
        <Input label="Opening balance" type="number" step="0.01" value={f.opening} onChange={(e) => setF({ ...f, opening: e.target.value })} />
        <Select label="Dr / Cr" value={f.side} onChange={(e) => setF({ ...f, side: e.target.value })} options={[{ value: 'Dr', label: 'Dr (asset / expense / receivable)' }, { value: 'Cr', label: 'Cr (capital / loan / payable)' }]} />
        {own && <Input className="col-span-2" label="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />}
      </div>
      <p className="mt-3 text-xs text-ink-500">Opening balance is the amount on the day you started using this software. Unmatched openings go to "Opening Balance Difference".</p>
    </Modal>
  );
}

/* ---------- vouchers ---------- */
export function Vouchers() {
  const can = useAuth((s) => s.can);
  const [range, setRange] = useState(fyRange());
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const cancel = async (v) => {
    if (!(await confirm({ title: `Cancel voucher ${v.voucherNo}?`, danger: true, confirmText: 'Cancel voucher' }))) return;
    try { await post(`/ledger/vouchers/${v._id}/cancel`, { reason: 'Cancelled' }); toast.success('Cancelled'); setReloadKey((k) => k + 1); } catch (e) { toast.error(errMsg(e)); }
  };
  return (
    <div>
      <PageHeader icon={FileSpreadsheet} title="Journal / Contra Vouchers" subtitle="Manual entries: owner capital, drawings, cash deposited to bank, loans, rent payable, assets…"
        actions={can('ledger.edit') && <button type="button" className="btn-primary" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> New voucher</button>} />
      <DataTable url="/ledger/vouchers" params={{ ...range, type, search }} reloadKey={reloadKey}
        toolbar={<><SearchBox value={search} onChange={setSearch} className="w-56" /><DateRange {...range} onChange={setRange} />
          <select className="input w-44" value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{VTYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></>}
        columns={[
          { key: 'voucherNo', label: 'No', render: (r) => <span className="font-mono text-xs">{r.voucherNo}</span> },
          { key: 'date', label: 'Date', render: (r) => fdate(r.date) },
          { key: 'type', label: 'Type', render: (r) => VTYPES.find((t) => t.value === r.type)?.label.split(' ')[0] },
          { key: 'lines', label: 'Entries', render: (r) => <div className="text-xs">{r.lines.map((l, i) => <div key={i}>{l.debit ? <b>Dr</b> : <span className="pl-4">Cr</span>} {l.name} · {inr(l.debit || l.credit)}</div>)}</div> },
          { key: 'narration', label: 'Narration' },
          { key: 'amount', label: 'Amount', num: true, render: (r) => <b className={r.status === 'cancelled' ? 'line-through opacity-50' : ''}>{inr(r.amount)}</b> },
          { key: 'x', label: '', render: (r) => (r.status === 'cancelled' ? <span className="badge-red">Cancelled</span> : can('ledger.edit') && <button type="button" className="btn-ghost btn-sm text-rose-600" onClick={() => cancel(r)}><Ban className="h-3.5 w-3.5" /></button>) },
        ]} />
      {open && <VoucherForm onClose={() => setOpen(false)} onSaved={() => { setOpen(false); setReloadKey((k) => k + 1); }} />}
    </div>
  );
}

function VoucherForm({ onClose, onSaved }) {
  const blank = () => ({ acc: null, debit: '', credit: '' });
  const [f, setF] = useState({ type: 'journal', date: isoDate(), narration: '', lines: [blank(), blank()] });
  const [busy, setBusy] = useState(false);
  const dr = f.lines.reduce((a, l) => a + (Number(l.debit) || 0), 0);
  const cr = f.lines.reduce((a, l) => a + (Number(l.credit) || 0), 0);
  const setLine = (i, patch) => setF({ ...f, lines: f.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const save = async () => {
    setBusy(true);
    try {
      await post('/ledger/vouchers', { type: f.type, date: f.date, narration: f.narration, lines: f.lines.filter((l) => l.acc).map((l) => ({ key: l.acc.value, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0 })) });
      toast.success('Voucher saved');
      onSaved();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="New voucher" size="xl" closeOnBackdrop={false}
      footer={<><span className={clsx('mr-auto text-sm font-semibold', Math.abs(dr - cr) < 0.005 && dr > 0 ? 'text-emerald-600' : 'text-rose-600')}>Dr {inr(dr)} · Cr {inr(cr)}{Math.abs(dr - cr) >= 0.005 && ` · difference ${inr(abs(dr - cr))}`}</span>
        <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={busy} onClick={save}>Save voucher</button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Select label="Type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} options={VTYPES} />
        <Input label="Date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
        <Input label="Narration" value={f.narration} onChange={(e) => setF({ ...f, narration: e.target.value })} placeholder="e.g. Cash deposited in bank" />
      </div>
      <table className="tbl mt-4">
        <thead><tr><th>Ledger</th><th className="num w-36">Debit</th><th className="num w-36">Credit</th><th className="w-10" /></tr></thead>
        <tbody>
          {f.lines.map((l, i) => (
            <tr key={i}>
              <td><AsyncSelect value={l.acc?.value} displayValue={l.acc?.label} onChange={(o) => setLine(i, { acc: o })} fetcher={fetchLedgers} placeholder="Choose ledger…" /></td>
              <td><input type="number" min={0} step="0.01" className="input text-right" value={l.debit} onChange={(e) => setLine(i, { debit: e.target.value, credit: '' })} /></td>
              <td><input type="number" min={0} step="0.01" className="input text-right" value={l.credit} onChange={(e) => setLine(i, { credit: e.target.value, debit: '' })} /></td>
              <td>{f.lines.length > 2 && <button type="button" className="btn-ghost btn-sm" onClick={() => setF({ ...f, lines: f.lines.filter((_, j) => j !== i) })}><Trash2 className="h-3.5 w-3.5" /></button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => setF({ ...f, lines: [...f.lines, blank()] })}><Plus className="h-4 w-4" /> Add line</button>
      <p className="mt-3 text-xs text-ink-500">Examples: Owner puts money in → Dr Cash, Cr Capital. Cash deposited in bank (Contra) → Dr Bank, Cr Cash. Owner takes money → Dr Drawings, Cr Cash. Customers and suppliers are settled from Accounts → Payments.</p>
    </Modal>
  );
}

/* ---------- ledger statement ---------- */
export function LedgerStatement() {
  const [sp, setSp] = useSearchParams();
  const [acc, setAcc] = useState(sp.get('key') ? { value: sp.get('key'), label: sp.get('name') || sp.get('key') } : { value: 'sys:cash', label: 'Cash in Hand' });
  const [range, setRange] = useState(fyRange());
  const { data, loading, reload } = useLoad(acc ? '/ledger/statement' : null, { key: acc?.value, ...range });
  const pc = usePrintCtx();
  const choose = (o) => { setAcc(o); if (o) setSp({ key: o.value, name: o.label }); };
  const print = () => data && printHtml(simpleDocHtml({
    title: `Ledger: ${data.name}`, company: pc.company, subtitle: pc.subtitle,
    meta: [['Group', data.groupName], ['Period', `${fdate(range.from)} to ${fdate(range.to)}`], ['Opening', drcr(data.opening)]],
    columns: [{ key: 'd', label: 'Date' }, { key: 'type', label: 'Type' }, { key: 'no', label: 'No' }, { key: 'narration', label: 'Particulars' }, { key: 'against', label: 'Against' }, { key: 'dr', label: 'Debit', right: true }, { key: 'cr', label: 'Credit', right: true }, { key: 'bal', label: 'Balance', right: true }],
    rows: data.rows.map((r) => ({ ...r, d: fdate(r.date), dr: amt(r.debit), cr: amt(r.credit), bal: drcr(r.balance) })),
    totals: [['Total debit', inr(data.totals.debit)], ['Total credit', inr(data.totals.credit)], ['Closing balance', drcr(data.closing)]],
  }));
  return (
    <div>
      <PageHeader icon={BookOpen} title="Ledger" subtitle="Statement of any ledger: cash book, bank book, customer, supplier, expense, salary, GST…" actions={<button type="button" className="btn-secondary" onClick={print} disabled={!data}><Printer className="h-4 w-4" /> Print</button>} />
      <div className="card">
        <div className="flex flex-wrap items-end gap-2 border-b border-ink-100 p-3 dark:border-ink-800">
          <div className="w-72"><AsyncSelect value={acc?.value} displayValue={acc?.label} onChange={choose} fetcher={fetchLedgers} placeholder="Choose ledger…" allowClear={false} /></div>
          <DateRange {...range} onChange={setRange} />
          {[['sys:cash', 'Cash Book'], ['sys:bank', 'Bank Book'], ['sys:output_gst', 'Output GST'], ['sys:input_gst', 'Input GST']].map(([k, l]) => <button key={k} type="button" className="btn-ghost btn-sm" onClick={() => choose({ value: k, label: l })}>{l}</button>)}
          <div className="flex-1" /><RefreshBtn onClick={reload} loading={loading} />
        </div>
        {loading && !data ? <Loading /> : !data ? <Empty /> : (
          <div className="table-wrap max-h-[calc(100vh-260px)]">
            <table className="tbl">
              <thead><tr><th>Date</th><th>Type</th><th>No</th><th>Particulars</th><th>Against</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Balance</th></tr></thead>
              <tbody>
                <tr className="bg-ink-50 font-semibold dark:bg-ink-800"><td colSpan={7}>Opening balance</td><td className="num">{drcr(data.opening)}</td></tr>
                {data.rows.map((r, i) => (
                  <tr key={i}><td className="whitespace-nowrap">{fdate(r.date)}</td><td className="text-xs">{r.type}</td><td className="font-mono text-xs">{r.no}</td><td className="max-w-[320px] text-xs">{r.narration}</td><td className="max-w-[200px] truncate text-xs text-ink-500">{r.against}</td>
                    <td className="num">{amt(r.debit)}</td><td className="num">{amt(r.credit)}</td><td className="num font-semibold">{drcr(r.balance)}</td></tr>
                ))}
              </tbody>
              <tfoot><tr className="bg-ink-50 font-bold dark:bg-ink-800"><td colSpan={5}>Total · Closing balance</td><td className="num">{inr(data.totals.debit)}</td><td className="num">{inr(data.totals.credit)}</td><td className="num">{drcr(data.closing)}</td></tr></tfoot>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- day book ---------- */
export function DayBook() {
  const [range, setRange] = useState({ from: isoDate(), to: isoDate() });
  const { data, loading, reload } = useLoad('/ledger/day-book', range);
  const pc = usePrintCtx();
  const print = () => data && printHtml(simpleDocHtml({
    title: 'Day Book', company: pc.company, subtitle: pc.subtitle, meta: [['Period', `${fdate(range.from)} to ${fdate(range.to)}`], ['Vouchers', data.totals.count]],
    columns: [{ key: 'd', label: 'Date' }, { key: 'type', label: 'Type' }, { key: 'no', label: 'No' }, { key: 'particulars', label: 'Particulars' }, { key: 'dr', label: 'Debit', right: true }, { key: 'cr', label: 'Credit', right: true }],
    rows: data.vouchers.flatMap((v) => v.lines.map((l, i) => ({ d: i ? '' : fdate(v.date), type: i ? '' : v.type, no: i ? '' : v.no, particulars: `${l.debit ? 'Dr' : '   Cr'} ${l.name}`, dr: amt(l.debit), cr: amt(l.credit) }))),
    totals: [['Total', inr(data.totals.amount)]],
  }));
  return (
    <div>
      <PageHeader icon={CalendarDays} title="Day Book" subtitle="Every entry of the day with its Debit and Credit" actions={<button type="button" className="btn-secondary" onClick={print} disabled={!data}><Printer className="h-4 w-4" /> Print</button>} />
      <div className="card">
        <div className="flex items-center gap-2 border-b border-ink-100 p-3 dark:border-ink-800"><DateRange {...range} onChange={setRange} /><div className="flex-1" /><span className="text-sm text-ink-500">{data?.totals.count || 0} entries · {inr(data?.totals.amount)}</span><RefreshBtn onClick={reload} loading={loading} /></div>
        {loading && !data ? <Loading /> : !data?.vouchers.length ? <Empty title="No entries" /> : (
          <div className="table-wrap max-h-[calc(100vh-250px)]">
            <table className="tbl">
              <thead><tr><th>Date</th><th>Type</th><th>No</th><th>Particulars</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
              <tbody>
                {data.vouchers.map((v, vi) => v.lines.map((l, i) => (
                  <tr key={`${vi}-${i}`} className={clsx(i === 0 && 'border-t-2 border-ink-200 dark:border-ink-700')}>
                    <td className="whitespace-nowrap">{i === 0 && fdate(v.date)}</td><td className="text-xs">{i === 0 && v.type}</td><td className="font-mono text-xs">{i === 0 && v.no}</td>
                    <td className={clsx(!l.debit && 'pl-8')}>{l.debit ? 'Dr' : 'Cr'} {l.name}{i === v.lines.length - 1 && v.narration && <div className="text-[11px] italic text-ink-500">({v.narration})</div>}</td>
                    <td className="num">{amt(l.debit)}</td><td className="num">{amt(l.credit)}</td>
                  </tr>
                )))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- trial balance ---------- */
export function TrialBalance() {
  const [range, setRange] = useState(fyRange());
  const { data, loading, reload } = useLoad('/ledger/trial-balance', range);
  const pc = usePrintCtx();
  const groups = useMemo(() => {
    const m = new Map();
    (data?.rows || []).forEach((r) => { const g = m.get(r.groupName) || { name: r.groupName, rows: [], closing: 0 }; g.rows.push(r); g.closing += r.closing; m.set(r.groupName, g); });
    return [...m.values()];
  }, [data]);
  const print = () => data && printHtml(simpleDocHtml({
    title: 'Trial Balance', company: pc.company, subtitle: pc.subtitle, meta: [['Period', `${fdate(range.from)} to ${fdate(range.to)}`], ['Status', data.totals.difference ? `Difference ${inr(data.totals.difference)}` : 'Tallied']],
    columns: [{ key: 'name', label: 'Ledger' }, { key: 'groupName', label: 'Group' }, { key: 'op', label: 'Opening', right: true }, { key: 'dr', label: 'Debit', right: true }, { key: 'cr', label: 'Credit', right: true }, { key: 'cdr', label: 'Closing Dr', right: true }, { key: 'ccr', label: 'Closing Cr', right: true }],
    rows: data.rows.map((r) => ({ ...r, op: r.opening ? drcr(r.opening) : '', dr: amt(r.debit), cr: amt(r.credit), cdr: r.closing > 0 ? inr(r.closing) : '', ccr: r.closing < 0 ? inr(-r.closing) : '' })),
    totals: [['Debit', inr(data.totals.debit)], ['Credit', inr(data.totals.credit)], ['Closing Dr', inr(data.totals.closingDr)], ['Closing Cr', inr(data.totals.closingCr)]],
  }));
  return (
    <div>
      <PageHeader icon={Scale} title="Trial Balance" subtitle="Every ledger's Debit and Credit; the two totals must be equal" actions={<button type="button" className="btn-secondary" onClick={print} disabled={!data}><Printer className="h-4 w-4" /> Print</button>} />
      <div className="card">
        <div className="flex items-center gap-2 border-b border-ink-100 p-3 dark:border-ink-800"><DateRange {...range} onChange={setRange} /><div className="flex-1" />
          {data && <span className={clsx('rounded-lg px-3 py-1 text-sm font-bold', data.totals.difference ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700')}>{data.totals.difference ? `Difference ${inr(data.totals.difference)}` : 'Tallied ✓'}</span>}
          <RefreshBtn onClick={reload} loading={loading} /></div>
        {loading && !data ? <Loading /> : (
          <div className="table-wrap max-h-[calc(100vh-250px)]">
            <table className="tbl">
              <thead><tr><th>Ledger</th><th className="num">Opening</th><th className="num">Debit</th><th className="num">Credit</th><th className="num">Closing Dr</th><th className="num">Closing Cr</th></tr></thead>
              <tbody>
                {groups.map((g) => [
                  <tr key={g.name} className="bg-ink-50 font-bold dark:bg-ink-800"><td colSpan={4}>{g.name}</td><td className="num">{g.closing > 0 ? inr(g.closing) : ''}</td><td className="num">{g.closing < 0 ? inr(-g.closing) : ''}</td></tr>,
                  ...g.rows.map((r) => (
                    <tr key={r.key}><td className="pl-6"><Link className="text-brand-700 hover:underline dark:text-brand-300" to={`/accounts/ledger?key=${encodeURIComponent(r.key)}&name=${encodeURIComponent(r.name)}`}>{r.name}</Link></td>
                      <td className="num text-ink-500">{r.opening ? drcr(r.opening) : ''}</td><td className="num">{amt(r.debit)}</td><td className="num">{amt(r.credit)}</td>
                      <td className="num font-semibold">{r.closing > 0 ? inr(r.closing) : ''}</td><td className="num font-semibold">{r.closing < 0 ? inr(-r.closing) : ''}</td></tr>
                  )),
                ])}
              </tbody>
              {data && <tfoot><tr className="bg-ink-100 font-bold dark:bg-ink-800"><td>TOTAL</td><td /><td className="num">{inr(data.totals.debit)}</td><td className="num">{inr(data.totals.credit)}</td><td className="num">{inr(data.totals.closingDr)}</td><td className="num">{inr(data.totals.closingCr)}</td></tr></tfoot>}
            </table>
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-ink-500">Stock is valued separately (Profit &amp; Loss / Balance Sheet use opening and closing stock from the stock ledger).</p>
    </div>
  );
}

/* ---------- profit & loss ---------- */
const Section = ({ title, items, total, sign = 1 }) => (
  <>
    <tr className="bg-ink-50 font-bold dark:bg-ink-800"><td>{title}</td><td className="num">{inr(sign * total)}</td></tr>
    {items.map((r, i) => <tr key={i}><td className="pl-6">{r.key ? <Link className="hover:underline" to={`/accounts/ledger?key=${encodeURIComponent(r.key)}&name=${encodeURIComponent(r.name)}`}>{r.name}</Link> : r.name}</td><td className={clsx('num', r.amount < 0 && 'text-rose-600')}>{inr(r.amount)}</td></tr>)}
  </>
);
const tot = (l) => l.reduce((a, r) => a + r.amount, 0);

export function ProfitLossAc() {
  const [range, setRange] = useState(fyRange());
  const { data: d, loading, reload } = useLoad('/ledger/profit-loss', range);
  const pc = usePrintCtx();
  const flat = d ? [
    ['Sales (net of returns)', d.netSales], ...d.directIncomes.map((r) => [`Add: ${r.name}`, r.amount]),
    ['Opening stock', -d.openingStock], ...d.purchases.map((r) => [`Less: ${r.name}`, -r.amount]), ...d.directExpenses.map((r) => [`Less: ${r.name}`, -r.amount]), ['Add: Closing stock', d.closingStock],
    ['GROSS PROFIT', d.grossProfit], ...d.indirectIncomes.map((r) => [`Add: ${r.name}`, r.amount]), ...d.indirectExpenses.map((r) => [`Less: ${r.name}`, -r.amount]), ['NET PROFIT / (LOSS)', d.netProfit],
  ] : [];
  const print = () => d && printHtml(simpleDocHtml({ title: 'Profit & Loss Account', company: pc.company, subtitle: pc.subtitle, meta: [['Period', `${fdate(range.from)} to ${fdate(range.to)}`]], columns: [{ key: 'k', label: 'Particulars' }, { key: 'v', label: 'Amount', right: true }], rows: flat.map(([k, v]) => ({ k, v: inr(v) })) }));
  return (
    <div>
      <PageHeader icon={Landmark} title="Profit & Loss Account" subtitle="Trading account (sales − cost of goods) and expenses, from the books" actions={<button type="button" className="btn-secondary" onClick={print} disabled={!d}><Printer className="h-4 w-4" /> Print</button>} />
      <div className="card">
        <div className="flex items-center gap-2 border-b border-ink-100 p-3 dark:border-ink-800"><DateRange {...range} onChange={setRange} /><div className="flex-1" /><RefreshBtn onClick={reload} loading={loading} /></div>
        {loading && !d ? <Loading /> : d && (
          <div className="grid gap-4 p-4 lg:grid-cols-2">
            <table className="tbl">
              <tbody>
                <Section title="Sales (net)" items={d.sales} total={d.netSales} />
                {d.directIncomes.length > 0 && <Section title="Direct incomes" items={d.directIncomes} total={tot(d.directIncomes)} />}
                <tr className="bg-ink-50 font-bold dark:bg-ink-800"><td>Cost of goods sold</td><td className="num">{inr(d.cogs)}</td></tr>
                <tr><td className="pl-6">Opening stock</td><td className="num">{inr(d.openingStock)}</td></tr>
                {d.purchases.map((r, i) => <tr key={i}><td className="pl-6">{r.name}</td><td className="num">{inr(r.amount)}</td></tr>)}
                {d.directExpenses.map((r, i) => <tr key={`d${i}`}><td className="pl-6">{r.name}</td><td className="num">{inr(r.amount)}</td></tr>)}
                <tr><td className="pl-6">Less: Closing stock</td><td className="num">({inr(d.closingStock)})</td></tr>
                <tr className="bg-emerald-50 text-lg font-extrabold dark:bg-emerald-500/10"><td>Gross profit</td><td className={clsx('num', d.grossProfit < 0 && 'text-rose-600')}>{inr(d.grossProfit)}</td></tr>
              </tbody>
            </table>
            <table className="tbl">
              <tbody>
                <tr className="font-bold"><td>Gross profit</td><td className="num">{inr(d.grossProfit)}</td></tr>
                <Section title="Add: Indirect incomes" items={d.indirectIncomes} total={d.totalIndirectIncomes} />
                <Section title="Less: Indirect expenses" items={d.indirectExpenses} total={d.totalIndirectExpenses} />
                <tr className={clsx('text-lg font-extrabold', d.netProfit < 0 ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/10' : 'bg-emerald-50 dark:bg-emerald-500/10')}><td>{d.netProfit < 0 ? 'Net loss' : 'Net profit'}</td><td className="num">{inr(d.netProfit)}</td></tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- balance sheet ---------- */
export function BalanceSheet() {
  const [to, setTo] = useState(isoDate());
  const { data: d, loading, reload } = useLoad('/ledger/balance-sheet', { to });
  const pc = usePrintCtx();
  const side = (list) => list.flatMap((g) => [{ k: g.name, v: inr(g.total) }, ...g.items.map((r) => ({ k: `    ${r.name}`, v: inr(r.amount) }))]);
  const print = () => d && printHtml(simpleDocHtml({
    title: `Balance Sheet as on ${fdate(to)}`, company: pc.company, subtitle: pc.subtitle,
    columns: [{ key: 'k', label: 'Particulars' }, { key: 'v', label: 'Amount', right: true }],
    rows: [{ k: 'LIABILITIES', v: '' }, ...side(d.liabilities), { k: 'Total liabilities', v: inr(d.totals.liabilities) }, { k: 'ASSETS', v: '' }, ...side(d.assets), { k: 'Total assets', v: inr(d.totals.assets) }],
  }));
  const Col = ({ title, list, total }) => (
    <table className="tbl">
      <thead><tr><th>{title}</th><th className="num">Amount</th></tr></thead>
      <tbody>{list.map((g) => <Section key={g.group} title={g.name} items={g.items} total={g.total} />)}</tbody>
      <tfoot><tr className="bg-ink-100 text-base font-extrabold dark:bg-ink-800"><td>Total</td><td className="num">{inr(total)}</td></tr></tfoot>
    </table>
  );
  return (
    <div>
      <PageHeader icon={Landmark} title="Balance Sheet" subtitle="What the business owns and owes on a date" actions={<button type="button" className="btn-secondary" onClick={print} disabled={!d}><Printer className="h-4 w-4" /> Print</button>} />
      <div className="card">
        <div className="flex items-center gap-2 border-b border-ink-100 p-3 dark:border-ink-800"><label className="flex items-center gap-2 text-sm">As on <input type="date" className="input w-40" value={to} onChange={(e) => setTo(e.target.value)} /></label><div className="flex-1" />
          {d && <span className={clsx('rounded-lg px-3 py-1 text-sm font-bold', d.totals.difference ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700')}>{d.totals.difference ? `Difference ${inr(d.totals.difference)}` : 'Tallied ✓'}</span>}
          <RefreshBtn onClick={reload} loading={loading} /></div>
        {loading && !d ? <Loading /> : d && <div className="grid gap-4 p-4 lg:grid-cols-2"><Col title="Liabilities & Capital" list={d.liabilities} total={d.totals.liabilities} /><Col title="Assets" list={d.assets} total={d.totals.assets} /></div>}
      </div>
    </div>
  );
}

/* ---------- outstanding ---------- */
export function Outstanding() {
  const [tab, setTab] = useState('receivables');
  const { data, loading, reload } = useLoad(`/ledger/${tab}`, {}, [tab]);
  const pc = usePrintCtx();
  const isRec = tab === 'receivables';
  const buckets = ['0-30', '31-60', '61-90', '90+'];
  const print = () => data && printHtml(simpleDocHtml({
    title: isRec ? 'Customer Outstanding (Receivables)' : 'Supplier Outstanding (Payables)', company: pc.company, subtitle: pc.subtitle, meta: [['As on', fdate(new Date())]],
    columns: [{ key: 'name', label: isRec ? 'Customer' : 'Supplier' }, { key: 'mobile', label: 'Mobile' }, { key: 'bills', label: 'Bills', right: true }, ...buckets.map((b) => ({ key: b, label: `${b} days`, right: true })), ...(isRec ? [] : [{ key: 'onAccount', label: 'Opening / on account', right: true }]), { key: 'total', label: 'Total due', right: true }],
    rows: data.rows.map((r) => ({ ...r, ...Object.fromEntries(buckets.map((b) => [b, amt(r[b])])), onAccount: amt(r.onAccount), total: inr(r.total) })),
    totals: [['Total due', inr(data.totals.total)], ...(isRec ? [] : [['Opening / on account', inr(data.totals.onAccount)]])],
  }));
  return (
    <div>
      <PageHeader icon={Clock} title="Outstanding" subtitle="Who owes us (credit bills) and whom we owe (purchase bills), by age" actions={<button type="button" className="btn-secondary" onClick={print} disabled={!data}><Printer className="h-4 w-4" /> Print</button>} />
      <div className="mb-3"><Tabs value={tab} onChange={setTab} tabs={[{ value: 'receivables', label: 'Receivables (customers)' }, { value: 'payables', label: 'Payables (suppliers)' }]} /></div>
      <div className="card">
        <div className="flex items-center gap-2 border-b border-ink-100 p-3 dark:border-ink-800"><span className="text-sm">Total due: <b>{inr(data?.totals.total)}</b></span><div className="flex-1" /><RefreshBtn onClick={reload} loading={loading} /></div>
        {loading && !data ? <Loading /> : !data?.rows.length ? <Empty title="Nothing outstanding" /> : (
          <div className="table-wrap max-h-[calc(100vh-290px)]">
            <table className="tbl">
              <thead><tr><th>{isRec ? 'Customer' : 'Supplier'}</th><th className="num">Bills</th><th>Oldest</th>{buckets.map((b) => <th key={b} className="num">{b} days</th>)}{!isRec && <th className="num">Opening / on account</th>}<th className="num">Total due</th></tr></thead>
              <tbody>
                {data.rows.map((r, i) => (
                  <tr key={i}><td><div className="font-medium">{r.name}</div><div className="text-xs text-ink-500">{r.mobile}</div></td><td className="num">{r.bills}</td><td className="text-xs">{r.oldest ? fdate(r.oldest) : '-'}</td>
                    {buckets.map((b) => <td key={b} className={clsx('num', b === '90+' && r[b] && 'font-semibold text-rose-600')}>{amt(r[b])}</td>)}
                    {!isRec && <td className="num">{amt(r.onAccount)}</td>}<td className="num font-bold">{inr(r.total)}</td></tr>
                ))}
              </tbody>
              <tfoot><tr className="bg-ink-100 font-bold dark:bg-ink-800"><td>TOTAL</td><td className="num">{data.totals.bills}</td><td />{buckets.map((b) => <td key={b} className="num">{inr(data.totals[b])}</td>)}{!isRec && <td className="num">{inr(data.totals.onAccount)}</td>}<td className="num">{inr(data.totals.total)}</td></tr></tfoot>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

