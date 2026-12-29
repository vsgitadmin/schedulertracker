"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { buildRfiMarkup } from "../lib/rfiMarkupExport";

export const MAX_PDF_MB = 25; // server/src/middleware/upload.js
export const pdfTooBig = (blob) => blob.size > MAX_PDF_MB * 1024 * 1024;

/** The PDF attached to an RFI's email, as a Blob, built from its current markups. */
export async function buildRfiEmailPdf(rfi) {
  const res = await api.get(`/rfis/${rfi.id}/markups`);
  const { blob } = await buildRfiMarkup(rfi, res.docs || [], { clientName: res.client_name || "", linkedSubmissions: res.linked_submissions || [] });
  return blob;
}

/** Body of an email "request" / "send": the edited { to, subject, body }, the `rev` it was opened at, and the PDF (if any). */
export function rfiEmailFormData(form, rev, blob) {
  const fd = new FormData();
  Object.entries({ ...form, rev }).forEach(([k, v]) => fd.append(k, v));
  if (blob) fd.append("pdf", blob, "rfi.pdf");
  return fd;
}

/** The email to preview for an RFI: { rfi, rev, email: { to, subject, body, client_name }, blocked } — see
 * "Email to client" in server/src/routes/rfis.js. Always read fresh: an edit in progress works on this copy. */
export function useRfiEmailDraft(rfiId) {
  return useQuery({
    queryKey: ["rfi-email", rfiId],
    queryFn: () => api.get(`/rfis/${rfiId}/email`),
    enabled: !!rfiId,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** The email an RFI would send once approved: { name, email, pdf_name, has_submission } — rfis.js GET /:id/approval-email. */
export function useRfiApprovalEmail(rfiId) {
  return useQuery({
    queryKey: ["rfi-approval-email", rfiId],
    queryFn: () => api.get(`/rfis/${rfiId}/approval-email`),
    enabled: !!rfiId,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** `action`: "request" (for approval) or "send" (admin: to the client), both FormData with the PDF, or "reject". */
export function useRfiEmailAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, body }) => api.post(`/rfis/${id}/email/${action}`, body),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["rfis"] });
      qc.invalidateQueries({ queryKey: ["reminders"] });
    },
  });
}
