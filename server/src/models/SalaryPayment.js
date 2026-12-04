const { Schema, model } = require('mongoose');

// One month's salary paid to one employee (the salary slip).
// gross = monthlySalary - leaveCut + allowances + bonus; net paid = gross - otherDeductions - advanceDeduction
const salarySchema = new Schema({
  companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true },
  branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
  slipNo: { type: String, required: true },
  employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
  employeeName: String,
  employeeCode: String,
  designation: String,
  month: { type: String, required: true }, // YYYY-MM
  monthlySalary: { type: Number, required: true },
  workingDays: { type: Number, required: true },
  presentDays: Number,
  fullDayLeaves: { type: Number, default: 0 },
  halfDayLeaves: { type: Number, default: 0 },
  leaveDays: { type: Number, default: 0 }, // unpaid leave = full + half × 0.5
  leaveCut: { type: Number, default: 0 },
  allowances: { type: Number, default: 0 },
  bonus: { type: Number, default: 0 },
  otherDeductions: { type: Number, default: 0 },
  advanceDeduction: { type: Number, default: 0 },
  gross: Number,
  net: Number,
  paymentMode: { type: String, enum: ['cash', 'bank', 'upi', 'card'], default: 'cash' },
  paidOn: { type: Date, required: true },
  notes: String,
  status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });

salarySchema.index({ companyId: 1, slipNo: 1 }, { unique: true });
salarySchema.index({ companyId: 1, employeeId: 1, month: 1 });
salarySchema.index({ companyId: 1, branchId: 1, month: 1 });

module.exports = model('SalaryPayment', salarySchema);
