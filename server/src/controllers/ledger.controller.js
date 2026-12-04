// Accounts core (ledger) and employees / salary.
const { asyncHandler } = require('../utils/common');
const ledger = require('../services/ledger.service');
const salary = require('../services/salary.service');

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const h = (fn, status) => asyncHandler(async (req, res) => ok(res, await fn(req), status));

module.exports = {
  ledger: {
    accounts: h((req) => ledger.accountList(req, { search: req.query.search, limit: 30 })),
    chart: h((req) => ledger.chart(req)),
    createAccount: h((req) => ledger.createAccount(req, req.body), 201),
    updateAccount: h((req) => ledger.updateAccount(req, req.params.key, req.body)),
    deleteAccount: h(async (req) => { await ledger.deleteAccount(req, req.params.key); return { deleted: true }; }),
    statement: h((req) => ledger.ledger(req, req.query.key, req.query)),
    trialBalance: h((req) => ledger.trialBalance(req, req.query)),
    dayBook: h((req) => ledger.dayBook(req, req.query)),
    profitLoss: h((req) => ledger.profitLoss(req, req.query)),
    balanceSheet: h((req) => ledger.balanceSheet(req, req.query)),
    receivables: h((req) => ledger.receivables(req)),
    payables: h((req) => ledger.payables(req)),
    vouchers: h((req) => ledger.listVouchers(req)),
    createVoucher: h((req) => ledger.createVoucher(req, req.body), 201),
    cancelVoucher: h((req) => ledger.cancelVoucher(req, req.params.id, req.body?.reason)),
    moneyBook: h((req) => ledger.moneyBook(req, req.query)),
    modeLedgers: h((req) => ledger.getModeLedgers(req)),
    setModeLedgers: h((req) => ledger.setModeLedgers(req, req.body || {})),
    check: h((req) => ledger.accountsCheck(req)),
  },
  salary: {
    employees: h((req) => salary.listEmployees(req)),
    createEmployee: h((req) => salary.createEmployee(req, req.body), 201),
    updateEmployee: h((req) => salary.updateEmployee(req, req.params.id, req.body)),
    advances: h((req) => salary.listAdvances(req)),
    createAdvance: h((req) => salary.createAdvance(req, req.body), 201),
    cancelAdvance: h((req) => salary.cancelAdvance(req, req.params.id)),
    month: h((req) => salary.month(req)),
    pay: h((req) => salary.pay(req, req.body), 201),
    cancelSlip: h((req) => salary.cancelSlip(req, req.params.id, req.body?.reason)),
    register: h((req) => salary.register(req)),
    slip: h((req) => salary.slip(req, req.params.id)),
  },
};
