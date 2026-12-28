"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

/** The Reminders page's lists — RFI Reminder (submissions due soon with
 * pending RFIs) and Pending Fab Submission (incomplete FAB-group submissions) —
 * see reminders.js's GET /. */
export function useReminders() {
  return useQuery({
    queryKey: ["reminders"],
    queryFn: () => api.get("/reminders"),
  });
}
