"use client";

/**
 * Shared pagination for server-paged tables (Management & Finance dashboards).
 * Shows "Showing x–y of N" when `total`/`pageSize` are given, and page
 * buttons — first/last page plus two either side of the current one — when
 * there's more than one page.
 */
export default function Pager({ page, pages, onChange, total, pageSize }) {
  const hasCount = Number.isFinite(total) && Number.isFinite(pageSize) && total > 0;
  if (!hasCount && (!pages || pages <= 1)) return null;

  const from = hasCount ? (page - 1) * pageSize + 1 : 0;
  const to = hasCount ? Math.min(page * pageSize, total) : 0;
  const nums = pages > 1 ? Array.from({ length: pages }, (_, i) => i + 1).filter((p) => p === 1 || p === pages || Math.abs(p - page) <= 2) : [];

  return (
    <nav className="d-flex flex-wrap align-items-center justify-content-between gap-2 mt-2">
      {hasCount ? (
        <span className="small text-muted">
          Showing {from}–{to} of {total}
        </span>
      ) : (
        <span />
      )}
      {pages > 1 && (
        <ul className="pagination pagination-sm mb-0">
          <li className={`page-item${page <= 1 ? " disabled" : ""}`}>
            <button className="page-link" onClick={() => onChange(Math.max(1, page - 1))}>Prev</button>
          </li>
          {nums.map((p, idx) => (
            <span key={p} style={{ display: "contents" }}>
              {idx > 0 && nums[idx - 1] !== p - 1 && <li className="page-item disabled"><span className="page-link">…</span></li>}
              <li className={`page-item${p === page ? " active" : ""}`}>
                <button className="page-link" onClick={() => onChange(p)}>{p}</button>
              </li>
            </span>
          ))}
          <li className={`page-item${page >= pages ? " disabled" : ""}`}>
            <button className="page-link" onClick={() => onChange(Math.min(pages, page + 1))}>Next</button>
          </li>
        </ul>
      )}
    </nav>
  );
}
