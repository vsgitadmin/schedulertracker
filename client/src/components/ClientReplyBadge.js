"use client";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { api } from "../lib/api";

const POLL_MS = 120000; // 2 minutes
const SHOWN_KEY = "_suggestion_updates_shown"; // localStorage: "<id>@<updated_at>" pop-ups already shown

/**
 * Client logins only: the count of their suggestions with an admin reply or status change
 * they haven't opened (GET /suggestions/unread), as a badge on the navbar's Suggestions
 * link. Each new update also fires one browser notification when the browser allows it —
 * asked for on the first click, like the staff NotificationBell.
 */
export default function ClientReplyBadge() {
  const router = useRouter();
  const { data } = useQuery({
    queryKey: ["suggestions-unread"],
    queryFn: () => api.get("/suggestions/unread"),
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
  });
  const count = data?.count || 0;

  useEffect(() => {
    if (typeof Notification === "undefined" || Notification.permission !== "default") return;
    const askOnce = () => Notification.requestPermission().catch(() => {});
    document.addEventListener("click", askOnce, { once: true });
    return () => document.removeEventListener("click", askOnce);
  }, []);

  useEffect(() => {
    const items = data?.items || [];
    if (!items.length || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    let shown = [];
    try {
      shown = JSON.parse(localStorage.getItem(SHOWN_KEY) || "[]");
    } catch {}
    const key = (i) => `${i.id}@${i.updated_at}`;
    const fresh = items.filter((i) => !shown.includes(key(i)));
    if (!fresh.length) return;

    const what = (i) => (i.kind === "status" ? `status is now ${i.status}` : "new reply");
    const title =
      fresh.length > 1
        ? `Vectorshades updated ${fresh.length} of your requests`
        : fresh[0].kind === "status"
          ? `Your request is now ${fresh[0].status}`
          : "Vectorshades replied to your request";
    const body = fresh.slice(0, 3).map((i) => `${i.type} #${i.number}: ${i.title} (${what(i)})`).join("\n") + (fresh.length > 3 ? "\n…" : "");
    const n = new Notification(title, { body, tag: "st-suggestion-replies", icon: "/logo.png" });
    n.onclick = () => {
      window.focus();
      router.push("/suggestions");
    };
    setTimeout(() => n.close(), 8000);
    try {
      localStorage.setItem(SHOWN_KEY, JSON.stringify([...shown, ...fresh.map(key)].slice(-100)));
    } catch {}
  }, [data, router]);

  if (!count) return null;
  return (
    <span className="badge rounded-pill bg-danger ms-1" title={`${count} with new replies or status changes`}>
      {count}
    </span>
  );
}
