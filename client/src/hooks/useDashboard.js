"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

export function useDashboardProjects() {
  return useQuery({
    queryKey: ["dashboard", "projects"],
    queryFn: () => api.get("/dashboard/projects"),
  });
}

/** GET /api/dashboard/summary — one project's dashboard data, or the all-projects total when `project` is "". */
export function useDashboardSummary(project) {
  return useQuery({
    queryKey: ["dashboard", "summary", project || "__all__"],
    queryFn: () => api.get("/dashboard/summary", project ? { project } : undefined),
    keepPreviousData: true,
  });
}

/** GET /api/targets/summary — everyone with a target in the months `from`–`to` ("YYYY-MM", inclusive) and how far they've got — everyone for an admin, a management user and their team leads, or a team lead alone. */
export function useTeamTargets(from, to, enabled) {
  return useQuery({
    queryKey: ["targets", "summary", from, to],
    queryFn: () => api.get("/targets/summary", { from, to }),
    enabled,
    keepPreviousData: true,
  });
}
