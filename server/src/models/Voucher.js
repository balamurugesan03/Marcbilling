const { Schema, model } = require('mongoose');

// Manual accounting entry: Journal, Contra (cash <-> bank), Payment or Receipt to any ledger.
const voucherSchema = new Schema({
  companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true },
  branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
  voucherNo: { type: String, required: true },
  type: { type: String, enum: ['journal', 'contra', 'payment', 'receipt'], default: 'journal' },
  date: { type: Date, required: true },
  narration: String,
  lines: [{ key: { type: String, required: true }, name: String, debit: { type: Number, default: 0 }, credit: { type: Number, default: 0 }, _id: false }],
  amount: Number,
  status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  createdByName: String,
  cancelReason: String,
}, { timestamps: true });

voucherSchema.index({ companyId: 1, voucherNo: 1 }, { unique: true });
voucherSchema.index({ companyId: 1, branchId: 1, date: -1 });

module.exports = model('Voucher', voucherSchema);
