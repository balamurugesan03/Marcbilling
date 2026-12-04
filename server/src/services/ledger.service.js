// Accounts core: every bill, return, purchase, payment, expense, salary and manual voucher becomes
// double-entry lines (computed from the documents, so old data is included and nothing can drift).
// From these lines: ledgers, day book, trial balance, profit & loss and balance sheet.
const mongoose = require('mongoose');
const M = require('../models');
const ApiError = require('../utils/ApiError');
const { round2, escapeRegex, startOfDay, endOfDay, paginate } = require('../utils/common');
const { GROUPS, SYSTEM, MONEY_LEDGER } = require('../constants/accounts');
const { ownScope } = require('./branchCatalog.service');
const settingsService = require('./settings.service');
const audit = require('./audit.service');

const OPENING_DATE = new Date(0);
const VOUCHER_LABEL = { journal: 'Journal', contra: 'Contra', payment: 'Payment', receipt: 'Receipt' };
const PAY_LABEL = {
  sale: 'Bill receipt', sale_refund: 'Refund', sale_cancel: 'Bill cancelled', customer_receipt: 'Customer receipt',
  supplier_payment: 'Supplier payment', supplier_refund: 'Supplier refund',
};

const txScope = (req) => (req.branchId ? { branchId: req.branchId } : {});
const custKey = (id) => (id ? `cust:${id}` : 'cust:walkin');
const parseDate = (d, end = false) => (d ? (end ? endOfDay(d) : startOfDay(d)) : null);

/**
 * Which ledger a payment mode posts to: cash -> Cash in Hand; GPay / card / bank transfer -> the bank ledger chosen
 * for that branch (Chart of Accounts -> Payment modes), else the common Bank Account.
 */
async function moneyLedgerFn(req) {
  const map = (await settingsService.get(req.companyId)).accounts?.modeLedgers || {};
  return (mode, branchId) => (mode === 'cash' ? 'sys:cash' : map[String(branchId)]?.[mode] || MONEY_LEDGER(mode));
}
const usedForModes = async (companyId, key) => {
  const map = (await settingsService.get(companyId)).accounts?.modeLedgers || {};
  return Object.values(map).some((m) => Object.values(m || {}).includes(key));
};

/** All accounting lines dated up to `to` (signed amount: + Debit, - Credit). */
async function collectLines(req, to = new Date()) {
  const base = { companyId: req.companyId, ...txScope(req) };
  const money = await moneyLedgerFn(req);
  const out = [];
  const add = (v, key, amount) => {
    const a = round2(amount);
    if (a) out.push({ date: v.date, vid: v.vid, type: v.type, no: v.no, narration: v.narration, key, amount: a });
  };

  // sales bills: Dr customer, Cr sales / output GST / round-off; store credit and loyalty used on the bill
  for await (const s of M.Sale.find({ ...base, status: 'completed', createdAt: { $lte: to } })
    .select('createdAt invoiceNumber customerId customer totals payments').lean().cursor()) {
    const v = { date: s.createdAt, vid: `S${s._id}`, type: 'Sales', no: s.invoiceNumber, narration: `Bill ${s.invoiceNumber}${s.customer?.name ? ` · ${s.customer.name}` : ''}` };
    const party = custKey(s.customerId);
    const t = s.totals || {};
    add(v, party, t.grandTotal);
    add(v, 'sys:sales', -t.taxable);
    add(v, 'sys:output_gst', -t.totalTax);
    add(v, 'sys:round_off', -round2((t.grandTotal || 0) - (t.taxable || 0) - (t.totalTax || 0)));
    for (const p of s.payments || []) {
      if (p.mode === 'store_credit') { add(v, 'sys:store_credit', p.amount); add(v, party, -p.amount); }
      if (p.mode === 'loyalty') { add(v, 'sys:loyalty', p.amount); add(v, party, -p.amount); }
    }
  }

  // sales returns (Sales Return page / exchange): Dr sales returns + output GST, Cr customer
  for await (const r of M.SaleReturn.find({ ...base, createdAt: { $lte: to } })
    .select('createdAt returnNo invoiceNumber customerId customerName taxable totalTax refundAmount refundMode').lean().cursor()) {
    const v = { date: r.createdAt, vid: `R${r._id}`, type: 'Sales Return', no: r.returnNo, narration: `Return ${r.returnNo} against ${r.invoiceNumber || '-'}${r.customerName ? ` · ${r.customerName}` : ''}` };
    const party = custKey(r.customerId);
    add(v, 'sys:sales_return', r.taxable);
    add(v, 'sys:output_gst', r.totalTax);
    add(v, party, -r.refundAmount);
    add(v, 'sys:round_off', round2((r.refundAmount || 0) - (r.taxable || 0) - (r.totalTax || 0)));
    if (r.refundMode === 'store_credit') { add(v, party, r.refundAmount); add(v, 'sys:store_credit', -r.refundAmount); }
  }

  // exchange difference given as store credit
  for await (const e of M.Exchange.find({ ...base, settlement: 'store_credit', createdAt: { $lte: to } })
    .select('createdAt exchangeNo customerId difference').lean().cursor()) {
    const refund = Math.round(-(e.difference || 0));
    const v = { date: e.createdAt, vid: `X${e._id}`, type: 'Exchange', no: e.exchangeNo, narration: `Exchange ${e.exchangeNo}: store credit` };
    add(v, custKey(e.customerId), refund);
    add(v, 'sys:store_credit', -refund);
  }

  // every cash / bank movement
  for await (const p of M.Payment.find({ ...base, date: { $lte: to } })
    .select('date branchId paymentNo type direction mode amount partyType partyId partyName refNo').lean().cursor()) {
    const v = { date: p.date, vid: `P${p._id}`, type: PAY_LABEL[p.type] || 'Payment', no: p.paymentNo, narration: `${PAY_LABEL[p.type] || p.type} ${p.refNo || ''}${p.partyName ? ` · ${p.partyName}` : ''}`.trim() };
    const party = p.type.startsWith('supplier') ? `supp:${p.partyId}` : custKey(p.partyType === 'customer' ? p.partyId : null);
    const sign = p.direction === 'in' ? 1 : -1;
    add(v, money(p.mode, p.branchId), sign * p.amount);
    add(v, party, -sign * p.amount);
  }

  // purchases (received): Dr purchases + input GST, Cr supplier
  for await (const p of M.Purchase.find({ ...base, status: 'received', $or: [{ invoiceDate: { $lte: to } }, { invoiceDate: null, createdAt: { $lte: to } }] })
    .select('invoiceDate createdAt purchaseNo invoiceNumber supplierId supplierName totals').lean().cursor()) {
    const v = { date: p.invoiceDate || p.createdAt, vid: `U${p._id}`, type: 'Purchase', no: p.purchaseNo, narration: `Purchase ${p.purchaseNo}${p.invoiceNumber ? ` (inv ${p.invoiceNumber})` : ''} · ${p.supplierName || ''}` };
    const t = p.totals || {};
    add(v, 'sys:purchase', t.taxable);
    add(v, 'sys:input_gst', t.totalTax);
    add(v, `supp:${p.supplierId}`, -t.grandTotal);
    add(v, 'sys:round_off', round2((t.grandTotal || 0) - (t.taxable || 0) - (t.totalTax || 0)));
  }

  // purchase returns: Dr supplier, Cr purchase returns + input GST
  for await (const r of M.PurchaseReturn.find({ ...base, createdAt: { $lte: to } })
    .select('createdAt returnNo purchaseNo supplierId supplierName taxable totalTax amount').lean().cursor()) {
    const v = { date: r.createdAt, vid: `D${r._id}`, type: 'Purchase Return', no: r.returnNo, narration: `Purchase return ${r.returnNo} (${r.purchaseNo || ''}) · ${r.supplierName || ''}` };
    add(v, `supp:${r.supplierId}`, r.amount);
    add(v, 'sys:purchase_return', -r.taxable);
    add(v, 'sys:input_gst', -r.totalTax);
    add(v, 'sys:round_off', -round2((r.amount || 0) - (r.taxable || 0) - (r.totalTax || 0)));
  }

  // expenses: Dr expense head, Cr cash / bank
  for await (const e of M.Expense.find({ ...base, status: 'active', date: { $lte: to } })
    .select('date branchId expenseNo categoryId categoryName amount paymentMode paidTo notes').lean().cursor()) {
    const v = { date: e.date, vid: `E${e._id}`, type: 'Expense', no: e.expenseNo, narration: `${e.categoryName || 'Expense'}${e.paidTo ? ` · ${e.paidTo}` : ''}${e.notes ? ` · ${e.notes}` : ''}` };
    add(v, `exp:${e.categoryId}`, e.amount);
    add(v, money(e.paymentMode, e.branchId), -e.amount);
  }

  // cash put into / taken out of the counter drawer
  for await (const cs of M.CashSession.find({ ...base, 'movements.0': { $exists: true } }).select('sessionNo movements').lean().cursor()) {
    (cs.movements || []).forEach((m, i) => {
      if (new Date(m.at) > to) return;
      const v = { date: m.at, vid: `C${cs._id}-${i}`, type: m.type === 'in' ? 'Cash In' : 'Cash Out', no: cs.sessionNo, narration: `Counter cash ${m.type}${m.reason ? ` · ${m.reason}` : ''}` };
      const sign = m.type === 'in' ? 1 : -1;
      add(v, 'sys:cash', sign * m.amount);
      add(v, 'sys:counter_cash', -sign * m.amount);
    });
  }

  // manual vouchers
  for await (const j of M.Voucher.find({ ...base, status: 'active', date: { $lte: to } }).lean().cursor()) {
    const v = { date: j.date, vid: `V${j._id}`, type: VOUCHER_LABEL[j.type] || 'Journal', no: j.voucherNo, narration: j.narration || '' };
    j.lines.forEach((l) => add(v, l.key, (l.debit || 0) - (l.credit || 0)));
  }

  // salary: Dr salary, Cr advance recovered + cash / bank
  for await (const s of M.SalaryPayment.find({ ...base, status: 'active', paidOn: { $lte: to } }).lean().cursor()) {
    const v = { date: s.paidOn, vid: `W${s._id}`, type: 'Salary', no: s.slipNo, narration: `Salary ${s.month} · ${s.employeeName}` };
    add(v, 'sys:salary', (s.gross || 0) - (s.otherDeductions || 0));
    add(v, `emp:${s.employeeId}`, -(s.advanceDeduction || 0));
    add(v, money(s.paymentMode, s.branchId), -(s.net || 0));
  }

  // employee advances: Dr employee, Cr cash / bank
  for await (const a of M.EmployeeAdvance.find({ ...base, status: 'active', date: { $lte: to } }).lean().cursor()) {
    const v = { date: a.date, vid: `A${a._id}`, type: 'Advance', no: a.advanceNo, narration: `Advance · ${a.employeeName}${a.notes ? ` · ${a.notes}` : ''}` };
    add(v, `emp:${a.employeeId}`, a.amount);
    add(v, money(a.paymentMode, a.branchId), -a.amount);
  }

  // opening balances (ledgers, suppliers) and opening stock entered on products, balanced against "Opening Balance Difference"
  const ov = { date: OPENING_DATE, vid: 'OPEN', type: 'Opening', no: 'Opening', narration: 'Opening balance' };
  let openSum = 0;
  const accs = await M.Account.find({ companyId: req.companyId, ...(req.branchId ? { branchId: req.branchId } : {}), opening: { $ne: 0 } }).select('key opening').lean();
  accs.forEach((a) => { add(ov, a.key, a.opening); openSum += a.opening; });
  const sups = await M.Supplier.find({ companyId: req.companyId, ...(req.branchId ? { branchId: req.branchId } : {}), openingBalance: { $ne: 0 } }).select('openingBalance').lean();
  sups.forEach((s) => { add(ov, `supp:${s._id}`, -s.openingBalance); openSum -= s.openingBalance; });
  if (round2(openSum)) add(ov, 'sys:opening_diff', -openSum);
  const stockOpen = await M.StockLedger.aggregate([
    { $match: { companyId: new mongoose.Types.ObjectId(String(req.companyId)), ...txScope(req), type: 'opening', createdAt: { $lte: to } } },
    { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, date: { $min: '$createdAt' }, value: { $sum: { $multiply: ['$qty', { $ifNull: ['$costPrice', 0] }] } } } },
  ]);
  stockOpen.forEach((d) => {
    const v = { date: d.date, vid: `O${d._id}`, type: 'Opening Stock', no: d._id, narration: 'Opening stock entered on products' };
    add(v, 'sys:opening_stock', d.value);
    add(v, 'sys:opening_diff', -d.value);
  });

  return out;
}

/** Value of stock (qty × cost) on a date, from the stock ledger. */
async function stockValue(req, date) {
  if (!date) return 0;
  const [r] = await M.StockLedger.aggregate([
    { $match: { companyId: new mongoose.Types.ObjectId(String(req.companyId)), ...txScope(req), createdAt: { $lte: date } } },
    { $group: { _id: null, v: { $sum: { $multiply: ['$qty', { $ifNull: ['$costPrice', 0] }] } } } },
  ]);
  return round2(r?.v || 0);
}

/** key -> { name, group } for every ledger key given. */
async function ledgerInfo(req, keys) {
  const info = new Map();
  const ids = (p) => keys.filter((k) => k.startsWith(p)).map((k) => k.slice(p.length)).filter((x) => mongoose.isValidObjectId(x));
  const [accs, custs, sups, emps, cats] = await Promise.all([
    M.Account.find({ companyId: req.companyId, key: { $in: keys } }).lean(),
    M.Customer.find({ _id: { $in: ids('cust:') } }).select('name mobile').lean(),
    M.Supplier.find({ _id: { $in: ids('supp:') } }).select('name').lean(),
    M.Employee.find({ _id: { $in: ids('emp:') } }).select('name code').lean(),
    M.ExpenseCategory.find({ _id: { $in: ids('exp:') } }).select('name').lean(),
  ]);
  keys.forEach((k) => { if (SYSTEM[k]) info.set(k, { ...SYSTEM[k] }); });
  info.set('cust:walkin', { name: 'Walk-in / Cash Customers', group: 'sundry_debtors' });
  custs.forEach((c) => info.set(`cust:${c._id}`, { name: `${c.name}${c.mobile ? ` (${c.mobile})` : ''}`, group: 'sundry_debtors' }));
  sups.forEach((s) => info.set(`supp:${s._id}`, { name: s.name, group: 'sundry_creditors' }));
  emps.forEach((e) => info.set(`emp:${e._id}`, { name: `${e.name} (advance)`, group: 'loans_advances' }));
  cats.forEach((c) => info.set(`exp:${c._id}`, { name: c.name, group: 'indirect_expenses' }));
  // own ledgers, and a group chosen for an expense head
  accs.forEach((a) => {
    const cur = info.get(a.key);
    if (a.custom) info.set(a.key, { name: a.name, group: a.group, custom: true });
    else if (cur && a.group && a.key.startsWith('exp:')) info.set(a.key, { ...cur, group: a.group });
  });
  keys.forEach((k) => { if (!info.has(k)) info.set(k, { name: k, group: 'suspense' }); });
  return info;
}

function groupInfo(g) { return GROUPS[g] || GROUPS.suspense; }

/** Trial balance for a period: opening, debit, credit, closing per ledger. */
async function trialBalance(req, { from, to } = {}) {
  const f = parseDate(from);
  const t = parseDate(to, true) || endOfDay(new Date());
  const lines = await collectLines(req, t);
  const by = new Map();
  for (const l of lines) {
    const r = by.get(l.key) || { key: l.key, opening: 0, debit: 0, credit: 0 };
    if (f && new Date(l.date) < f) r.opening += l.amount;
    else if (l.amount > 0) r.debit += l.amount; else r.credit -= l.amount;
    by.set(l.key, r);
  }
  const info = await ledgerInfo(req, [...by.keys()]);
  const rows = [...by.values()].map((r) => {
    const i = info.get(r.key);
    const closing = round2(r.opening + r.debit - r.credit);
    return { key: r.key, name: i.name, group: i.group, groupName: groupInfo(i.group).name, nature: groupInfo(i.group).nature, order: groupInfo(i.group).order,
      opening: round2(r.opening), debit: round2(r.debit), credit: round2(r.credit), closing };
  }).filter((r) => r.opening || r.debit || r.credit || r.closing)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const s = (fn) => round2(rows.reduce((a, r) => a + fn(r), 0));
  const totals = {
    openingDr: s((r) => Math.max(r.opening, 0)), openingCr: s((r) => Math.max(-r.opening, 0)),
    debit: s((r) => r.debit), credit: s((r) => r.credit),
    closingDr: s((r) => Math.max(r.closing, 0)), closingCr: s((r) => Math.max(-r.closing, 0)),
  };
  totals.difference = round2(totals.closingDr - totals.closingCr);
  return { from: f, to: t, rows, totals };
}

/** One ledger's statement with running balance. */
async function ledger(req, key, { from, to } = {}) {
  if (!key) throw ApiError.badRequest('Choose a ledger');
  const f = parseDate(from);
  const t = parseDate(to, true) || endOfDay(new Date());
  const lines = await collectLines(req, t);
  const byV = new Map();
  lines.forEach((l) => { const a = byV.get(l.vid) || []; a.push(l); byV.set(l.vid, a); });
  const mine = lines.filter((l) => l.key === key).sort((a, b) => new Date(a.date) - new Date(b.date));
  const others = [...new Set(mine.flatMap((l) => byV.get(l.vid).filter((o) => o.key !== key).map((o) => o.key)))];
  const info = await ledgerInfo(req, [key, ...others]);
  let opening = 0;
  let bal = 0;
  const rows = [];
  for (const l of mine) {
    if (f && new Date(l.date) < f) { opening += l.amount; bal += l.amount; continue; }
    bal += l.amount;
    const against = [...new Set(byV.get(l.vid).filter((o) => o.key !== key && Math.sign(o.amount) !== Math.sign(l.amount)).map((o) => info.get(o.key)?.name))].join(', ');
    rows.push({ date: l.date, type: l.type, no: l.no, narration: l.narration, against, debit: l.amount > 0 ? l.amount : 0, credit: l.amount < 0 ? -l.amount : 0, balance: round2(bal) });
  }
  const i = info.get(key);
  return {
    key, name: i.name, group: i.group, groupName: groupInfo(i.group).name, from: f, to: t, opening: round2(opening), rows,
    totals: { debit: round2(rows.reduce((a, r) => a + r.debit, 0)), credit: round2(rows.reduce((a, r) => a + r.credit, 0)) }, closing: round2(bal),
  };
}

/** Day book: every voucher in the period with its Dr / Cr lines. */
async function dayBook(req, { from, to } = {}) {
  const f = parseDate(from) || startOfDay(new Date());
  const t = parseDate(to, true) || endOfDay(new Date());
  const lines = (await collectLines(req, t)).filter((l) => new Date(l.date) >= f);
  const info = await ledgerInfo(req, [...new Set(lines.map((l) => l.key))]);
  const byV = new Map();
  lines.forEach((l) => {
    const v = byV.get(l.vid) || { date: l.date, type: l.type, no: l.no, narration: l.narration, lines: [], amount: 0 };
    v.lines.push({ name: info.get(l.key).name, key: l.key, debit: l.amount > 0 ? l.amount : 0, credit: l.amount < 0 ? -l.amount : 0 });
    if (l.amount > 0) v.amount = round2(v.amount + l.amount);
    byV.set(l.vid, v);
  });
  const vouchers = [...byV.values()].sort((a, b) => new Date(a.date) - new Date(b.date));
  return { from: f, to: t, vouchers, totals: { count: vouchers.length, amount: round2(vouchers.reduce((a, v) => a + v.amount, 0)) } };
}

/** Balances per ledger for lines in [f, t] (f null = from the start). */
async function balances(req, f, t) {
  const lines = await collectLines(req, t);
  const by = new Map();
  lines.forEach((l) => { if (!f || new Date(l.date) >= f) by.set(l.key, (by.get(l.key) || 0) + l.amount); });
  const info = await ledgerInfo(req, [...by.keys()]);
  return [...by.entries()].map(([key, amount]) => {
    const i = info.get(key);
    return { key, name: i.name, group: i.group, nature: groupInfo(i.group).nature, amount: round2(amount) };
  }).filter((r) => r.amount);
}

function plFrom(rows, openingStock, closingStock) {
  const pick = (g, sign) => rows.filter((r) => r.group === g).map((r) => ({ name: r.name, key: r.key, amount: round2(sign * r.amount) }));
  const total = (list) => round2(list.reduce((a, r) => a + r.amount, 0));
  const sales = pick('sales', -1);
  const directIncomes = pick('direct_incomes', -1);
  const purchases = pick('purchases', 1);
  const directExpenses = pick('direct_expenses', 1);
  const indirectIncomes = pick('indirect_incomes', -1);
  const indirectExpenses = pick('indirect_expenses', 1);
  const netSales = total(sales);
  const cogs = round2(openingStock + total(purchases) + total(directExpenses) - closingStock);
  const grossProfit = round2(netSales + total(directIncomes) - cogs);
  const netProfit = round2(grossProfit + total(indirectIncomes) - total(indirectExpenses));
  return {
    sales, netSales, directIncomes, purchases, directExpenses, openingStock, closingStock, cogs, grossProfit,
    indirectIncomes, indirectExpenses, totalIndirectIncomes: total(indirectIncomes), totalIndirectExpenses: total(indirectExpenses), netProfit,
  };
}

/** Profit & loss for a period (trading account with opening / closing stock). */
async function profitLoss(req, { from, to } = {}) {
  const f = parseDate(from);
  const t = parseDate(to, true) || endOfDay(new Date());
  const rows = await balances(req, f, t);
  const openingStock = f ? await stockValue(req, new Date(f.getTime() - 1)) : 0;
  const closingStock = await stockValue(req, t);
  return { from: f, to: t, ...plFrom(rows, openingStock, closingStock) };
}

/** Balance sheet as on a date (profit = everything earned up to that date). */
async function balanceSheet(req, { to } = {}) {
  const t = parseDate(to, true) || endOfDay(new Date());
  const rows = await balances(req, null, t);
  const closingStock = await stockValue(req, t);
  const pl = plFrom(rows, 0, closingStock);
  const side = (nature, sign) => {
    const groups = Object.entries(GROUPS).filter(([, g]) => g.nature === nature).sort((a, b) => a[1].order - b[1].order);
    return groups.map(([g, gi]) => {
      const items = rows.filter((r) => r.group === g).map((r) => ({ name: r.name, key: r.key, amount: round2(sign * r.amount) }));
      if (g === 'stock_in_hand') items.unshift({ name: 'Closing Stock', key: null, amount: closingStock });
      return { group: g, name: gi.name, items, total: round2(items.reduce((a, r) => a + r.amount, 0)) };
    }).filter((x) => x.items.length);
  };
  const liabilities = side('liability', -1);
  liabilities.push({ group: 'pl', name: 'Profit & Loss A/c', items: [{ name: 'Net profit (up to this date)', amount: pl.netProfit }], total: pl.netProfit });
  const assets = side('asset', 1);
  const tl = round2(liabilities.reduce((a, g) => a + g.total, 0));
  const ta = round2(assets.reduce((a, g) => a + g.total, 0));
  return { to: t, liabilities, assets, totals: { liabilities: tl, assets: ta, difference: round2(ta - tl) } };
}

/* ---------- outstanding ---------- */
const AGE = [[0, 30, '0-30'], [31, 60, '31-60'], [61, 90, '61-90'], [91, 1e9, '90+']];
function ageBucket(date) {
  const days = Math.floor((Date.now() - new Date(date).getTime()) / 86400000);
  return AGE.find(([a, b]) => days >= a && days <= b)[2];
}

/** Customer receivables (credit bills not yet collected) with ageing. */
async function receivables(req) {
  const sales = await M.Sale.find({ companyId: req.companyId, ...txScope(req), status: 'completed', creditAmount: { $gt: 0 } })
    .select('customerId customer creditAmount createdAt invoiceNumber').lean();
  const by = new Map();
  sales.forEach((s) => {
    const k = String(s.customerId || 'walkin');
    const r = by.get(k) || { customerId: s.customerId, name: s.customer?.name || 'Walk-in', mobile: s.customer?.mobile || '', bills: 0, total: 0, '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0, oldest: s.createdAt };
    r.bills += 1;
    r.total = round2(r.total + s.creditAmount);
    const b = ageBucket(s.createdAt);
    r[b] = round2(r[b] + s.creditAmount);
    if (new Date(s.createdAt) < new Date(r.oldest)) r.oldest = s.createdAt;
    by.set(k, r);
  });
  const rows = [...by.values()].sort((a, b) => b.total - a.total);
  const totals = Object.fromEntries(['bills', 'total', '0-30', '31-60', '61-90', '90+'].map((k) => [k, round2(rows.reduce((a, r) => a + r[k], 0))]));
  return { rows, totals };
}

/** Supplier payables (purchase bills not yet paid) with ageing, plus amounts on account / opening. */
async function payables(req) {
  const purchases = await M.Purchase.find({ companyId: req.companyId, ...txScope(req), status: 'received', dueAmount: { $gt: 0 } })
    .select('supplierId supplierName dueAmount invoiceDate createdAt').lean();
  const by = new Map();
  purchases.forEach((p) => {
    const k = String(p.supplierId);
    const d = p.invoiceDate || p.createdAt;
    const r = by.get(k) || { supplierId: p.supplierId, name: p.supplierName, bills: 0, total: 0, '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0, oldest: d };
    r.bills += 1;
    r.total = round2(r.total + p.dueAmount);
    const b = ageBucket(d);
    r[b] = round2(r[b] + p.dueAmount);
    if (new Date(d) < new Date(r.oldest)) r.oldest = d;
    by.set(k, r);
  });
  const sups = await M.Supplier.find({ companyId: req.companyId, ...ownScope(req) }).select('name balance mobile').lean();
  sups.forEach((s) => {
    const r = by.get(String(s._id));
    if (r) { r.mobile = s.mobile; r.ledgerBalance = round2(s.balance); } else if (round2(s.balance) > 0) {
      by.set(String(s._id), { supplierId: s._id, name: s.name, mobile: s.mobile, bills: 0, total: 0, '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0, ledgerBalance: round2(s.balance) });
    }
  });
  const rows = [...by.values()].map((r) => ({ ...r, onAccount: round2((r.ledgerBalance ?? r.total) - r.total) })).sort((a, b) => b.total - a.total);
  const totals = Object.fromEntries(['bills', 'total', '0-30', '31-60', '61-90', '90+', 'onAccount'].map((k) => [k, round2(rows.reduce((a, r) => a + (r[k] || 0), 0))]));
  return { rows, totals };
}

/* ---------- chart of accounts ---------- */

/** Every ledger the user can post to (for pickers), optionally filtered by text. */
async function accountList(req, { search = '', limit = 50 } = {}) {
  const rx = search ? new RegExp(escapeRegex(search), 'i') : null;
  const m = (name) => !rx || rx.test(name);
  const out = Object.entries(SYSTEM).filter(([, s]) => m(s.name)).map(([key, s]) => ({ key, name: s.name, group: s.group }));
  const own = { companyId: req.companyId, ...ownScope(req) };
  const [accs, cats, emps, sups, custs] = await Promise.all([
    M.Account.find({ ...own, custom: true, active: true, ...(rx ? { name: rx } : {}) }).lean(),
    M.ExpenseCategory.find({ ...own, ...(rx ? { name: rx } : {}) }).select('name').lean(),
    M.Employee.find({ companyId: req.companyId, ...txScope(req), ...(rx ? { name: rx } : {}) }).select('name').lean(),
    M.Supplier.find({ ...own, ...(rx ? { name: rx } : {}) }).select('name').limit(limit).lean(),
    rx ? M.Customer.find({ ...own, $or: [{ name: rx }, { mobile: rx }] }).select('name mobile').limit(limit).lean() : [],
  ]);
  const groupOver = new Map((await M.Account.find({ companyId: req.companyId, key: { $in: cats.map((c) => `exp:${c._id}`) } }).select('key group').lean()).map((a) => [a.key, a.group]));
  accs.forEach((a) => out.push({ key: a.key, name: a.name, group: a.group, custom: true, opening: a.opening, notes: a.notes }));
  cats.forEach((c) => out.push({ key: `exp:${c._id}`, name: c.name, group: groupOver.get(`exp:${c._id}`) || 'indirect_expenses', kind: 'Expense head' }));
  emps.forEach((e) => out.push({ key: `emp:${e._id}`, name: `${e.name} (advance)`, group: 'loans_advances', kind: 'Employee' }));
  sups.forEach((s) => out.push({ key: `supp:${s._id}`, name: s.name, group: 'sundry_creditors', kind: 'Supplier' }));
  if (!rx || m('Walk-in / Cash Customers')) out.push({ key: 'cust:walkin', name: 'Walk-in / Cash Customers', group: 'sundry_debtors', kind: 'Customer' });
  custs.forEach((c) => out.push({ key: `cust:${c._id}`, name: `${c.name}${c.mobile ? ` (${c.mobile})` : ''}`, group: 'sundry_debtors', kind: 'Customer' }));
  return out.map((a) => ({ ...a, groupName: groupInfo(a.group).name }));
}

/** Chart of accounts with closing balances (today). */
async function chart(req) {
  const [list, tb] = await Promise.all([accountList(req), trialBalance(req, {})]);
  const bal = new Map(tb.rows.map((r) => [r.key, r.closing]));
  const seen = new Set(list.map((a) => a.key));
  // customers / suppliers etc. with a balance that the picker did not list
  tb.rows.filter((r) => !seen.has(r.key)).forEach((r) => list.push({ key: r.key, name: r.name, group: r.group, groupName: r.groupName }));
  const openings = new Map((await M.Account.find({ companyId: req.companyId, branchId: req.branchId || null }).select('key opening').lean()).map((a) => [a.key, a.opening]));
  const rows = list.map((a) => ({ ...a, opening: openings.get(a.key) || 0, balance: bal.get(a.key) || 0, order: groupInfo(a.group).order }))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  return { groups: Object.entries(GROUPS).map(([key, g]) => ({ key, ...g })), rows };
}

async function createAccount(req, data) {
  const name = String(data.name || '').trim();
  if (name.length < 2) throw ApiError.badRequest('Enter the ledger name');
  if (!GROUPS[data.group]) throw ApiError.badRequest('Choose the group');
  if (await M.Account.exists({ companyId: req.companyId, ...ownScope(req), custom: true, name: new RegExp(`^${escapeRegex(name)}$`, 'i') })) throw ApiError.conflict(`Ledger "${name}" already exists`);
  const _id = new mongoose.Types.ObjectId();
  const doc = await M.Account.create({
    _id, companyId: req.companyId, branchId: req.branchId || null, key: `acc:${_id}`, name, group: data.group, custom: true,
    opening: round2(Number(data.opening) || 0), notes: data.notes,
  });
  await audit.log(req, { action: 'ledger.create', entity: 'Account', entityId: doc._id, refNo: name, newValue: doc });
  return doc;
}

/** Rename / regroup an own ledger, set any ledger's opening balance, or move an expense head to another group. */
async function updateAccount(req, key, data) {
  if (key.startsWith('supp:')) throw ApiError.badRequest('A supplier\'s opening balance is set on the supplier');
  const own = key.startsWith('acc:');
  const filter = own ? { companyId: req.companyId, key } : { companyId: req.companyId, branchId: req.branchId || null, key };
  const set = {};
  if (data.opening !== undefined) set.opening = round2(Number(data.opening) || 0);
  if (own && ((data.group && data.group !== 'bank_accounts') || data.active === false) && await usedForModes(req.companyId, key)) {
    throw ApiError.badRequest('GPay / card / bank money goes to this ledger; change Payment modes in Chart of Accounts first');
  }
  if (own) {
    if (data.name) set.name = String(data.name).trim();
    if (data.group) { if (!GROUPS[data.group]) throw ApiError.badRequest('Invalid group'); set.group = data.group; }
    if (data.notes !== undefined) set.notes = data.notes;
    if (data.active !== undefined) set.active = Boolean(data.active);
  } else if (data.group && key.startsWith('exp:')) {
    if (!['indirect_expenses', 'direct_expenses'].includes(data.group)) throw ApiError.badRequest('An expense head can be a direct or indirect expense');
    set.group = data.group;
  }
  if (!own && !SYSTEM[key] && !/^(cust|emp|exp):/.test(key)) throw ApiError.badRequest('Unknown ledger');
  const before = await M.Account.findOne(filter).lean();
  if (own && !before) throw ApiError.notFound('Ledger not found');
  const doc = await M.Account.findOneAndUpdate(filter, { $set: set, $setOnInsert: { companyId: req.companyId, branchId: req.branchId || null, key } }, { new: true, upsert: !own }).lean();
  await audit.log(req, { action: 'ledger.update', entity: 'Account', entityId: doc._id, refNo: key, oldValue: before, newValue: doc });
  return doc;
}

async function deleteAccount(req, key) {
  const acc = await M.Account.findOne({ companyId: req.companyId, key, custom: true });
  if (!acc) throw ApiError.notFound('Ledger not found');
  if (acc.opening) throw ApiError.badRequest('Set its opening balance to 0 first');
  if (await usedForModes(req.companyId, key)) throw ApiError.badRequest('GPay / card / bank money goes to this ledger; change Payment modes in Chart of Accounts first');
  if (await M.Voucher.exists({ companyId: req.companyId, status: 'active', 'lines.key': key })) throw ApiError.badRequest('Ledger has entries; make it inactive instead');
  await acc.deleteOne();
  await audit.log(req, { action: 'ledger.delete', entity: 'Account', entityId: acc._id, refNo: acc.name });
}

/* ---------- vouchers ---------- */
async function createVoucher(req, data) {
  if (!req.branchId) throw ApiError.badRequest('Select a branch');
  const type = VOUCHER_LABEL[data.type] ? data.type : 'journal';
  const date = data.date ? new Date(data.date) : new Date();
  if (Number.isNaN(date.getTime())) throw ApiError.badRequest('Invalid date');
  const lines = (data.lines || []).map((l) => ({ key: String(l.key || ''), debit: round2(Number(l.debit) || 0), credit: round2(Number(l.credit) || 0) }))
    .filter((l) => l.key && (l.debit || l.credit));
  if (lines.length < 2) throw ApiError.badRequest('A voucher needs at least two lines');
  if (lines.some((l) => l.debit < 0 || l.credit < 0 || (l.debit && l.credit))) throw ApiError.badRequest('Each line is either Debit or Credit');
  const dr = round2(lines.reduce((a, l) => a + l.debit, 0));
  const cr = round2(lines.reduce((a, l) => a + l.credit, 0));
  if (!dr || dr !== cr) throw ApiError.badRequest(`Debit (₹${dr}) and Credit (₹${cr}) must be equal`);
  const info = await ledgerInfo(req, lines.map((l) => l.key));
  if (lines.some((l) => info.get(l.key).name === l.key)) throw ApiError.badRequest('Unknown ledger on a line');
  if (lines.some((l) => l.key.startsWith('supp:') || l.key.startsWith('cust:'))) {
    // keep the bill-wise outstanding in step: customers / suppliers are settled from Payments
    throw ApiError.badRequest('Customers and suppliers are settled from Accounts → Payments (customer receipt / supplier payment)');
  }
  if (type === 'contra' && lines.some((l) => !['cash_in_hand', 'bank_accounts'].includes(info.get(l.key).group))) throw ApiError.badRequest('Contra is only between cash and bank ledgers');
  const voucherNo = await settingsService.nextNumber(req.companyId, 'voucher', { branchId: req.branchId });
  const doc = await M.Voucher.create({
    companyId: req.companyId, branchId: req.branchId, voucherNo, type, date, narration: data.narration,
    lines: lines.map((l) => ({ ...l, name: info.get(l.key).name })), amount: dr, createdBy: req.user._id, createdByName: req.user.name,
  });
  await audit.log(req, { action: 'voucher.create', entity: 'Voucher', entityId: doc._id, refNo: voucherNo, newValue: doc });
  return doc;
}

async function listVouchers(req) {
  const q = req.query;
  const filter = { companyId: req.companyId, ...txScope(req) };
  if (q.type) filter.type = q.type;
  if (q.from || q.to) filter.date = { ...(q.from ? { $gte: startOfDay(q.from) } : {}), ...(q.to ? { $lte: endOfDay(q.to) } : {}) };
  if (q.search) { const rx = new RegExp(escapeRegex(q.search), 'i'); filter.$or = [{ voucherNo: rx }, { narration: rx }, { 'lines.name': rx }]; }
  return paginate(M.Voucher, filter, q, { defaultSort: { date: -1 } });
}

async function cancelVoucher(req, id, reason) {
  const v = await M.Voucher.findOne({ _id: id, companyId: req.companyId, ...txScope(req) });
  if (!v) throw ApiError.notFound('Voucher not found');
  if (v.status === 'cancelled') throw ApiError.badRequest('Already cancelled');
  v.status = 'cancelled';
  v.cancelReason = reason;
  await v.save();
  await audit.log(req, { action: 'voucher.cancel', entity: 'Voucher', entityId: v._id, refNo: v.voucherNo, newValue: { reason } });
  return v;
}

/* ---------- cash book / bank book ---------- */
const MONEY_GROUPS = ['cash_in_hand', 'bank_accounts'];
const dayOf = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };

/**
 * Cash book / bank book of one cash or bank ledger: opening, then day by day every receipt and payment with
 * the day's opening and closing; a summary by kind of entry; and the balance of every cash / bank ledger.
 */
async function moneyBook(req, { key = 'sys:cash', from, to } = {}) {
  const f = parseDate(from) || startOfDay(new Date());
  const t = parseDate(to, true) || endOfDay(new Date());
  const lines = await collectLines(req, t);
  const byV = new Map();
  const bal = new Map();
  lines.forEach((l) => {
    const a = byV.get(l.vid) || [];
    a.push(l);
    byV.set(l.vid, a);
    bal.set(l.key, (bal.get(l.key) || 0) + l.amount);
  });
  const info = await ledgerInfo(req, [...new Set([key, 'sys:cash', 'sys:bank', ...bal.keys()])]);
  // own bank / cash ledgers are listed even before their first entry
  const own = await M.Account.find({ companyId: req.companyId, ...ownScope(req), custom: true, active: true, group: { $in: MONEY_GROUPS } }).select('key name group').lean();
  own.forEach((a) => { if (!bal.has(a.key)) info.set(a.key, { name: a.name, group: a.group }); });
  if (!MONEY_GROUPS.includes(info.get(key)?.group)) throw ApiError.badRequest('Choose a cash or bank ledger');
  const accounts = [...new Set(['sys:cash', 'sys:bank', ...own.map((a) => a.key), ...bal.keys()])]
    .filter((k) => MONEY_GROUPS.includes(info.get(k)?.group))
    .map((k) => ({ key: k, name: info.get(k).name, group: info.get(k).group, balance: round2(bal.get(k) || 0) }));

  const mine = lines.filter((l) => l.key === key).sort((a, b) => new Date(a.date) - new Date(b.date));
  let opening = 0;
  const days = new Map();
  const kinds = new Map();
  for (const l of mine) {
    if (new Date(l.date) < f) { opening += l.amount; continue; }
    const k = dayOf(l.date);
    const d = days.get(k) || { date: k, rows: [], receipts: 0, payments: 0 };
    const against = [...new Set(byV.get(l.vid).filter((o) => o.key !== key && Math.sign(o.amount) !== Math.sign(l.amount)).map((o) => info.get(o.key)?.name))].join(', ');
    const receipt = l.amount > 0 ? l.amount : 0;
    const payment = l.amount < 0 ? -l.amount : 0;
    d.rows.push({ at: l.date, type: l.type, no: l.no, narration: l.narration, against, receipt, payment });
    d.receipts += receipt;
    d.payments += payment;
    days.set(k, d);
    const kd = kinds.get(l.type) || { type: l.type, count: 0, receipt: 0, payment: 0 };
    kd.count += 1;
    kd.receipt += receipt;
    kd.payment += payment;
    kinds.set(l.type, kd);
  }
  let run = round2(opening);
  const list = [...days.values()].map((d) => {
    const o = run;
    run = round2(run + d.receipts - d.payments);
    return { ...d, opening: o, receipts: round2(d.receipts), payments: round2(d.payments), closing: run };
  });
  const summary = [...kinds.values()].map((x) => ({ ...x, receipt: round2(x.receipt), payment: round2(x.payment) })).sort((a, b) => (b.receipt + b.payment) - (a.receipt + a.payment));
  return {
    key, name: info.get(key).name, group: info.get(key).group, from: f, to: t, opening: round2(opening), days: list, summary,
    totals: { receipts: round2(list.reduce((a, d) => a + d.receipts, 0)), payments: round2(list.reduce((a, d) => a + d.payments, 0)) },
    closing: run, accounts,
  };
}

/* ---------- payment mode -> bank ledger ---------- */
const bankLedgers = (req) => M.Account.find({ companyId: req.companyId, ...ownScope(req), custom: true, active: true, group: 'bank_accounts' }).select('key name').sort({ name: 1 }).lean();

async function getModeLedgers(req) {
  const s = await settingsService.get(req.companyId);
  const cur = (req.branchId && s.accounts?.modeLedgers?.[String(req.branchId)]) || {};
  return {
    branchSelected: Boolean(req.branchId),
    modes: { upi: cur.upi || 'sys:bank', card: cur.card || 'sys:bank', bank: cur.bank || 'sys:bank' },
    ledgers: [{ key: 'sys:bank', name: SYSTEM['sys:bank'].name }, ...(await bankLedgers(req))],
  };
}

async function setModeLedgers(req, data) {
  if (!req.branchId) throw ApiError.badRequest('Select a branch');
  const allowed = new Set(['sys:bank', ...(await bankLedgers(req)).map((b) => b.key)]);
  const val = {};
  for (const m of ['upi', 'card', 'bank']) {
    const k = data[m] || 'sys:bank';
    if (!allowed.has(k)) throw ApiError.badRequest('Choose a ledger of the Bank Accounts group');
    val[m] = k;
  }
  const before = (await settingsService.get(req.companyId)).accounts?.modeLedgers?.[String(req.branchId)];
  await M.Settings.updateOne({ companyId: req.companyId }, { $set: { [`accounts.modeLedgers.${req.branchId}`]: val } }, { upsert: true });
  settingsService.clearCache();
  await audit.log(req, { action: 'ledger.mode_ledgers', entity: 'Settings', refNo: 'Payment modes', oldValue: before, newValue: val });
  return getModeLedgers(req);
}

/* ---------- accounts check ---------- */
/**
 * Health check of the books: every entry balanced, trial balance tallied, customer / supplier / store-credit
 * balances on their screens equal to the books, cash never below zero, nothing left in suspense.
 */
async function accountsCheck(req) {
  const lines = await collectLines(req, endOfDay(new Date()));
  const byV = new Map();
  const bal = new Map();
  lines.forEach((l) => {
    const v = byV.get(l.vid) || { date: l.date, type: l.type, no: l.no, narration: l.narration, sum: 0 };
    v.sum += l.amount;
    byV.set(l.vid, v);
    bal.set(l.key, (bal.get(l.key) || 0) + l.amount);
  });
  const info = await ledgerInfo(req, [...bal.keys()]);
  const b = (k) => round2(bal.get(k) || 0);
  const checks = [];
  const add = (status, title, detail, items = []) => checks.push({ status, title, detail, items });

  // 1. every entry: Debit = Credit
  const unbalanced = [...byV.values()].filter((v) => Math.abs(v.sum) >= 0.01);
  add(unbalanced.length ? 'error' : 'ok', 'Every entry has equal Debit and Credit',
    unbalanced.length ? `${unbalanced.length} entries do not balance` : `${byV.size} entries checked`,
    unbalanced.slice(0, 100).map((v) => ({ name: `${v.type} ${v.no}`, note: v.narration, date: v.date, a: round2(v.sum) })));

  // 2. trial balance
  const diff = round2(lines.reduce((a, l) => a + l.amount, 0));
  add(Math.abs(diff) >= 0.01 ? 'error' : 'ok', 'Trial balance tallies (total Debit = total Credit)', Math.abs(diff) >= 0.01 ? `Difference ₹${diff}` : 'Tallied');

  // 3. ledgers the books could not name
  const unknown = [...bal.keys()].filter((k) => info.get(k)?.name === k && b(k));
  add(unknown.length ? 'error' : 'ok', 'Every entry posts to a known ledger', unknown.length ? `${unknown.length} unknown ledgers (deleted customer / supplier / expense head?)` : 'All ledgers known',
    unknown.map((k) => ({ name: k, a: b(k) })));

  // 4-6. party balances (the screens keep a running balance company-wide, so compare across all branches only)
  const branches = await M.Branch.countDocuments({ companyId: req.companyId });
  if (req.branchId && branches > 1) {
    add('skip', 'Customer, supplier and store-credit balances', 'Choose "All branches" to compare these with the books');
  } else {
    const custs = await M.Customer.find({ companyId: req.companyId }).select('name mobile outstanding storeCredit').lean();
    const custMis = [];
    const seen = new Set();
    custs.forEach((c) => {
      const k = `cust:${c._id}`;
      seen.add(k);
      const books = b(k);
      const screen = round2(c.outstanding || 0);
      if (Math.abs(books - screen) >= 1) custMis.push({ name: `${c.name}${c.mobile ? ` (${c.mobile})` : ''}`, books, screen, a: round2(books - screen) });
    });
    [...bal.keys()].filter((k) => k.startsWith('cust:') && k !== 'cust:walkin' && !seen.has(k) && Math.abs(b(k)) >= 1)
      .forEach((k) => custMis.push({ name: info.get(k).name, books: b(k), screen: 0, a: b(k) }));
    add(custMis.length ? 'warn' : 'ok', 'Customer outstanding = Sundry Debtors in books',
      custMis.length ? `${custMis.length} customers differ (books vs customer screen)` : `${custs.length} customers checked`, custMis);

    const sups = await M.Supplier.find({ companyId: req.companyId }).select('name balance').lean();
    const supMis = sups.map((s) => ({ name: s.name, books: round2(-b(`supp:${s._id}`)), screen: round2(s.balance || 0) }))
      .filter((s) => Math.abs(s.books - s.screen) >= 1).map((s) => ({ ...s, a: round2(s.books - s.screen) }));
    add(supMis.length ? 'warn' : 'ok', 'Supplier balance = Sundry Creditors in books',
      supMis.length ? `${supMis.length} suppliers differ (books vs supplier screen)` : `${sups.length} suppliers checked`, supMis);

    const scScreen = round2(custs.reduce((a, c) => a + (c.storeCredit || 0), 0));
    const scBooks = round2(-b('sys:store_credit'));
    add(Math.abs(scBooks - scScreen) >= 1 ? 'warn' : 'ok', 'Store credit (credit notes) = Customer Store Credit ledger',
      `Books ₹${scBooks} · customers ₹${scScreen}`);
  }

  // 7. walk-in customers should net to zero (they pay in full at the counter)
  const walkin = b('cust:walkin');
  add(Math.abs(walkin) >= 10 ? 'warn' : 'ok', 'Walk-in customers settled', Math.abs(walkin) >= 10
    ? `₹${walkin} left on Walk-in / Cash Customers (bills or refunds without a customer that were not fully paid)` : 'Nothing pending');

  // 8. cash never below zero
  const cashDays = new Map();
  lines.filter((l) => l.key === 'sys:cash').forEach((l) => { const k = dayOf(l.date); cashDays.set(k, (cashDays.get(k) || 0) + l.amount); });
  let run = 0;
  const negative = [];
  [...cashDays.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1)).forEach(([d, amount]) => { run = round2(run + amount); if (run < -0.005) negative.push({ name: d, date: d, a: run }); });
  add(negative.length ? 'warn' : 'ok', 'Cash in hand never below zero',
    negative.length ? `On ${negative.length} days the cash book closed below zero: enter the opening cash (Chart of Accounts → Cash in Hand) or money the owner put in (Journal: Dr Cash, Cr Capital)` : 'Cash balance OK every day',
    negative.slice(0, 60));

  // 9. suspense ledgers
  const susp = [['sys:opening_diff', 'Opening balances entered do not match each other; the difference waits in "Opening Balance Difference" (move it to Capital with a Journal once all openings are entered)'],
    ['sys:counter_cash', 'Counter cash in / out kept in "Counter Cash In / Out": pass a Journal to the right ledger (expense, drawings, capital) if it was not just moved between the drawer and the safe']];
  susp.forEach(([k, why]) => { if (Math.abs(b(k)) >= 1) add('info', info.get(k)?.name || SYSTEM[k].name, `₹${Math.abs(b(k))} ${b(k) > 0 ? 'Dr' : 'Cr'}. ${why}`); });

  const count = (s) => checks.filter((c) => c.status === s).length;
  return { checkedAt: new Date(), scope: req.branchId ? 'branch' : 'all', checks, summary: { ok: count('ok'), warn: count('warn'), error: count('error'), info: count('info') } };
}

module.exports = {
  collectLines, stockValue, trialBalance, ledger, dayBook, profitLoss, balanceSheet, receivables, payables,
  accountList, chart, createAccount, updateAccount, deleteAccount, createVoucher, listVouchers, cancelVoucher,
  moneyBook, getModeLedgers, setModeLedgers, accountsCheck,
};
