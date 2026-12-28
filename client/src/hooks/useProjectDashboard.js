"use client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

/**
 * Per-project OFA/FAB value, invoiced and backlog (routes/projectDashboard.js).
 * hideEmpty is applied server-side so `counts` matches the returned list.
 */
export function useProjectDashboard({ enabled = true, hideEmpty = false } = {}) {
  return useQuery({
    queryKey: ["project-dashboard", { hideEmpty }],
    queryFn: () => api.get("/project-dashboard", hideEmpty ? { hideEmpty: 1 } : undefined),
    placeholderData: keepPreviousData,
    enabled,
  });
}
