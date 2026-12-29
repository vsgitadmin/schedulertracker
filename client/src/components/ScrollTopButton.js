"use client";
import { useEffect, useRef, useState } from "react";

const MIN_SCROLL = 300; // px from the top — nearer than this the button isn't worth showing
const JITTER = 6; // px — ignore tiny movements so the button doesn't flicker

/** Floating "back to top" arrow: appears while the page is being scrolled up,
 * hides again on scrolling down or once near the top. */
export default function ScrollTopButton() {
  const [visible, setVisible] = useState(false);
  const lastY = useRef(0);

  useEffect(() => {
    lastY.current = window.scrollY;
    function onScroll() {
      const y = window.scrollY;
      if (y < MIN_SCROLL) {
        setVisible(false);
      } else if (Math.abs(y - lastY.current) < JITTER) {
        return; // keep lastY, so slow scrolling still adds up
      } else {
        setVisible(y < lastY.current);
      }
      lastY.current = y;
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  function toTop() {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  }

  return (
    <button
      type="button"
      className={`scroll-top-btn${visible ? " visible" : ""}`}
      onClick={toTop}
      aria-label="Scroll to top"
      title="Scroll to top"
    >
      <i className="bi bi-arrow-up" />
    </button>
  );
}
