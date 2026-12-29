"use client";
import { useEffect, useState } from "react";
import { useIsFetching } from "@tanstack/react-query";

/** Set by the login page on a successful sign-in, so the home page greets the user by name. */
export const FRESH_LOGIN_KEY = "p1-fresh-login";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/**
 * Full-screen welcome shown while the app loads: logo, greeting and a loading bar.
 * `name` greets the user ("Good morning, nimish"); without it the screen says
 * "Welcome to Project One". `leaving` fades it out.
 */
export default function WelcomeScreen({ name, message = "Loading your workspace…", leaving = false }) {
  // The greeting depends on the visitor's clock, so it is set after mount (no hydration mismatch).
  const [hello, setHello] = useState("Welcome");
  useEffect(() => setHello(greeting()), []);

  return (
    <div className={`welcome-screen${leaving ? " leaving" : ""}`} role="status" aria-live="polite">
      <div className="welcome-card">
        <img src="/project-one-logo-dark.png" alt="Project One" className="welcome-logo" />
        <h1 className="welcome-title">
          {name ? (
            <>{hello}, <span className="welcome-name">{name}</span></>
          ) : (
            <>Welcome to <span className="welcome-name">Project One</span></>
          )}
        </h1>
        <p className="welcome-sub">{message}</p>
        <div className="welcome-bar" aria-hidden="true"><span /></div>
        <p className="welcome-tagline">From project award to final fabrication.</p>
      </div>
    </div>
  );
}

/**
 * The home page's welcome: shown only right after signing in, and kept up until the page's
 * first data has loaded (at least MIN_MS so it doesn't flash, at most MAX_MS), then faded out.
 * Every other load shows a skeleton (Skeleton.js) instead.
 */
const MIN_MS = 1200;
const MAX_MS = 8000;
const FADE_MS = 450;

/** True right after the login page's sign-in (HomeWelcome clears the flag once mounted). */
export function isFreshLogin() {
  if (typeof window === "undefined") return false;
  try {
    return sessionStorage.getItem(FRESH_LOGIN_KEY) === "1";
  } catch {
    return false; // storage blocked
  }
}

export function HomeWelcome({ user, authLoading }) {
  // Decided on the first render, so other visits to home never flash it.
  const [phase, setPhase] = useState(() => (isFreshLogin() ? "showing" : "done")); // showing → leaving → done
  const [minPassed, setMinPassed] = useState(false);
  const fetching = useIsFetching();

  useEffect(() => {
    try { sessionStorage.removeItem(FRESH_LOGIN_KEY); } catch { /* storage blocked */ }
    if (phase === "done") return;
    const min = setTimeout(() => setMinPassed(true), MIN_MS);
    const max = setTimeout(() => setPhase((p) => (p === "showing" ? "leaving" : p)), MAX_MS);
    return () => { clearTimeout(min); clearTimeout(max); };
    // Timers start once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase === "showing" && minPassed && !authLoading && user && fetching === 0) setPhase("leaving");
  }, [phase, minPassed, authLoading, user, fetching]);

  useEffect(() => {
    if (phase !== "leaving") return;
    const t = setTimeout(() => setPhase("done"), FADE_MS);
    return () => clearTimeout(t);
  }, [phase]);

  // Signed out: the layout is redirecting to /login, which has its own welcome.
  if (phase === "done" || (!authLoading && !user)) return null;
  return <WelcomeScreen name={user?.username} leaving={phase === "leaving"} />;
}
