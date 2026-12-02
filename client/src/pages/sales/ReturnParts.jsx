import { useState } from 'react';
import toast from 'react-hot-toast';
import { FileSearch, ScanBarcode, Trash2, CheckCircle2 } from 'lucide-react';
import { get, post, errMsg } from '../../lib/api';
import { Spinner } from '../../components/ui';
import { inr, fdatetime, round2, PAYMENT_LABELS } from '../../lib/format';

/** Loads an original bill by invoice number. */
export function InvoiceFinder({ onLoad, autoFocus = true }) {
  const [no, setNo] = useState('');
  const [busy, setBusy] = useState(false);
  const find = async (e) => {
    e?.preventDefault();
    if (!no.trim()) return;
    setBusy(true);
    try {
      const inv = await get(`/sales/invoice/${encodeURIComponent(no.trim())}`);
      if (inv.sale.status !== 'completed') toast.error('This bill is cancelled');
      onLoad(inv);
    } catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={find} className="card flex flex-wrap items-end gap-2 p-4">
      <label className="min-w-[260px] flex-1"><span className="label">Original bill / invoice number (scan the barcode on the receipt)</span>
        <input autoFocus={autoFocus} className="input py-2.5 font-mono text-base" placeholder="INV-2026-000123" value={no} onChange={(e) => setNo(e.target.value)} />
      </label>
      <button className="btn-primary py-2.5" disabled={busy}>{busy ? <Spinner className="h-4 w-4 text-white" /> : <FileSearch className="h-4 w-4" />} Load bill</button>
    </form>
  );
}

export function BillSummary({ inv }) {
  const s = inv.sale;
  return (
    <div className="grid gap-3 text-sm sm:grid-cols-4">
      <div><div className="label">Invoice</div><span className="font-mono font-semibold">{s.invoiceNumber}</span></div>
      <div><div className="label">Date</div>{fdatetime(s.createdAt)}</div>
      <div><div className="label">Customer</div>{s.customer?.name || 'Walk-in'} {s.customer?.mobile && <span className="text-ink-500">({s.customer.mobile})</span>}</div>
      <div><div className="label">Bill total</div><b>{inr(s.totals.grandTotal)}</b> <span className="text-ink-500">({inv.branch?.name})</span></div>
    </div>
  );
}

/** Table of sold items with return qty inputs; value = { [saleItemId]: qty } */
export function ReturnItemsTable({ items, value, onChange }) {
  const set = (id, q, max) => onChange({ ...value, [id]: Math.max(0, Math.min(max, Number(q) || 0)) });
  return (
    <div className="table-wrap rounded-lg border border-ink-100 dark:border-ink-800">
      <table className="tbl">
        <thead><tr><th>Product</th><th>Size</th><th>Color</th><th className="num">Sold</th><th className="num">Returned</th><th className="num">Unit value</th><th className="num w-36">Return qty</th><th className="num">Refund value</th></tr></thead>
        <tbody>
          {items.filter((i) => i.qty > 0).map((i) => {
            const max = i.qty - (i.returnedQty || 0);
            const unit = round2(i.amount / i.qty);
            const q = value[i._id] || 0;
            return (
              <tr key={i._id} className={max === 0 ? 'opacity-50' : ''}>
                <td className="font-medium">{i.productName}<div className="font-mono text-[11px] text-ink-500">{i.sku}</div></td>
                <td>{i.size}</td><td>{i.color}</td><td className="num">{i.qty}</td><td className="num">{i.returnedQty || 0}</td><td className="num">{inr(unit)}</td>
                <td className="num">
                  <div className="inline-flex items-center gap-1">
                    <input type="number" min={0} max={max} disabled={!max} className="input input-sm w-16 text-right" value={q || ''} placeholder="0" onChange={(e) => set(i._id, e.target.value, max)} />
                    <button type="button" className="btn-ghost btn-sm" disabled={!max} onClick={() => set(i._id, max, max)}>All</button>
                  </div>
                </td>
                <td className="num font-semibold">{q ? inr(round2(i.amount * (q / i.qty))) : '-'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export const returnValue = (items, sel) => round2(items.reduce((a, i) => a + (sel[i._id] ? (i.amount * sel[i._id]) / i.qty : 0), 0));

/**
 * Return without the original bill: scan / type the product code, set qty (and refund rate,
 * default the selling price). Stock goes back into this branch.
 */
export function NoBillReturn({ onDone }) {
  const [code, setCode] = useState('');
  const [lines, setLines] = useState([]);
  const [refundMode, setRefundMode] = useState('cash');
  const [reason, setReason] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState(false);

  const find = async (e) => {
    e?.preventDefault();
    const c = code.trim();
    if (!c) return;
    setFinding(true);
    try {
      const v = await get(`/barcodes/lookup/${encodeURIComponent(c)}`);
      setLines((ls) => (ls.some((l) => l._id === v._id)
        ? ls.map((l) => (l._id === v._id ? { ...l, qty: (Number(l.qty) || 0) + 1 } : l))
        : [...ls, { _id: v._id, productName: v.productName, sku: v.sku, size: v.size, color: v.color, rate: v.sellingPrice, qty: 1 }]));
      setCode('');
    } catch (err) { toast.error(errMsg(err)); } finally { setFinding(false); }
  };
  const upd = (id, k, val) => setLines((ls) => ls.map((l) => (l._id === id ? { ...l, [k]: val } : l)));
  const total = Math.round(round2(lines.reduce((a, l) => a + (Number(l.qty) || 0) * (Number(l.rate) || 0), 0)));

  const submit = async () => {
    const items = lines.filter((l) => Number(l.qty) > 0).map((l) => ({ variantId: l._id, qty: Number(l.qty), rate: Number(l.rate) || 0 }));
    if (!items.length) return toast.error('Scan a product to return');
    if (!reason.trim()) return toast.error('Enter a reason for the return');
    setBusy(true);
    try {
      const r = await post('/returns', { items, refundMode, reason, customerName });
      onDone(r);
      setLines([]); setReason(''); setCustomerName(''); setRefundMode('cash');
    } catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
    return null;
  };

  return (
    <div className="space-y-4">
      <form onSubmit={find} className="card flex flex-wrap items-end gap-2 p-4">
        <label className="min-w-[260px] flex-1"><span className="label">Product code / barcode / SKU (customer has no bill)</span>
          <input autoFocus className="input py-2.5 font-mono text-base" placeholder="Scan or type product code" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        <button className="btn-primary py-2.5" disabled={finding}>{finding ? <Spinner className="h-4 w-4 text-white" /> : <ScanBarcode className="h-4 w-4" />} Add</button>
      </form>
      {lines.length > 0 && (
        <div className="card card-pad space-y-4">
          <div className="table-wrap rounded-lg border border-ink-100 dark:border-ink-800">
            <table className="tbl">
              <thead><tr><th>Product</th><th>Size</th><th>Color</th><th className="num w-28">Qty</th><th className="num w-36">Refund rate</th><th className="num">Amount</th><th /></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l._id}>
                    <td className="font-medium">{l.productName}<div className="font-mono text-[11px] text-ink-500">{l.sku}</div></td>
                    <td>{l.size}</td><td>{l.color}</td>
                    <td className="num"><input type="number" min={1} className="input input-sm w-20 text-right" value={l.qty} onChange={(e) => upd(l._id, 'qty', Math.max(0, parseInt(e.target.value, 10) || 0))} /></td>
                    <td className="num"><input type="number" min={0} step="0.01" className="input input-sm w-28 text-right" value={l.rate} onChange={(e) => upd(l._id, 'rate', e.target.value)} /></td>
                    <td className="num font-semibold">{inr(round2((Number(l.qty) || 0) * (Number(l.rate) || 0)))}</td>
                    <td><button type="button" className="btn-ghost btn-sm" onClick={() => setLines((ls) => ls.filter((x) => x._id !== l._id))}><Trash2 className="h-3.5 w-3.5" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-4 md:grid-cols-[1fr_1fr_1fr_280px]">
            <label><span className="label">Refund mode</span>
              <select className="input" value={refundMode} onChange={(e) => setRefundMode(e.target.value)}>
                {['cash', 'card', 'upi', 'bank'].map((m) => <option key={m} value={m}>{PAYMENT_LABELS[m]}</option>)}
              </select>
            </label>
            <label><span className="label">Customer name (optional)</span><input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></label>
            <label><span className="label">Reason *</span><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="No bill, size issue, defect…" /></label>
            <div className="rounded-xl bg-ink-900 p-4 text-white">
              <div className="text-xs uppercase text-ink-400">Refund amount</div>
              <div className="text-3xl font-extrabold tabular-nums">{inr(total)}</div>
              <button type="button" className="btn-success mt-3 w-full" disabled={busy || !total} onClick={submit}><CheckCircle2 className="h-4 w-4" /> Complete return</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * No invoice number? Type / scan the product code: lists the bills that product was sold on
 * (works even when it is out of stock). Picking a bill loads it with that item ticked (qty 1).
 * onPlain(variant): optional, return it without a bill at its selling price.
 */
export function ProductBillFinder({ onLoad, onPlain }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const find = async (e) => {
    e?.preventDefault();
    const c = code.trim();
    if (!c) return;
    setBusy(true);
    try { setRes(await get(`/sales/by-product/${encodeURIComponent(c)}`)); } catch (err) { setRes(null); toast.error(errMsg(err)); } finally { setBusy(false); }
  };
  const pick = async (b) => {
    setBusy(true);
    try {
      const inv = await get(`/sales/invoice/${encodeURIComponent(b.invoiceNumber)}`);
      if (inv.sale.status !== 'completed') toast.error('This bill is cancelled');
      onLoad(inv, { [b.saleItemId]: 1 });
      setRes(null); setCode('');
    } catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  };
  const v = res?.variant;
  return (
    <div className="card space-y-3 p-4">
      <form onSubmit={find} className="flex flex-wrap items-end gap-2">
        <label className="min-w-[260px] flex-1"><span className="label">No bill number? Product code / barcode / SKU</span>
          <input className="input py-2.5 font-mono text-base" placeholder="Scan or type product code" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        <button className="btn-secondary py-2.5" disabled={busy}>{busy ? <Spinner className="h-4 w-4" /> : <ScanBarcode className="h-4 w-4" />} Find product</button>
      </form>
      {v && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ink-50 p-3 text-sm dark:bg-ink-800">
            <div><b>{v.productName}</b> {[v.size, v.color].filter(Boolean).join(' / ')} <span className="font-mono text-xs text-ink-500">{v.sku}</span> · Selling {inr(v.sellingPrice)} · MRP {inr(v.mrp)}</div>
            {onPlain && <button type="button" className="btn-secondary btn-sm" onClick={() => { onPlain(v); setRes(null); setCode(''); }}>Return without bill at {inr(v.sellingPrice)}</button>}
          </div>
          {res.bills.length ? (
            <div className="table-wrap rounded-lg border border-ink-100 dark:border-ink-800">
              <table className="tbl">
                <thead><tr><th>Invoice</th><th>Date</th><th>Customer</th><th className="num">Sold</th><th className="num">Returned</th><th className="num">Paid / pc</th><th /></tr></thead>
                <tbody>
                  {res.bills.map((b) => (
                    <tr key={b.saleItemId}>
                      <td className="font-mono text-xs font-semibold">{b.invoiceNumber}</td><td>{fdatetime(b.date)}</td>
                      <td>{b.customerName || 'Walk-in'} {b.customerMobile && <span className="text-ink-500">({b.customerMobile})</span>}</td>
                      <td className="num">{b.qty}</td><td className="num">{b.returnedQty}</td><td className="num">{inr(b.unitAmount)}</td>
                      <td><button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => pick(b)}>Use this bill</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <div className="text-sm text-ink-500">No bill with this product left to return.{onPlain ? ' Use "Return without bill" above.' : ''}</div>}
        </div>
      )}
    </div>
  );
}
