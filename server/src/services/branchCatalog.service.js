// Which products a branch may see: each branch works with its own products only.
// A product belongs to the branch it was created in (Product.branchId); a branch also sees a product it
// holds stock for (purchased / transferred in). Older products made before branches owned products
// (no branchId) show where they have stock, or in the main branch when no branch has stock of them.
const mongoose = require('mongoose');
const { Product, Stock, Branch } = require('../models');

const oid = (v) => new mongoose.Types.ObjectId(String(v));

/** Product ids visible in the branch, or null when no branch is selected (All Branches: everything). */
async function visibleProductIds(companyId, branchId) {
  if (!branchId) return null;
  const cid = oid(companyId);
  const bid = oid(branchId);
  const [owned, stocked, branch] = await Promise.all([
    Product.distinct('_id', { companyId: cid, branchId: bid }),
    Stock.distinct('productId', { branchId: bid }),
    Branch.findById(bid).select('type').lean(),
  ]);
  let legacy = [];
  if (branch?.type === 'main') {
    const [noOwner, stockedAnywhere] = await Promise.all([
      Product.distinct('_id', { companyId: cid, branchId: null }),
      Stock.distinct('productId', { companyId: cid }),
    ]);
    const any = new Set(stockedAnywhere.map(String));
    legacy = noOwner.filter((id) => !any.has(String(id)));
  }
  return [...owned, ...stocked, ...legacy];
}

/** One product: may this branch see it? */
async function isVisible(companyId, branchId, productId) {
  if (!branchId) return true;
  const p = await Product.findOne({ _id: productId, companyId }).select('branchId').lean();
  if (!p) return false;
  if (p.branchId && String(p.branchId) === String(branchId)) return true;
  if (await Stock.exists({ branchId, productId })) return true;
  if (p.branchId) return false;
  const branch = await Branch.findById(branchId).select('type').lean();
  return branch?.type === 'main' && !(await Stock.exists({ companyId, productId }));
}

/**
 * Filter for branch-owned masters (customers, suppliers, categories, brands, expense categories):
 * this branch's own + older shared ones (no branch). All Branches: everything.
 */
const ownScope = (req) => (req.branchId ? { branchId: { $in: [req.branchId, null] } } : {});

module.exports = { visibleProductIds, isVisible, ownScope };
