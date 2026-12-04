// /api/ledger (accounts core) and /api/salary (employees, advances, salary)
const express = require('express');
const c = require('../controllers/ledger.controller');
const { permit } = require('../middleware/auth');

const ledger = express.Router();
const VIEW = permit('ledger.view', 'ledger.edit');
const EDIT = permit('ledger.edit');
ledger.get('/accounts', VIEW, c.ledger.accounts);
ledger.get('/chart', VIEW, c.ledger.chart);
ledger.post('/accounts', EDIT, c.ledger.createAccount);
ledger.put('/accounts/:key', EDIT, c.ledger.updateAccount);
ledger.delete('/accounts/:key', EDIT, c.ledger.deleteAccount);
ledger.get('/statement', VIEW, c.ledger.statement);
ledger.get('/trial-balance', VIEW, c.ledger.trialBalance);
ledger.get('/day-book', VIEW, c.ledger.dayBook);
ledger.get('/profit-loss', VIEW, c.ledger.profitLoss);
ledger.get('/balance-sheet', VIEW, c.ledger.balanceSheet);
ledger.get('/receivables', VIEW, c.ledger.receivables);
ledger.get('/payables', VIEW, c.ledger.payables);
ledger.get('/vouchers', VIEW, c.ledger.vouchers);
ledger.post('/vouchers', EDIT, c.ledger.createVoucher);
ledger.post('/vouchers/:id/cancel', EDIT, c.ledger.cancelVoucher);
ledger.get('/cash-book', VIEW, c.ledger.moneyBook);
ledger.get('/mode-ledgers', VIEW, c.ledger.modeLedgers);
ledger.put('/mode-ledgers', EDIT, c.ledger.setModeLedgers);
ledger.get('/check', VIEW, c.ledger.check);

const salary = express.Router();
const SV = permit('salary.view', 'salary.manage');
const SM = permit('salary.manage');
salary.get('/employees', SV, c.salary.employees);
salary.post('/employees', SM, c.salary.createEmployee);
salary.put('/employees/:id', SM, c.salary.updateEmployee);
salary.get('/advances', SV, c.salary.advances);
salary.post('/advances', SM, c.salary.createAdvance);
salary.post('/advances/:id/cancel', SM, c.salary.cancelAdvance);
salary.get('/month', SV, c.salary.month);
salary.post('/pay', SM, c.salary.pay);
salary.post('/slips/:id/cancel', SM, c.salary.cancelSlip);
salary.get('/register', SV, c.salary.register);
salary.get('/slips/:id', SV, c.salary.slip);

module.exports = { ledger, salary };
