"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

/**
 * Per-project OFA/FAB value, invoiced and backlog (routes/projectDashboard.js).
 * Projects with no backlog left to invoice are excluded server-side.
 */
export function useProjectDashboard({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["project-dashboard"],
    queryFn: () => api.get("/project-dashboard"),
    enabled,
  });
}
