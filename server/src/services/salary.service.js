// Employees, advances and monthly salary (with unpaid-leave cut and advance recovery).
const M = require('../models');
const ApiError = require('../utils/ApiError');
const { round2, escapeRegex, paginate, pick } = require('../utils/common');
const settingsService = require('./settings.service');
const audit = require('./audit.service');

const MODES = ['cash', 'bank', 'upi', 'card'];
const scope = (req) => (req.branchId ? { branchId: req.branchId } : {});
const MONTH_RX = /^\d{4}-(0[1-9]|1[0-2])$/;
const daysIn = (month) => { const [y, m] = month.split('-').map(Number); return new Date(y, m, 0).getDate(); };
const needBranch = (req) => { if (!req.branchId) throw ApiError.badRequest('Select a branch'); };

async function findEmployee(req, id) {
  const e = await M.Employee.findOne({ _id: id, companyId: req.companyId, ...scope(req) });
  if (!e) throw ApiError.notFound('Employee not found');
  return e;
}

/* ---------- employees ---------- */
const EMP_FIELDS = ['name', 'mobile', 'designation', 'joinDate', 'monthlySalary', 'address', 'bankDetails', 'notes', 'active'];
function cleanEmployee(data) {
  const d = pick(data, EMP_FIELDS);
  if (d.name !== undefined) { d.name = String(d.name).trim(); if (d.name.length < 2) throw ApiError.badRequest('Enter the employee name'); }
  if (d.monthlySalary !== undefined) { d.monthlySalary = round2(Number(d.monthlySalary)); if (!(d.monthlySalary >= 0)) throw ApiError.badRequest('Enter the monthly salary'); }
  if (d.joinDate === '') d.joinDate = null;
  return d;
}

async function listEmployees(req) {
  const q = req.query;
  const filter = { companyId: req.companyId, ...scope(req) };
  if (q.active) filter.active = q.active === 'true';
  if (q.search) { const rx = new RegExp(escapeRegex(q.search), 'i'); filter.$or = [{ name: rx }, { code: rx }, { mobile: rx }, { designation: rx }]; }
  const res = await paginate(M.Employee, filter, { ...q, limit: q.limit || 200 }, { defaultSort: { name: 1 }, populate: { path: 'branchId', select: 'name' } });
  const bal = await advanceBalances(req, res.items.map((e) => e._id));
  res.items = res.items.map((e) => ({ ...e, advanceBalance: bal.get(String(e._id)) || 0 }));
  return res;
}

async function createEmployee(req, data) {
  needBranch(req);
  const d = cleanEmployee(data);
  if (!d.name || d.monthlySalary === undefined) throw ApiError.badRequest('Name and monthly salary are required');
  const code = await settingsService.nextNumber(req.companyId, 'employee', { branchId: req.branchId });
  const doc = await M.Employee.create({ ...d, code, companyId: req.companyId, branchId: req.branchId });
  await audit.log(req, { action: 'employee.create', entity: 'Employee', entityId: doc._id, refNo: code, newValue: doc });
  return doc;
}

async function updateEmployee(req, id, data) {
  const e = await findEmployee(req, id);
  const before = e.toObject();
  Object.assign(e, cleanEmployee(data));
  await e.save();
  await audit.log(req, { action: 'employee.update', entity: 'Employee', entityId: e._id, refNo: e.code, oldValue: before, newValue: e.toObject() });
  return e;
}

/* ---------- advances ---------- */
async function advanceBalances(req, ids) {
  const match = { companyId: req.companyId, employeeId: { $in: ids }, status: 'active' };
  const [adv, ded] = await Promise.all([
    M.EmployeeAdvance.aggregate([{ $match: match }, { $group: { _id: '$employeeId', v: { $sum: '$amount' } } }]),
    M.SalaryPayment.aggregate([{ $match: match }, { $group: { _id: '$employeeId', v: { $sum: '$advanceDeduction' } } }]),
  ]);
  const m = new Map(adv.map((a) => [String(a._id), a.v]));
  ded.forEach((d) => m.set(String(d._id), (m.get(String(d._id)) || 0) - d.v));
  m.forEach((v, k) => m.set(k, round2(v)));
  return m;
}

async function listAdvances(req) {
  const q = req.query;
  const filter = { companyId: req.companyId, ...scope(req) };
  if (q.employeeId) filter.employeeId = q.employeeId;
  return paginate(M.EmployeeAdvance, filter, q, { defaultSort: { date: -1 } });
}

async function createAdvance(req, data) {
  needBranch(req);
  const e = await findEmployee(req, data.employeeId);
  const amount = round2(Number(data.amount));
  if (!(amount > 0)) throw ApiError.badRequest('Enter the advance amount');
  const paymentMode = MODES.includes(data.paymentMode) ? data.paymentMode : 'cash';
  const advanceNo = await settingsService.nextNumber(req.companyId, 'advance', { branchId: req.branchId });
  const doc = await M.EmployeeAdvance.create({
    companyId: req.companyId, branchId: req.branchId, advanceNo, employeeId: e._id, employeeName: e.name,
    date: data.date ? new Date(data.date) : new Date(), amount, paymentMode, notes: data.notes, createdBy: req.user._id, createdByName: req.user.name,
  });
  await audit.log(req, { action: 'advance.create', entity: 'EmployeeAdvance', entityId: doc._id, refNo: advanceNo, newValue: doc });
  return doc;
}

async function cancelAdvance(req, id) {
  const a = await M.EmployeeAdvance.findOne({ _id: id, companyId: req.companyId, ...scope(req) });
  if (!a) throw ApiError.notFound('Advance not found');
  if (a.status === 'cancelled') throw ApiError.badRequest('Already cancelled');
  const bal = (await advanceBalances(req, [a.employeeId])).get(String(a.employeeId)) || 0;
  if (bal - a.amount < -0.001) throw ApiError.badRequest('This advance was already recovered from salary; cancel that salary first');
  a.status = 'cancelled';
  await a.save();
  await audit.log(req, { action: 'advance.cancel', entity: 'EmployeeAdvance', entityId: a._id, refNo: a.advanceNo });
  return a;
}

/* ---------- salary ---------- */
function compute({ monthlySalary, workingDays, leaveDays = 0, allowances = 0, bonus = 0, otherDeductions = 0, advanceDeduction = 0 }) {
  const leaveCut = workingDays > 0 ? round2((monthlySalary / workingDays) * leaveDays) : 0;
  const gross = round2(monthlySalary - leaveCut + allowances + bonus);
  const net = round2(gross - otherDeductions - advanceDeduction);
  return { leaveCut, gross, net };
}

/** Month sheet: every active employee with this month's slip (paid) or the default figures (to pay). */
async function month(req) {
  const m = String(req.query.month || '');
  if (!MONTH_RX.test(m)) throw ApiError.badRequest('Choose a month');
  const emps = await M.Employee.find({ companyId: req.companyId, ...scope(req), active: true }).sort({ name: 1 }).lean();
  const slips = await M.SalaryPayment.find({ companyId: req.companyId, ...scope(req), month: m, status: 'active' }).lean();
  const sm = new Map(slips.map((s) => [String(s.employeeId), s]));
  const bal = await advanceBalances(req, emps.map((e) => e._id));
  const wd = daysIn(m);
  const rows = emps.map((e) => {
    const s = sm.get(String(e._id));
    if (s) return { employeeId: e._id, name: e.name, code: e.code, designation: e.designation, paid: true, slip: s, advanceBalance: bal.get(String(e._id)) || 0 };
    // advance due is recovered from this month's salary by default (up to the salary)
    const advanceBalance = bal.get(String(e._id)) || 0;
    const advanceDeduction = round2(Math.max(0, Math.min(advanceBalance, e.monthlySalary)));
    return {
      employeeId: e._id, name: e.name, code: e.code, designation: e.designation, paid: false, advanceBalance,
      monthlySalary: e.monthlySalary, workingDays: wd, leaveDays: 0, fullDayLeaves: 0, halfDayLeaves: 0, allowances: 0, bonus: 0, otherDeductions: 0, advanceDeduction,
      ...compute({ monthlySalary: e.monthlySalary, workingDays: wd, advanceDeduction }),
    };
  });
  // slips of employees made inactive later still show
  slips.filter((s) => !emps.some((e) => String(e._id) === String(s.employeeId))).forEach((s) => rows.push({ employeeId: s.employeeId, name: s.employeeName, code: s.employeeCode, paid: true, slip: s }));
  const paid = slips;
  const totals = {
    employees: rows.length, paid: paid.length,
    gross: round2(paid.reduce((a, s) => a + s.gross, 0)), net: round2(paid.reduce((a, s) => a + s.net, 0)),
    advanceDeduction: round2(paid.reduce((a, s) => a + s.advanceDeduction, 0)),
  };
  return { month: m, workingDays: wd, rows, totals };
}

async function pay(req, data) {
  needBranch(req);
  const e = await findEmployee(req, data.employeeId);
  const m = String(data.month || '');
  if (!MONTH_RX.test(m)) throw ApiError.badRequest('Choose a month');
  if (await M.SalaryPayment.exists({ companyId: req.companyId, employeeId: e._id, month: m, status: 'active' })) throw ApiError.conflict(`${e.name}'s salary for ${m} is already paid`);
  const n = (v) => round2(Number(v) || 0);
  const workingDays = Number(data.workingDays) || daysIn(m);
  // leave comes as full days + half days; older clients may still send leaveDays alone
  const split = data.fullDayLeaves !== undefined || data.halfDayLeaves !== undefined;
  const fullDayLeaves = split ? n(data.fullDayLeaves) : n(data.leaveDays);
  const halfDayLeaves = split ? n(data.halfDayLeaves) : 0;
  if (fullDayLeaves < 0 || halfDayLeaves < 0 || !Number.isInteger(halfDayLeaves)) throw ApiError.badRequest('Enter leave days correctly');
  const leaveDays = round2(fullDayLeaves + halfDayLeaves * 0.5);
  if (workingDays < 1 || workingDays > 31) throw ApiError.badRequest('Working days must be 1 to 31');
  if (leaveDays > workingDays) throw ApiError.badRequest('Leave days cannot be more than working days');
  const allowances = n(data.allowances);
  const bonus = n(data.bonus);
  const otherDeductions = n(data.otherDeductions);
  const advanceDeduction = n(data.advanceDeduction);
  if ([allowances, bonus, otherDeductions, advanceDeduction].some((x) => x < 0)) throw ApiError.badRequest('Amounts cannot be negative');
  const bal = (await advanceBalances(req, [e._id])).get(String(e._id)) || 0;
  if (advanceDeduction > bal + 0.001) throw ApiError.badRequest(`Advance balance is only ₹${bal}`);
  const monthlySalary = data.monthlySalary !== undefined ? n(data.monthlySalary) : e.monthlySalary;
  const c = compute({ monthlySalary, workingDays, leaveDays, allowances, bonus, otherDeductions, advanceDeduction });
  if (c.net < 0) throw ApiError.badRequest('Deductions are more than the salary');
  const slipNo = await settingsService.nextNumber(req.companyId, 'salary', { branchId: req.branchId });
  const doc = await M.SalaryPayment.create({
    companyId: req.companyId, branchId: req.branchId, slipNo, employeeId: e._id, employeeName: e.name, employeeCode: e.code, designation: e.designation,
    month: m, monthlySalary, workingDays, presentDays: round2(workingDays - leaveDays), fullDayLeaves, halfDayLeaves, leaveDays, allowances, bonus, otherDeductions, advanceDeduction, ...c,
    paymentMode: MODES.includes(data.paymentMode) ? data.paymentMode : 'cash', paidOn: data.paidOn ? new Date(data.paidOn) : new Date(),
    notes: data.notes, createdBy: req.user._id, createdByName: req.user.name,
  });
  await audit.log(req, { action: 'salary.pay', entity: 'SalaryPayment', entityId: doc._id, refNo: slipNo, newValue: doc });
  return doc;
}

async function cancelSlip(req, id, reason) {
  const s = await M.SalaryPayment.findOne({ _id: id, companyId: req.companyId, ...scope(req) });
  if (!s) throw ApiError.notFound('Salary slip not found');
  if (s.status === 'cancelled') throw ApiError.badRequest('Already cancelled');
  s.status = 'cancelled';
  s.notes = [s.notes, reason && `Cancelled: ${reason}`].filter(Boolean).join(' · ');
  await s.save();
  await audit.log(req, { action: 'salary.cancel', entity: 'SalaryPayment', entityId: s._id, refNo: s.slipNo, newValue: { reason } });
  return s;
}

/** Salary register: slips in a month range (or one employee's history). */
async function register(req) {
  const q = req.query;
  const filter = { companyId: req.companyId, ...scope(req), status: 'active' };
  if (q.fromMonth || q.toMonth) filter.month = { ...(q.fromMonth ? { $gte: q.fromMonth } : {}), ...(q.toMonth ? { $lte: q.toMonth } : {}) };
  if (q.employeeId) filter.employeeId = q.employeeId;
  const rows = await M.SalaryPayment.find(filter).sort({ month: -1, employeeName: 1 }).lean();
  const keys = ['monthlySalary', 'leaveDays', 'leaveCut', 'allowances', 'bonus', 'gross', 'otherDeductions', 'advanceDeduction', 'net'];
  const totals = Object.fromEntries(keys.map((k) => [k, round2(rows.reduce((a, r) => a + (r[k] || 0), 0))]));
  return { rows, totals };
}

/** Everything to print a salary slip. */
async function slip(req, id) {
  const s = await M.SalaryPayment.findOne({ _id: id, companyId: req.companyId, ...scope(req) }).lean();
  if (!s) throw ApiError.notFound('Salary slip not found');
  const [employee, branch, company] = await Promise.all([
    M.Employee.findById(s.employeeId).lean(), M.Branch.findById(s.branchId).lean(), M.Company.findById(s.companyId).lean(),
  ]);
  const bal = (await advanceBalances(req, [s.employeeId])).get(String(s.employeeId)) || 0;
  return { slip: s, employee, branch, company, advanceBalance: bal };
}

module.exports = {
  listEmployees, createEmployee, updateEmployee, listAdvances, createAdvance, cancelAdvance, month, pay, cancelSlip, register, slip,
};
