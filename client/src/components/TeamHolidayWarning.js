"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

/** "YYYY-MM-DD" → "MM-DD-YYYY", matching the Holiday Calendar page. */
const fmtUsDate = (d) => d.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$2-$3-$1");

/**
 * Add / Edit Record forms: warns when the selected team user has a holiday on the record's submission or due date
 * (GET /holidays/for-team). Only a warning: the record can still be saved.
 * `teams` are the names that can be picked; anything else is a name still being typed, so it's not looked up.
 */
export default function TeamHolidayWarning({ team, teams, subDate, dueDate }) {
  const dates = [...new Set([subDate, dueDate].filter(Boolean))].sort().join(",");
  const { data } = useQuery({
    queryKey: ["holidays", "for-team", team, dates],
    queryFn: () => api.get("/holidays/for-team", { team, dates }),
    enabled: !!team && teams.includes(team) && !!dates,
  });
  const holidays = data?.holidays || [];
  if (!holidays.length) return null;

  const dateLabel = (d) => [d === subDate && "submission date", d === dueDate && "due date"].filter(Boolean).join(" and ");
  return (
    <div className="col-12">
      <div className="alert alert-warning py-2 mb-0 small" role="alert">
        {holidays.map((h) => (
          <div key={`${h.date}|${h.type}|${h.name}`}>
            <i className="bi bi-exclamation-triangle-fill" /> <strong>{team}</strong> {h.type === "Flexible Holiday" ? "may be" : "is"} on leave on the{" "}
            {dateLabel(h.date)}, {fmtUsDate(h.date)}: <strong>{h.name}</strong> ({h.type}).
          </div>
        ))}
      </div>
    </div>
  );
}
