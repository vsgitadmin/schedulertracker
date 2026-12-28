// Same IFA/IFC split as the Percentage & Amount page (client/src/app/project-billing).
const BILLING_STAGES = {
  ifa: ["OFA", "REAPPROVAL", "FOR REVIEW"],
  ifc: ["FAB", "FIELD USE", "REVISION"],
};

/**
 * "Main Steel - CO", "Misc. Steel - CO", "Main & Misc. Steel - CO" — a
 * submission with one of these Types of Submission is billed as a Change
 * Order, so it's left out of the IFA/IFC percentages.
 */
function isChangeOrderSteelType(steelType) {
  return /-\s*CO$/i.test(String(steelType || "").trim());
}

module.exports = { BILLING_STAGES, isChangeOrderSteelType };
