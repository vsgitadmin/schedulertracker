"use client";

import { useEffect } from "react";

// Deterrent only: hides the casual routes to "View Source" / DevTools. Anyone
// can still open DevTools from the browser menu, so never rely on this for
// security — sensitive data and permission checks belong on the API server.
const EDITABLE = "input, textarea, select, [contenteditable='true']";

function isSourceShortcut(e) {
  if (e.key === "F12") return true;
  // e.code, not e.key: Option changes the typed character on macOS.
  const devtoolsKey = ["KeyI", "KeyJ", "KeyC"].includes(e.code);
  if (e.ctrlKey && e.shiftKey && !e.altKey && devtoolsKey) return true;
  if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === "KeyU") return true;
  return e.metaKey && e.altKey && (devtoolsKey || e.code === "KeyU");
}

export default function SourceGuard() {
  useEffect(() => {
    // Leave local development (`npm run dev`) debuggable.
    if (process.env.NODE_ENV !== "production") return undefined;

    const onContextMenu = (e) => {
      // Keep the native menu in form fields (paste, spelling suggestions).
      if (e.target instanceof Element && e.target.closest(EDITABLE)) return;
      e.preventDefault();
    };
    const onKeyDown = (e) => {
      if (isSourceShortcut(e)) e.preventDefault();
    };

    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  return null;
}
