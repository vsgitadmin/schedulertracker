import { fmtMarkupDate } from "./markupKinds";

// Display helpers shared by the client login's RFIs & Projects page (rows from GET /client-portal).

export const projectHref = (name) => `/projects/${encodeURIComponent(name)}`;

export const fmtClientDate = (d) => fmtMarkupDate(d) || "—";
