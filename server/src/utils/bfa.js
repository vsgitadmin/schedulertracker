/**
 * Submission types that go out for approval and so get a BFA (returned back
 * for approval) date. Every other type has none: no BFA Received Date field,
 * no "Waiting for BFA" tag and no line on the Weekly Status report's BFA
 * Tracking section. Mirrored in client/src/lib/bfa.js.
 */
const BFA_TYPES = ["OFA", "REVISION", "REAPPROVAL"];

const requiresBfa = (submissionType) => BFA_TYPES.includes(String(submissionType || "").trim().toUpperCase());

module.exports = { BFA_TYPES, requiresBfa };
