"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { HOLIDAY_NOTICE as TYPE_NOTICE } from "../hooks/useHolidayFlags";

/** "YYYY-MM-DD" → "MM-DD-YYYY", matching the Holiday Calendar page. */
const fmtUsDate = (d) => {
  const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[2]}-${m[3]}-${m[1]}` : d;
};

/**
 * Client Records and Holiday Calendar pages: a scrolling notice for each upcoming holiday, naming the client's jobs
 * whose team is off that day (GET /client-portal/holiday-alerts). Renders nothing when there are none.
 * The text is the admin's message for the leave type (Holiday Calendar > Notice Messages).
 * Pauses on hover; stays still for users who prefer reduced motion.
 */
export default function ClientHolidayMarquee() {
  const { data } = useQuery({
    queryKey: ["client-holiday-alerts"],
    queryFn: () => api.get("/client-portal/holiday-alerts"),
    staleTime: 5 * 60 * 1000,
  });
  const alerts = data?.alerts || [];
  if (!alerts.length) return null;

  const items = alerts.map((a) => {
    const notice = TYPE_NOTICE[a.holiday_type] || TYPE_NOTICE["General Holiday"];
    return (
      <span key={a.id} className={`holiday-marquee-item ${notice.cls}`}>
        <i className="bi bi-calendar-x-fill" /> <strong>{fmtUsDate(a.date)}</strong> - <strong>{a.holiday_name}</strong> - {a.message}
      </span>
    );
  });
  // Two copies side by side make the loop seamless; the second is hidden from screen readers.
  // Timed by text length, so long messages don't scroll faster.
  const duration = Math.max(20, alerts.reduce((n, a) => n + 40 + a.message.length, 0) / 14);

  return (
    <div className="holiday-marquee mb-2" role="status" aria-label="Holiday notices">
      <span className="holiday-marquee-label"><i className="bi bi-megaphone-fill" /> Holiday Notice</span>
      <div className="holiday-marquee-viewport">
        <div className="holiday-marquee-track" style={{ animationDuration: `${duration}s` }}>
          <div className="holiday-marquee-group">{items}</div>
          <div className="holiday-marquee-group" aria-hidden="true">{items}</div>
        </div>
      </div>
    </div>
  );
}
