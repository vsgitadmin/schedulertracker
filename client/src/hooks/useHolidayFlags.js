"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

// Wording for each leave type on the staff project page's holiday badge. The client's Holiday Notice
// takes only the color (cls) from here; admins edit its text on the Holiday Calendar page.
const DELAY_TEXT = "You might get a delayed response from the team on this day.";
const TEAM_ON_LEAVE_TEXT = `The team is on Holiday on this day. ${DELAY_TEXT}`;
export const HOLIDAY_NOTICE = {
  "General Holiday": { cls: "general", text: `The team is on Holiday on this day. ${DELAY_TEXT}` },
  "Flexible Holiday": { cls: "flexible", text: `The team has limited availability on this day. ${DELAY_TEXT}` },
  "Zonal Holiday": { cls: "zonal", text: `The team in some locations is on Holiday on this day. ${DELAY_TEXT}` },
};

export function holidayNotice(type, teamOnLeave) {
  const n = HOLIDAY_NOTICE[type] || HOLIDAY_NOTICE["General Holiday"];
  return { cls: teamOnLeave ? "leave" : n.cls, text: teamOnLeave ? TEAM_ON_LEAVE_TEXT : n.text };
}

// Which holiday the badge shows when several share the date: the one that affects the submission most.
const flagRank = (f) => (f.teamOnLeave ? 3 : { "General Holiday": 2, "Flexible Holiday": 1 }[f.type] || 0);

/**
 * Submission id → the holiday its due date falls on, for the staff project page's badge:
 * { name, type, teamOnLeave, teams: [who the holiday applies to, by name] }, from GET /holidays (every holiday,
 * with the submissions due that day this user can see). Empty for clients: their Holiday
 * Notice names jobs, not submissions.
 */
export default function useHolidayFlags(isClient, enabled = true) {
  const { data: staffData } = useQuery({
    queryKey: ["holidays", "all"],
    queryFn: () => api.get("/holidays"),
    staleTime: 5 * 60 * 1000,
    enabled: enabled && !isClient,
  });

  const flags = new Map();
  if (isClient) return flags;
  for (const h of staffData?.holidays || []) {
    for (const s of h.submissions || []) {
      const flag = { name: h.name, type: h.type || "General Holiday", teamOnLeave: !!s.team_on_leave, teams: h.applies_to || [] };
      const current = flags.get(s.id);
      if (!current || flagRank(flag) > flagRank(current)) flags.set(s.id, flag);
    }
  }
  return flags;
}
