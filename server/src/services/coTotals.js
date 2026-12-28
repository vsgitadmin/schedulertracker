const ChangeOrder = require("../models/ChangeOrder");

/**
 * Brings every change order's stored Total in line with
 * hours * amount + peFee (see computeTotal in routes/changeOrders.js).
 * Idempotent — only writes COs whose total is stale. Returns the count updated.
 */
async function recomputeCoTotals() {
  const expected = {
    $add: [
      { $multiply: [{ $ifNull: ["$hours", 0] }, { $ifNull: ["$amount", 0] }] },
      { $ifNull: ["$peFee", 0] },
    ],
  };
  const res = await ChangeOrder.updateMany(
    { $expr: { $gt: [{ $abs: { $subtract: [{ $ifNull: ["$total", 0] }, expected] } }, 1e-9] } },
    [{ $set: { total: expected } }]
  );
  return res.modifiedCount || 0;
}

module.exports = { recomputeCoTotals };
