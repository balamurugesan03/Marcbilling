const { Schema, model } = require('mongoose');

// A ledger the user made (bank, capital, loan, asset, expense head…) or the opening balance of any
// ledger (system ledgers, customers, employees…). key: 'acc:<_id>' for own ledgers, else the ledger key.
// opening: signed, + = Debit, - = Credit.
const accountSchema = new Schema({
  companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true },
  branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
  key: { type: String, required: true },
  name: { type: String, trim: true },
  group: { type: String },
  custom: { type: Boolean, default: false },
  opening: { type: Number, default: 0 },
  notes: String,
  active: { type: Boolean, default: true },
}, { timestamps: true });

accountSchema.index({ companyId: 1, branchId: 1, key: 1 }, { unique: true });

module.exports = model('Account', accountSchema);
