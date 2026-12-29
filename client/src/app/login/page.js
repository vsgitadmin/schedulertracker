"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../../lib/AuthContext";
import { ApiError } from "../../lib/api";
import WelcomeScreen, { FRESH_LOGIN_KEY, isFreshLogin } from "../../components/WelcomeScreen";
import { LoginSkeleton, PageSkeleton } from "../../components/Skeleton";

export default function LoginPage() {
  const [identifier, setIdentifier] = useState(""); // username or email
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [remaining, setRemaining] = useState(null); // wrong-password attempts left, from the server
  const [lockedUntil, setLockedUntil] = useState(0); // ms timestamp; 0 = not locked
  const [now, setNow] = useState(() => Date.now());
  const { login, user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && user) router.replace("/");
  }, [loading, user, router]);

  // Tick once a second while locked so the countdown updates, then clear the lock.
  useEffect(() => {
    if (!lockedUntil) return;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= lockedUntil) {
        setLockedUntil(0);
        setRemaining(null);
        setError("");
      }
    }, 1000);
    return () => clearInterval(t);
  }, [lockedUntil]);

  const lockSecondsLeft = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;
  const lockLabel = `${Math.floor(lockSecondsLeft / 60)}:${String(lockSecondsLeft % 60).padStart(2, "0")}`;

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    // Set before signing in, so the welcome (not the skeleton) shows as soon as the user is set.
    try { sessionStorage.setItem(FRESH_LOGIN_KEY, "1"); } catch { /* storage blocked */ }
    try {
      await login(identifier.trim(), password);
      router.push("/");
    } catch (e2) {
      try { sessionStorage.removeItem(FRESH_LOGIN_KEY); } catch { /* storage blocked */ }
      setError(e2 instanceof ApiError ? e2.message : "Login failed.");
      const data = e2 instanceof ApiError ? e2.data || {} : {};
      setRemaining(typeof data.remaining_attempts === "number" ? data.remaining_attempts : null);
      if (data.retry_after_seconds) {
        const n = Date.now();
        setNow(n);
        setLockedUntil(n + data.retry_after_seconds * 1000);
      }
    } finally {
      setBusy(false);
    }
  }

  // Checking for an existing session: skeleton. Just signed in: welcome. Already signed in
  // (opened /login with a session): skeleton while it goes to the home page.
  if (loading) return <LoginSkeleton />;
  if (user) return isFreshLogin() ? <WelcomeScreen name={user.username} /> : <PageSkeleton />;

  return (
    <div className="login-page">
      {/* Left: the site photo (right on wide screens, a banner on top on phones). Decorative. */}
      <aside className="login-hero" aria-hidden="true">
        <div className="login-hero-overlay">
          <span className="login-hero-kicker">Project Management Platform</span>
          <p className="login-hero-title">From project award to final fabrication.</p>
          <ul className="login-hero-points">
            <li><i className="bi bi-check-circle-fill" /> Submissions &amp; due dates</li>
            <li><i className="bi bi-check-circle-fill" /> RFIs &amp; change orders</li>
            <li><i className="bi bi-check-circle-fill" /> Project progress at a glance</li>
          </ul>
        </div>
      </aside>

      <main className="login-panel">
        <div className="login-card">
          <img src="/project-one-logo-dark.png" alt="Vectorshades Project One — Project Management Platform" className="login-logo" />

          <h1 className="login-heading">Sign in</h1>
          <p className="login-subheading">Welcome back! Please enter your details.</p>

          {error && (
            <div className="alert alert-danger py-2 text-start" role="alert" style={{ fontSize: "0.88rem" }}>
              {error}
              {lockSecondsLeft > 0 && (
                <div className="mt-1 fw-semibold">
                  <i className="bi bi-lock-fill me-1" aria-hidden="true" />
                  Locked — try again in {lockLabel}
                </div>
              )}
            </div>
          )}
          {!lockSecondsLeft && remaining !== null && remaining > 0 && (
            <div className={`small mb-2 text-start ${remaining <= 2 ? "text-danger fw-semibold" : "text-muted"}`}>
              <i className="bi bi-shield-exclamation me-1" aria-hidden="true" />
              {remaining} of 5 attempts remaining before the account is locked for 15 minutes.
            </div>
          )}

          <form onSubmit={handleSubmit}>
            <div className="login-field">
              <label htmlFor="login-identifier">Username or Email</label>
              <div className="login-input-wrap">
                <i className="bi bi-person login-input-icon" aria-hidden="true" />
                <input
                  id="login-identifier"
                  type="text"
                  placeholder="Enter your username or email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                />
              </div>
            </div>

            <div className="login-field">
              {/* A "Forgot password?" link goes on the right of this label once that flow exists. */}
              <div className="login-label-row">
                <label htmlFor="login-password">Password</label>
              </div>
              <div className="login-input-wrap">
                <i className="bi bi-lock login-input-icon" aria-hidden="true" />
                <input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="login-eye"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  <i className={`bi ${showPassword ? "bi-eye-slash" : "bi-eye"}`} />
                </button>
              </div>
            </div>

            <button type="submit" className="login-button" disabled={busy || lockSecondsLeft > 0}>
              {lockSecondsLeft > 0 ? (
                <><i className="bi bi-lock-fill me-1" /> Locked ({lockLabel})</>
              ) : busy ? (
                <><span className="spinner-border spinner-border-sm me-2" aria-hidden="true" /> Signing in…</>
              ) : (
                <>Sign in <i className="bi bi-arrow-right ms-1" /></>
              )}
            </button>
          </form>

        </div>
      </main>
    </div>
  );
}
