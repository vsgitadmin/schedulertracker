"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "../lib/api";
import { useNavLink } from "../lib/useNavLink";

const POLL_MS = 300000; // 5 minutes, matches base.html's _initNotifPermission()
const FIRST_POLL_MS = 2000;
const RFI_REMINDER_KEY = "_rfi_reminders_shown"; // localStorage: { day, ids } — RFIs already notified today
const RFI_REMINDER_SUMMARY_AFTER = 3; // more than this many new ones → one summary notification instead of one each

function localDayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Ported from base.html's notification badge + native-Notification polling IIFE.
 * Also polls the Reminders page's lists (GET /reminders): a separate alarm
 * icon linking to /reminders shows how many rows they have in an amber badge, and each RFI Reminder row fires a browser
 * notification at most once per day (tracked in localStorage so new tabs/logins don't repeat it).
 * `remindersOnly` (team leads) skips the team-activity bell and its polling —
 * /notifications is admin/management only — and shows just the alarm icon. */
export default function NotificationBell({ remindersOnly = false }) {
  const { navLink } = useNavLink();
  const [count, setCount] = useState(0);
  const [reminderCount, setReminderCount] = useState(0);
  const shownIds = useRef(new Set());
  const router = useRouter();

  useEffect(() => {
    try {
      const stored = sessionStorage.getItem("_notif_shown");
      if (stored) shownIds.current = new Set(stored.split(",").slice(-50));
    } catch {}

    function canNotify() {
      return typeof Notification !== "undefined" && Notification.permission === "granted";
    }

    function showBrowserNotif(title, body, tag, href = "/notifications") {
      if (!canNotify()) return;
      const n = new Notification(title, { body, tag, icon: "/logo.png" });
      n.onclick = () => {
        window.focus();
        router.push(href);
      };
      setTimeout(() => n.close(), 8000);
    }

    // `data` is GET /reminders — the badge matches the Reminders page's tab
    // counts: RFI Reminder and Pending Fab rows planned for today or later
    // (past-dated ones sit behind "Show previous" there), plus RFI Approval, Email Approval and
    // CO Client Approval rows (admins only). Only RFI Reminder rows (submissions due soon with a pending
    // RFI) fire browser notifications.
    function processReminders(data) {
      const reminders = data?.rfi || [];
      const currentRfi = reminders.filter((r) => r.days_until_due >= 0);
      const currentFab = data?.fab || [];
      const approval = data?.approval || [];
      const emailApproval = data?.email_approval || []; // RFI emails waiting for an admin
      const coApproval = data?.co_approval || [];
      const coResponse = data?.co_response || []; // COs the client rejected / asked to revise
      setReminderCount(currentRfi.length + currentFab.length + approval.length + emailApproval.length + coApproval.length + coResponse.length);
      // Don't mark anything as notified until the browser can actually show it.
      if (!reminders.length || !canNotify()) return;

      const day = localDayKey();
      let shown = [];
      try {
        const stored = JSON.parse(localStorage.getItem(RFI_REMINDER_KEY) || "null");
        if (stored && stored.day === day) shown = stored.ids || [];
      } catch {}
      const fresh = reminders.filter((r) => !shown.includes(r.key));
      if (!fresh.length) return;

      const rfiList = (r) => r.rfis.map((rfi) => (rfi.rfi_number ? `#${rfi.rfi_number}` : rfi.title)).join(", ");
      const due = (r) => (r.days_until_due > 0 ? `due in ${r.days_until_due}d` : r.days_until_due === 0 ? "due today" : `${-r.days_until_due}d overdue`);
      if (fresh.length > RFI_REMINDER_SUMMARY_AFTER) {
        showBrowserNotif(
          `${fresh.length} submissions due soon with pending RFIs`,
          fresh.slice(0, 3).map((r) => `${r.project} — ${r.submission_name} (${due(r)})`).join("\n") + "\n…",
          `st-rfi-reminders-${day}`,
          "/reminders"
        );
      } else {
        for (const r of fresh) {
          showBrowserNotif(
            `RFI pending — submission ${due(r)}`,
            `${r.project} — ${r.submission_name}\nPending: ${rfiList(r)}`,
            `st-rfi-sub-${r.key}-${day}`,
            "/reminders"
          );
        }
      }
      try {
        localStorage.setItem(RFI_REMINDER_KEY, JSON.stringify({ day, ids: [...shown, ...fresh.map((r) => r.key)] }));
      } catch {}
    }

    function processLatest(latest) {
      for (const item of latest || []) {
        if (shownIds.current.has(item.id)) continue;
        shownIds.current.add(item.id);
        showBrowserNotif(item.title, item.body, `st-notif-${item.id}`, item.href || "/notifications");
      }
      try {
        sessionStorage.setItem("_notif_shown", [...shownIds.current].slice(-50).join(","));
      } catch {}
    }

    async function refreshBadge() {
      if (!remindersOnly) {
        try {
          const data = await api.get("/notifications/unseen-count");
          setCount(data.count || 0);
          processLatest(data.latest);
        } catch {}
      }
      try {
        processReminders(await api.get("/reminders"));
      } catch {}
    }

    let interval;
    function startPolling() {
      refreshBadge();
      setTimeout(refreshBadge, FIRST_POLL_MS);
      interval = setInterval(refreshBadge, POLL_MS);
    }

    if (typeof Notification !== "undefined") {
      if (Notification.permission === "granted") {
        startPolling();
      } else if (Notification.permission === "default") {
        const askOnce = () => {
          Notification.requestPermission().finally(startPolling);
          document.removeEventListener("click", askOnce);
        };
        document.addEventListener("click", askOnce, { once: true });
        startPolling(); // still poll silently even before permission is granted
      } else {
        startPolling();
      }
    } else {
      startPolling();
    }

    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <a {...navLink("/reminders")} className="position-relative text-light" title={`Reminders${reminderCount ? ` — ${reminderCount} pending reminder(s) from today on` : ""}`}>
        <i className="bi bi-alarm-fill fs-5" />
        {reminderCount > 0 && (
          <span className="position-absolute badge rounded-pill bg-warning text-dark" style={{ top: -6, right: -10, fontSize: "0.65rem" }}>
            {reminderCount > 99 ? "99+" : reminderCount}
          </span>
        )}
      </a>
      {!remindersOnly && (
        <a {...navLink("/notifications")} className="position-relative text-light" title="Notifications">
          <i className="bi bi-bell-fill fs-5" />
          {count > 0 && (
            <span className="position-absolute badge rounded-pill bg-danger" style={{ top: -6, right: -10, fontSize: "0.65rem" }}>
              {count > 99 ? "99+" : count}
            </span>
          )}
        </a>
      )}
    </>
  );
}
