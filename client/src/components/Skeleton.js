/**
 * Skeleton loading placeholders: grey shapes in the layout of what is loading, with a soft
 * shimmer (styles: "Skeleton loading" in globals.css). Shown whenever a page loads, except
 * right after signing in, when the welcome screen (WelcomeScreen.js) shows instead.
 */

/** One grey shape. `dark` for use on the navy navbar. */
export function Bone({ w = "100%", h = 12, r = 6, dark = false, style, className = "" }) {
  return <span className={`sk-bone${dark ? " sk-dark" : ""} ${className}`} style={{ width: w, height: h, borderRadius: r, ...style }} />;
}

/** Table rows for a table body that is loading its first page. */
export function SkeletonTableRows({ cols = 6, rows = 8 }) {
  const widths = ["70%", "55%", "85%", "45%", "65%", "50%", "75%", "40%"];
  return Array.from({ length: rows }, (_, i) => (
    <tr key={i} className="sk-tr" aria-hidden="true">
      {Array.from({ length: cols }, (_, j) => (
        <td key={j}><Bone w={widths[(i + j) % widths.length]} h={11} /></td>
      ))}
    </tr>
  ));
}

/** A block of content (header, a few lines, a table) for a panel inside a page. */
export function SkeletonBlock({ rows = 6, label = "Loading" }) {
  return (
    <div className="sk-block" role="status" aria-busy="true" aria-label={label}>
      <Bone w="35%" h={16} />
      <Bone w="55%" h={11} style={{ marginTop: 10 }} />
      <div className="sk-table">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="sk-row">
            <Bone w="18%" h={11} />
            <Bone w="30%" h={11} />
            <Bone w="14%" h={11} />
            <Bone w="20%" h={11} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** A whole app page loading: navbar, page header, filter bar and a table. */
export function PageSkeleton({ label = "Loading page" }) {
  return (
    <div className="sk-page" role="status" aria-busy="true" aria-label={label}>
      <div className="sk-nav">
        <Bone dark w={120} h={26} r={6} />
        <div className="sk-nav-links">
          {[70, 90, 60, 80, 75].map((w, i) => <Bone key={i} dark w={w} h={12} />)}
        </div>
        <Bone dark w={34} h={34} r={999} style={{ marginLeft: "auto" }} />
      </div>
      <div className="sk-main">
        <div className="sk-hero">
          <Bone w={44} h={44} r={12} />
          <div style={{ flex: 1 }}>
            <Bone w="28%" h={18} />
            <Bone w="45%" h={11} style={{ marginTop: 10 }} />
          </div>
        </div>
        <div className="sk-filters">
          {[140, 120, 110, 130, 100, 120].map((w, i) => <Bone key={i} w={w} h={30} r={8} />)}
        </div>
        <div className="sk-card">
          <div className="sk-row sk-head">
            {["12%", "22%", "16%", "14%", "18%", "10%"].map((w, i) => <Bone key={i} w={w} h={10} />)}
          </div>
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} className="sk-row">
              {["12%", "22%", "16%", "14%", "18%", "10%"].map((w, j) => (
                <Bone key={j} w={`calc(${w} - ${((i + j) % 3) * 2}%)`} h={11} />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** The login page while the app checks for an existing session: photo panel and sign-in card. */
export function LoginSkeleton() {
  return (
    <div className="login-page" role="status" aria-busy="true" aria-label="Loading">
      <aside className="login-hero sk-login-hero" aria-hidden="true" />
      <main className="login-panel">
        <div className="login-card">
          <Bone w={200} h={56} r={8} style={{ margin: "0 auto 1.5rem", display: "block" }} />
          <Bone w="40%" h={22} />
          <Bone w="70%" h={12} style={{ marginTop: 10, marginBottom: 24 }} />
          {[0, 1].map((i) => (
            <div key={i} style={{ marginBottom: 18 }}>
              <Bone w="30%" h={11} />
              <Bone h={44} r={10} style={{ marginTop: 8 }} />
            </div>
          ))}
          <Bone h={46} r={10} style={{ marginTop: 8 }} />
        </div>
      </main>
    </div>
  );
}
