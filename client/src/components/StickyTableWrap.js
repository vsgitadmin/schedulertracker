"use client";
import { useEffect, useRef, useState } from "react";

/** `.table-wrap` whose header sticks to the top of the page. A table too wide for
 * it scrolls sideways inside its own box instead (the header doesn't stick then),
 * so it never drags the whole page wider than the screen. */
export default function StickyTableWrap({ className = "", children }) {
  const ref = useRef(null);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const wrap = ref.current;
    const table = wrap?.querySelector("table");
    if (!table) return;
    const check = () => setOverflowing(table.offsetWidth > wrap.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(wrap);
    ro.observe(table);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={ref} className={`table-wrap table-wrap-page-sticky${overflowing ? " is-overflowing" : ""}${className ? ` ${className}` : ""}`}>
      {children}
    </div>
  );
}
