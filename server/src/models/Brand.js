const { Schema, model } = require('mongoose');

const brandSchema = new Schema({
  companyId: { type: Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null }, // branch that owns it; empty = older, shared by all branches
  name: { type: String, required: true, trim: true },
  description: String,
  active: { type: Boolean, default: true },
}, { timestamps: true });

brandSchema.index({ companyId: 1, branchId: 1, name: 1 }, { unique: true });

module.exports = model('Brand', brandSchema);
