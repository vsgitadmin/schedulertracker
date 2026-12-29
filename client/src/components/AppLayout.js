"use client";
import { PageSkeleton } from "./Skeleton";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../lib/AuthContext";
import NotificationBell from "./NotificationBell";
import Modal from "./Modal";
import ScrollTopButton from "./ScrollTopButton";
import ReportsExportModal from "./ReportsExportModal";
import BackupModal from "./BackupModal";
import UserRoleFields from "./UserRoleFields";
import ClientReplyBadge from "./ClientReplyBadge";
import { api, ApiError } from "../lib/api";
import { ROLE_BADGE_STYLES } from "../lib/statusStyles";
import { useToast } from "../lib/ToastContext";
import { toastUserSaved } from "../lib/emailStatus";
import { isAdminView, isReviewer, REVIEWER_HIDDEN_PATHS } from "../lib/roles";
import { useNavLink } from "../lib/useNavLink";

// Pages reached from the "⋮" menu: its button is highlighted while one of them is open.
const ADMIN_MENU_PATHS = ["/settings", "/users", "/departments", "/holidays", "/suggestions", "/bulk-upload", "/project-billing", "/targets", "/activity-log", "/request-log"];

/** The less-used admin links — shared by the desktop "⋮" menu and the mobile ☰ menu.
 * `viewOnly` (reviewer): without the REVIEWER_HIDDEN_PATHS pages, Add User and Backup. */
function AdminMenuItems({ onAddUser, onBackup, itemRole, viewOnly = false }) {
  const { navLink } = useNavLink();
  return (
    <>
      {!viewOnly && (
        <>
          <a {...navLink("/settings")} role={itemRole}><i className="bi bi-gear-fill" /> Settings</a>
          <a {...navLink("/users")} role={itemRole}><i className="bi bi-people-fill" /> Users</a>
        </>
      )}
      <a {...navLink("/departments")} role={itemRole}><i className="bi bi-diagram-3-fill" /> Departments</a>
      <a {...navLink("/holidays")} role={itemRole}><i className="bi bi-calendar-heart-fill" /> Holidays</a>
      <a {...navLink("/suggestions")} role={itemRole}><i className="bi bi-lightbulb-fill" /> Client Suggestions</a>
      {!viewOnly && (
        <a href="#" role={itemRole} onClick={(e) => { e.preventDefault(); onAddUser(); }}>
          <i className="bi bi-person-plus-fill" /> Add User
        </a>
      )}
      {!viewOnly && <a {...navLink("/bulk-upload")} role={itemRole}><i className="bi bi-cloud-upload-fill" /> Bulk Upload</a>}
      {!viewOnly && (
        <>
          <a {...navLink("/project-billing")} role={itemRole}><i className="bi bi-currency-dollar" /> Percentage &amp; Amount</a>
          <a {...navLink("/targets")} role={itemRole}><i className="bi bi-bullseye" /> Target</a>
          <a {...navLink("/activity-log")} role={itemRole}><i className="bi bi-clipboard-data-fill" /> Activity Log</a>
          <a {...navLink("/request-log")} role={itemRole}><i className="bi bi-hdd-network-fill" /> Request Log</a>
        </>
      )}
      {!viewOnly && (
        <a href="#" role={itemRole} onClick={(e) => { e.preventDefault(); onBackup(); }}>
          <i className="bi bi-database-fill-down" /> Backup
        </a>
      )}
    </>
  );
}

/**
 * Admin-only "⋮" overflow menu in the navbar — holds the less-used admin
 * links (Settings, Users, Departments, Holidays, Add User, Bulk Upload, Percentage & Amount, Target, Activity Log, Request Log, Backup) so the
 * top bar stays on one line. Closes on outside click, Escape, or picking an item.
 */
function AdminMoreMenu({ onAddUser, onBackup, viewOnly }) {
  const { isCurrent } = useNavLink();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="st-more" ref={ref}>
      <button
        type="button"
        className={`st-more-btn${ADMIN_MENU_PATHS.some(isCurrent) ? " current" : ""}`}
        aria-label="More admin options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <i className="bi bi-three-dots-vertical" />
      </button>
      {open && (
        <div className="st-more-menu" role="menu">
          <AdminMenuItems
            itemRole="menuitem"
            viewOnly={viewOnly}
            onAddUser={() => { setOpen(false); onAddUser(); }}
            onBackup={() => { setOpen(false); onBackup(); }}
          />
        </div>
      )}
    </div>
  );
}

const EMPTY_USER_FORM ={ username: "", password: "", confirm_password: "", role: "team_lead", allowed_teams_chk: [], cross_team: "0", linked_tls_chk: [], default_tl_radio: "", client_name: "", department_id: "", zonal_team_id: "", email: "", bday_month: "", bday_day: "" };

/**
 * Persistent role-aware layout — the React equivalent of base.html's navbar +
 * role-conditional nav links. Wrap every authenticated page in this.
 * `allow` (optional array of roles) redirects to /login (not authenticated)
 * or back to the dashboard (wrong role) — mirrors Flask's `login_required`
 * plus the many inline `if session.get("role") not in (...)` checks.
 * A reviewer gets into every page an admin does (view only), except REVIEWER_HIDDEN_PATHS.
 */
export default function AppLayout({ children, allow, clientAllowed = false }) {
  const { user, loading, logout } = useAuth();
  const toast = useToast();
  const router = useRouter();
  const { navLink, isCurrent } = useNavLink();
  const [addUserOpen, setAddUserOpen] = useState(false);
  const [addForm, setAddForm] = useState(EMPTY_USER_FORM);
  const [teamLeadAndMgmt, setTeamLeadAndMgmt] = useState([]);
  const [reportsOpen, setReportsOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false); // ☰ menu, small screens only
  const navRef = useRef(null);

  useEffect(() => {
    if (!navOpen) return;
    const onDown = (e) => { if (navRef.current && !navRef.current.contains(e.target)) setNavOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setNavOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [navOpen]);

  // A page with no `allow` is for any staff role; clients only get in with `clientAllowed`.
  const reviewerHidden = isReviewer(user) && REVIEWER_HIDDEN_PATHS.some(isCurrent);
  const denied = !!user && (reviewerHidden || (allow ? !allow.includes(user.role) && !(isReviewer(user) && allow.includes("admin")) : user.role === "client" && !clientAllowed));

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace("/login");
      return;
    }
    if (denied) {
      router.replace("/");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user]);

  useEffect(() => {
    if (!addUserOpen || !user || user.role !== "admin") return;
    api.get("/users").then((d) => {
      setTeamLeadAndMgmt(d.users.filter((u) => ["team_lead", "management"].includes(u.role)).map((u) => u.username).sort());
    });
  }, [addUserOpen, user]);

  const [addingUser, setAddingUser] = useState(false); // saving waits for the login-details email
  async function submitAddUser() {
    setAddingUser(true);
    try {
      const res = await api.post("/users", {
        new_username: addForm.username,
        new_password: addForm.password,
        confirm_password: addForm.confirm_password,
        new_role: addForm.role,
        allowed_teams_chk: addForm.allowed_teams_chk,
        cross_team: addForm.cross_team,
        linked_tls_chk: addForm.linked_tls_chk,
        default_tl_radio: addForm.default_tl_radio,
        client_name: addForm.client_name,
        department_id: addForm.department_id,
        zonal_team_id: addForm.zonal_team_id,
        email: addForm.email,
        bday_month: addForm.bday_month,
        bday_day: addForm.bday_day,
      });
      setAddUserOpen(false);
      setAddForm(EMPTY_USER_FORM);
      toastUserSaved(toast, `User "${addForm.username}" added.`, res.email_status);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to add user.");
    } finally {
      setAddingUser(false);
    }
  }

  if (loading || !user || denied) {
    return (
      <PageSkeleton />
    );
  }

  const role = user.role;
  const adminView = isAdminView(user);
  const viewOnly = isReviewer(user);
  const roleStyle = ROLE_BADGE_STYLES[role] || ROLE_BADGE_STYLES.user;

  return (
    <div className="d-flex flex-column" style={{ minHeight: "100vh" }}>
      <nav className="st-navbar" ref={navRef}>
        <a href="/" className="d-flex align-items-center gap-2 text-decoration-none">
          <img
            src="/project-one-logo.png"
            alt="Vectorshades Project One"
            className="st-brand-banner"
          />
        </a>

        <div className="st-nav-right">
          <div
            id="st-nav-menu"
            className={`st-nav-menu${navOpen ? " open" : ""}`}
            onClick={(e) => { if (e.target.closest("a, button")) setNavOpen(false); }}
          >
            <span className="st-nav-user d-flex align-items-center gap-1">
              <i className="bi bi-person-circle" /> {user.username}
              <span className="badge" style={{ background: roleStyle.bg, color: roleStyle.fg, fontSize: "0.65rem" }}>
                {role.toUpperCase()}
              </span>
            </span>

            {(adminView || ["management", "team_lead"].includes(role)) && (
              <>
                <a {...navLink("/dashboard")}><i className="bi bi-pie-chart-fill" /> Dashboard</a>
                <a {...navLink("/projects")}><i className="bi bi-folder-fill" /> Projects</a>
                <a {...navLink("/completed-log")}><i className="bi bi-check2-square" /> Completed Log</a>
              </>
            )}
            {["user", "coordinator"].includes(role) && (
              <a {...navLink("/projects")}><i className="bi bi-folder-fill" /> Projects</a>
            )}
            {(adminView || ["management", "team_lead", "qaqc", "user", "coordinator"].includes(role)) && (
              <>
                <a {...navLink("/editing-log")}><i className="bi bi-pencil-square" /> Editing Log</a>
                <a {...navLink("/issues")}><i className="bi bi-bug-fill" /> Issues</a>
              </>
            )}
            {(adminView || ["management", "team_lead", "qaqc"].includes(role)) && (
              <a href="#" onClick={(e) => { e.preventDefault(); setReportsOpen(true); }}>
                <i className="bi bi-file-earmark-bar-graph-fill" /> Reports
              </a>
            )}
            {adminView && (
              <a {...navLink("/management-dashboard")}><i className="bi bi-graph-up-arrow" /> Management Dashboard</a>
            )}
            {role === "client" && (
              <>
                <a {...navLink("/client-portal")}><i className="bi bi-folder-fill" /> RFIs &amp; Projects</a>
                <a {...navLink("/suggestions")}><i className="bi bi-lightbulb-fill" /> Suggestions<ClientReplyBadge /></a>
              </>
            )}
            {(adminView || role === "finance") && (
              <>
                <a {...navLink("/finance-dashboard")}><i className="bi bi-cash-coin" /> Finance Dashboard</a>
                <a {...navLink("/project-dashboard")}><i className="bi bi-building" /> Project Dashboard</a>
              </>
            )}
            {!adminView && <a {...navLink("/holidays")}><i className="bi bi-calendar-heart-fill" /> Holidays</a>}
            {adminView && (
              <div className="st-nav-mobile-only">
                <AdminMenuItems viewOnly={viewOnly} onAddUser={() => setAddUserOpen(true)} onBackup={() => setBackupOpen(true)} />
              </div>
            )}
            <div className="st-nav-mobile-only">
              <button type="button" className="btn btn-sm btn-outline-light w-100" onClick={logout}>
                <i className="bi bi-box-arrow-right" /> Logout
              </button>
            </div>
          </div>
          <div className="st-nav-actions ms-auto d-flex align-items-center gap-3">
            {(adminView || role === "management") && <NotificationBell />}
            {role === "team_lead" && <NotificationBell remindersOnly />}
            {adminView && <AdminMoreMenu viewOnly={viewOnly} onAddUser={() => setAddUserOpen(true)} onBackup={() => setBackupOpen(true)} />}
            <button className="st-nav-logout btn btn-sm btn-outline-light" onClick={logout}>
              <i className="bi bi-box-arrow-right" /> Logout
            </button>
            <button
              type="button"
              className="st-nav-toggle"
              aria-label={navOpen ? "Close menu" : "Open menu"}
              aria-expanded={navOpen}
              aria-controls="st-nav-menu"
              onClick={() => setNavOpen((o) => !o)}
            >
              <i className={`bi ${navOpen ? "bi-x-lg" : "bi-list"}`} />
            </button>
          </div>
        </div>
      </nav>
      <main className="p-3 flex-fill">{children}</main>
      <footer className="st-footer">
        &copy; {new Date().getFullYear()} Vectorshades LLC. All rights reserved.
        <span className="st-footer-sep">|</span>
        <i className="bi bi-lightning-charge-fill st-footer-bolt" /> Developed by R &amp; D Department, Vectorshades LLC
      </footer>
      <ScrollTopButton />

      {role === "admin" && (
        <Modal
          open={addUserOpen}
          onClose={() => setAddUserOpen(false)}
          title="Add User"
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setAddUserOpen(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={submitAddUser} disabled={addingUser}>{addingUser ? "Adding…" : "Add"}</button>
            </>
          }
        >
          <label className="form-label">Username</label>
          <input className="form-control mb-2" value={addForm.username} onChange={(e) => setAddForm((f) => ({ ...f, username: e.target.value }))} />
          <label className="form-label">Password</label>
          <input type="password" className="form-control mb-2" value={addForm.password} onChange={(e) => setAddForm((f) => ({ ...f, password: e.target.value }))} />
          <label className="form-label">Confirm Password</label>
          <input type="password" className="form-control mb-2" value={addForm.confirm_password} onChange={(e) => setAddForm((f) => ({ ...f, confirm_password: e.target.value }))} />
          <UserRoleFields form={addForm} setForm={setAddForm} teamLeadAndMgmtUsernames={teamLeadAndMgmt} />
        </Modal>
      )}

      {role === "admin" && <BackupModal open={backupOpen} onClose={() => setBackupOpen(false)} />}

      {(adminView || ["management", "team_lead", "qaqc"].includes(role)) && (
        <ReportsExportModal open={reportsOpen} onClose={() => setReportsOpen(false)} role={role} />
      )}
    </div>
  );
}
