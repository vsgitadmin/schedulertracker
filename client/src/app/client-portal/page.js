"use client";
import { useMemo, useState } from "react";
import AppLayout from "../../components/AppLayout";
import ClientChangeOrderTable from "../../components/ClientChangeOrderTable";
import ClientData from "../../components/ClientData";
import ClientRfiCard from "../../components/ClientRfiCard";
import PageHero from "../../components/PageHero";
import Pager from "../../components/Pager";
import RfiMarkupWorkspace from "../../components/RfiMarkupWorkspace";
import StatPill from "../../components/StatPill";
import { projectHref } from "../../lib/clientPortal";
import { CLIENT_RFI_MARKUP } from "../../lib/markupKinds";

const PAGE_SIZE = 25;

/** A client's RFIs (which they answer here), change orders and projects (view only). Their submissions are on the Records page. */
export default function ClientPortalPage() {
  return (
    <AppLayout allow={["client"]}>
      <ClientData>{(data) => <ClientPortal data={data} />}</ClientData>
    </AppLayout>
  );
}

function ClientPortal({ data }) {
  const [tab, setTab] = useState("rfis");
  const [project, setProject] = useState("");
  const [search, setSearch] = useState("");
  const [rfiFilter, setRfiFilter] = useState("open");
  const [page, setPage] = useState(1);
  const [markupRfiId, setMarkupRfiId] = useState(null);
  // Looked up by id, so an answer given inside the workspace shows as soon as the data refetches.
  const markupRfi = data.rfis.find((r) => r.id === markupRfiId) || null;

  const scoped = useMemo(() => {
    const inProject = (r) => !project || r.project === project;
    return {
      rfis: data.rfis.filter(inProject),
      change_orders: data.change_orders.filter(inProject),
      projects: data.projects.filter((p) => !project || p.name === project),
    };
  }, [data, project]);

  const open = scoped.rfis.filter((r) => !r.answered);
  const overdue = open.filter((r) => r.status === "Overdue");
  const answered = scoped.rfis.filter((r) => r.answered);
  const rfiLists = { open, overdue, answered, all: scoped.rfis };

  const q = search.trim().toLowerCase();
  const matches = (...values) => !q || values.join(" ").toLowerCase().includes(q);
  const rfis = rfiLists[rfiFilter].filter((r) => matches(r.title, r.rfi_number, r.type, r.project, ...r.questions.map((x) => x.text)));
  const changeOrders = scoped.change_orders.filter((c) => matches(c.co_number, c.description, c.project));
  const projects = scoped.projects.filter((p) => matches(p.name, p.job_number, p.po_number, p.status));

  const list = { rfis, change_orders: changeOrders, projects }[tab];
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const rows = list.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const reset = (fn) => (value) => {
    fn(value);
    setPage(1);
  };
  const showRfis = reset((filter) => {
    setTab("rfis");
    setRfiFilter(filter);
  });
  const tabs = [
    { key: "rfis", label: "RFIs", icon: "bi-question-circle", count: scoped.rfis.length },
    { key: "change_orders", label: "Change Orders", icon: "bi-arrow-left-right", count: scoped.change_orders.length },
    { key: "projects", label: "Projects", icon: "bi-folder", count: scoped.projects.length },
  ];

  return (
    <>
      <PageHero theme="navy" icon="bi-building" title={data.client} meta={`${data.projects.length} project${data.projects.length === 1 ? "" : "s"}`} />

      <div className="stats-bar">
        <StatPill num={open.length} label="Awaiting your response" color="#b45309" active={tab === "rfis" && rfiFilter === "open"} onClick={() => showRfis("open")} />
        <StatPill num={overdue.length} label="Overdue" color="#c0392b" active={tab === "rfis" && rfiFilter === "overdue"} onClick={() => showRfis("overdue")} />
        <StatPill num={answered.length} label="Answered" color="#15803d" active={tab === "rfis" && rfiFilter === "answered"} onClick={() => showRfis("answered")} />
        <StatPill num={scoped.rfis.length} label="All RFIs" active={tab === "rfis" && rfiFilter === "all"} onClick={() => showRfis("all")} />
      </div>

      <div className="filter-bar filter-even d-flex flex-wrap gap-2">
        <select className="form-select" style={{ maxWidth: 360 }} aria-label="Project" value={project} onChange={(e) => reset(setProject)(e.target.value)}>
          <option value="">All projects</option>
          {data.projects.map((p) => (
            <option key={p.name} value={p.name}>{p.name}</option>
          ))}
        </select>
        <input className="form-control" style={{ maxWidth: 280 }} placeholder="Search…" aria-label="Search" value={search} onChange={(e) => reset(setSearch)(e.target.value)} />
      </div>

      <ul className="nav nav-tabs cp-tabs mb-3">
        {tabs.map((t) => (
          <li className="nav-item" key={t.key}>
            <button type="button" className={`nav-link${tab === t.key ? " active" : ""}`} aria-current={tab === t.key ? "page" : undefined} onClick={() => reset(setTab)(t.key)}>
              <i className={`bi ${t.icon}`} /> {t.label} <span className="badge bg-secondary">{t.count}</span>
            </button>
          </li>
        ))}
      </ul>

      {!list.length ? (
        <div className="empty-state">
          <i className="bi bi-inbox" />
          <div>{!data.projects.length ? "No projects are linked to your login yet. Please contact Vectorshades." : tab === "rfis" && rfiFilter === "open" && !q ? "No RFIs are waiting for your response." : "Nothing to show."}</div>
        </div>
      ) : tab === "rfis" ? (
        rows.map((r) => <ClientRfiCard key={r.id} rfi={r} clientName={data.client} onViewMarkup={(rfi) => setMarkupRfiId(rfi.id)} />)
      ) : tab === "change_orders" ? (
        <ClientChangeOrderTable rows={rows} />
      ) : (
        <ProjectList rows={rows} />
      )}
      <Pager page={current} pages={pages} onChange={setPage} total={list.length} pageSize={PAGE_SIZE} />

      {/* Outside the cards so clicks inside it don't reach them. */}
      <RfiMarkupWorkspace open={!!markupRfi} onClose={() => setMarkupRfiId(null)} rfi={markupRfi} kind={CLIENT_RFI_MARKUP} canEdit={false} />
    </>
  );
}

const PROJECT_PILL = {
  Active: ["green", "bi-play-circle-fill"],
  "On Hold": ["amber", "bi-pause-circle-fill"],
  Cancelled: ["red", "bi-x-circle-fill"],
  Completed: ["blue", "bi-check-circle-fill"],
};

function ProjectList({ rows }) {
  return (
    <div className="cp-list cp-list-projects">
      <div className="cp-row cp-head" aria-hidden="true">
        <span>Project</span><span>Project #</span><span>PO Number</span><span>Status</span><span />
      </div>
      {rows.map((p) => {
        const [color, icon] = PROJECT_PILL[p.status] || PROJECT_PILL.Active;
        return (
          <a key={p.name} className="cp-row" href={projectHref(p.name)}>
            <span className="cp-p-name"><i className="bi bi-folder-fill" /> {p.name}</span>
            <span className="cp-p-field"><span>Project # </span>{p.job_number || "—"}</span>
            <span className="cp-p-field"><span>PO </span>{p.po_number || "—"}</span>
            <span className="cp-p-status"><span className={`cp-pill cp-pill-${color}`}><i className={`bi ${icon}`} /> {p.status}</span></span>
            <i className="bi bi-chevron-right cp-p-arrow" />
          </a>
        );
      })}
    </div>
  );
}
