/**
 * A submission's percentage is its share of its billing stage's amount (see
 * MasterList.js). The Percentage & Amount page can derive it from a typed
 * dollar amount, so it's stored with enough precision to give that amount
 * back to the cent ($1,000 of $3,000 is 33.333333%, not 33%) — and rounded
 * to 2 decimals wherever it's shown.
 */
const STORED_DECIMALS = 6;

const roundTo = (v, decimals) => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};

/** Clamps to 0–100 at stored precision. Callers check Number.isFinite first. */
function normalizePct(v) {
  return Math.max(0, Math.min(100, roundTo(Number(v), STORED_DECIMALS)));
}

/** 2-decimal value for display / API responses (33.333333 → 33.33). */
function displayPct(v) {
  return roundTo(Number(v) || 0, 2);
}

/**
 * The percentage to save from an edit form, or `undefined` to leave it alone.
 * Forms are seeded with the 2-decimal displayPct value, so one that sends
 * back what it was shown must not overwrite the precise stored value.
 */
function editedPct(raw, current) {
  if (raw === undefined || raw === "") return undefined;
  const pct = Number(raw);
  if (!Number.isFinite(pct)) return undefined;
  if (displayPct(pct) === displayPct(current)) return undefined;
  return normalizePct(pct);
}

module.exports = { normalizePct, displayPct, editedPct };
