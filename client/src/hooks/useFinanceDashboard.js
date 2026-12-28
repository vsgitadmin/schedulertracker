"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";

/** Finance's single list: invoice released submissions + Change Orders released
 * to finance (routes/financeDashboard.js). */
export function useFinanceSubmissions(params, { enabled = true } = {}) {
  return useQuery({
    queryKey: ["finance-dashboard", "submissions", params],
    queryFn: () => api.get("/finance-dashboard/submissions", params),
    keepPreviousData: true,
    enabled,
  });
}

/** Sets/clears the invoice number on a row (submission or "co:<id>" Change Order). */
export function useSetInvoiceNumber() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, invoiceNumber }) =>
      api.post(`/finance-dashboard/submissions/${encodeURIComponent(id)}/invoice-number`, { invoice_number: invoiceNumber }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["finance-dashboard"] });
      qc.invalidateQueries({ queryKey: ["project-dashboard"] });
      qc.invalidateQueries({ queryKey: ["management-dashboard"] });
      qc.invalidateQueries({ queryKey: ["change-orders"] });
    },
  });
}
