const { Schema, model } = require('mongoose');

const employeeSchema = new Schema({
  companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true },
  branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
  code: { type: String, required: true },
  name: { type: String, required: true, trim: true },
  mobile: { type: String, trim: true },
  designation: { type: String, trim: true },
  joinDate: Date,
  monthlySalary: { type: Number, required: true, min: 0 },
  address: String,
  bankDetails: String,
  notes: String,
  active: { type: Boolean, default: true },
}, { timestamps: true });

employeeSchema.index({ companyId: 1, code: 1 }, { unique: true });
employeeSchema.index({ companyId: 1, branchId: 1, name: 1 });

module.exports = model('Employee', employeeSchema);
