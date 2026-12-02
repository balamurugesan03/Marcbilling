const { Schema, model } = require('mongoose');

// Advance / loan given to an employee; recovered from salary (SalaryPayment.advanceDeduction).
const advanceSchema = new Schema({
  companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true },
  branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
  advanceNo: { type: String, required: true },
  employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
  employeeName: String,
  date: { type: Date, required: true },
  amount: { type: Number, required: true, min: 0.01 },
  paymentMode: { type: String, enum: ['cash', 'bank', 'upi', 'card'], default: 'cash' },
  notes: String,
  status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });

advanceSchema.index({ companyId: 1, advanceNo: 1 }, { unique: true });
advanceSchema.index({ companyId: 1, employeeId: 1, date: -1 });

module.exports = model('EmployeeAdvance', advanceSchema);
