// Chart of accounts: groups (Tally-style) and the system ledgers the app posts to.
// nature: asset | liability | income | expense. Balances are kept signed: + = Debit, - = Credit.

const GROUPS = {
  capital: { name: 'Capital Account', nature: 'liability', order: 1 },
  loans: { name: 'Loans (Liability)', nature: 'liability', order: 2 },
  current_liabilities: { name: 'Current Liabilities', nature: 'liability', order: 3 },
  duties_taxes: { name: 'Duties & Taxes', nature: 'liability', order: 4 },
  sundry_creditors: { name: 'Sundry Creditors', nature: 'liability', order: 5 },
  suspense: { name: 'Suspense A/c', nature: 'liability', order: 6 },
  fixed_assets: { name: 'Fixed Assets', nature: 'asset', order: 10 },
  current_assets: { name: 'Current Assets', nature: 'asset', order: 11 },
  stock_in_hand: { name: 'Stock-in-Hand', nature: 'asset', order: 12 },
  sundry_debtors: { name: 'Sundry Debtors', nature: 'asset', order: 13 },
  loans_advances: { name: 'Loans & Advances (Asset)', nature: 'asset', order: 14 },
  bank_accounts: { name: 'Bank Accounts', nature: 'asset', order: 15 },
  cash_in_hand: { name: 'Cash-in-Hand', nature: 'asset', order: 16 },
  sales: { name: 'Sales Accounts', nature: 'income', order: 20 },
  direct_incomes: { name: 'Direct Incomes', nature: 'income', order: 21 },
  indirect_incomes: { name: 'Indirect Incomes', nature: 'income', order: 22 },
  purchases: { name: 'Purchase Accounts', nature: 'expense', order: 30 },
  direct_expenses: { name: 'Direct Expenses', nature: 'expense', order: 31 },
  indirect_expenses: { name: 'Indirect Expenses', nature: 'expense', order: 32 },
};

// key -> ledger posted to automatically by bills, purchases, payments, expenses, salary
const SYSTEM = {
  'sys:cash': { name: 'Cash in Hand', group: 'cash_in_hand' },
  'sys:bank': { name: 'Bank Account (Card / UPI / Bank)', group: 'bank_accounts' },
  'sys:sales': { name: 'Sales', group: 'sales' },
  'sys:sales_return': { name: 'Sales Returns', group: 'sales' },
  'sys:purchase': { name: 'Purchases', group: 'purchases' },
  'sys:purchase_return': { name: 'Purchase Returns', group: 'purchases' },
  'sys:opening_stock': { name: 'Opening Stock (added on products)', group: 'purchases' },
  'sys:output_gst': { name: 'Output GST (on sales)', group: 'duties_taxes' },
  'sys:input_gst': { name: 'Input GST (on purchases)', group: 'duties_taxes' },
  'sys:round_off': { name: 'Round Off', group: 'indirect_incomes' },
  'sys:store_credit': { name: 'Customer Store Credit', group: 'current_liabilities' },
  'sys:loyalty': { name: 'Loyalty Points Redeemed', group: 'indirect_expenses' },
  'sys:salary': { name: 'Salary', group: 'indirect_expenses' },
  'sys:capital': { name: 'Capital', group: 'capital' },
  'sys:drawings': { name: 'Drawings', group: 'capital' },
  'sys:opening_diff': { name: 'Opening Balance Difference', group: 'suspense' },
  'sys:counter_cash': { name: 'Counter Cash In / Out', group: 'suspense' },
};

const MONEY_LEDGER = (mode) => (mode === 'cash' ? 'sys:cash' : 'sys:bank');

module.exports = { GROUPS, SYSTEM, MONEY_LEDGER };
