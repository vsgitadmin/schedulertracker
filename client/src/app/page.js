"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import AppLayout from "../components/AppLayout";
import RecordsDashboard from "../components/RecordsDashboard";
import WelcomeScreen, { HomeWelcome, isFreshLogin } from "../components/WelcomeScreen";
import { PageSkeleton } from "../components/Skeleton";
import { useAuth } from "../lib/AuthContext";

/**
 * The single records dashboard for every role — used to be split across this
 * page (admin-only) and /management (everyone else), each rendering the same
 * RecordsDashboard with a `variant` prop that just mirrored the route. Merged
 * here since RecordsDashboard now branches entirely on `user.role` itself.
 *
 * `finance` isn't in RecordsDashboard's allow list (it has its own dashboard
 * at /finance-dashboard, not a records view) — redirected here rather than
 * added to AppLayout's `allow`, which would otherwise bounce it right back to
 * this same route. `client` sees the same page, view only.
 */
export default function DashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    // Right after sign-in the welcome carries on there (the sign-in flag is still set).
    if (!loading && user?.role === "finance") router.replace("/finance-dashboard");
  }, [loading, user, router]);

  if (user?.role === "finance") return isFreshLogin() ? <WelcomeScreen name={user.username} /> : <PageSkeleton />;

  return (
    <>
    <HomeWelcome user={user} authLoading={loading} />
    <AppLayout allow={["admin", "management", "team_lead", "qaqc", "user", "coordinator", "client"]}>
      <RecordsDashboard />
    </AppLayout>
    </>
  );
}
