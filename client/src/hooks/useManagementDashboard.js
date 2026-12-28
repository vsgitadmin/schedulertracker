"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";

/** Billable submissions across every project (routes/managementDashboard.js). */
export function useBillableSubmissions(params) {
  return useQuery({
    queryKey: ["management-dashboard", "submissions", params],
    queryFn: () => api.get("/management-dashboard/submissions", params),
    keepPreviousData: true,
    enabled: !!params,
  });
}

/** Confirm (released=true) or revert (released=false) Invoice Released on one
 * submission. Releasing puts it on the Finance Dashboard, so that query and
 * the records views (which show the same field) are invalidated too. */
export function useInvoiceRelease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, released = true }) => api.post(`/management-dashboard/submissions/${encodeURIComponent(id)}/invoice-release`, { released }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["management-dashboard"] });
      qc.invalidateQueries({ queryKey: ["finance-dashboard"] });
      qc.invalidateQueries({ queryKey: ["records"] });
    },
  });
}
