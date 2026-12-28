/**
 * Submission types that get a BFA Received Date — the rest never await a BFA.
 * Mirrors server/src/utils/bfa.js.
 */
export const BFA_TYPES = ["OFA", "REVISION", "REAPPROVAL"];

export const requiresBfa = (submissionType) => BFA_TYPES.includes(String(submissionType || "").trim().toUpperCase());
