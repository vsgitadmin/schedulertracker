"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import SearchableDropdown from "./SearchableDropdown";

const MONTHS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];
const DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, "0"));

/**
 * Role-conditional field set shared by the Add User and Edit User forms —
 * only the fields relevant to the selected role are included in what gets
 * submitted (the parent builds its payload from `form`, so there's no need
 * for the original's "disable hidden checkboxes" DOM trick).
 */
export default function UserRoleFields({ form, setForm, teamLeadAndMgmtUsernames }) {
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const isClient = form.role === "client";
  const { data: masterLists } = useQuery({ queryKey: ["projects"], queryFn: () => api.get("/projects"), enabled: isClient });
  const { data: deptData } = useQuery({ queryKey: ["departments"], queryFn: () => api.get("/departments"), enabled: !isClient });
  const departments = (deptData?.departments || []).filter((d) => d.kind !== "zonal");
  const zonalTeams = (deptData?.departments || []).filter((d) => d.kind === "zonal");
  // Each department may be linked to one zonal team (Departments page); `linked_id` is that team.
  const linkedTeamOf = (deptId) => departments.find((d) => d._id === deptId)?.linked_id || "";

  // Choosing a department fills in its linked zonal team. If the new department has none, the
  // zonal team is cleared only when it was the old department's linked one (a manual pick stays).
  function selectDepartment(deptId) {
    setForm((f) => {
      const linked = linkedTeamOf(deptId);
      const wasAuto = f.zonal_team_id && f.zonal_team_id === linkedTeamOf(f.department_id);
      return { ...f, department_id: deptId, zonal_team_id: linked || (wasAuto ? "" : f.zonal_team_id) };
    });
  }

  return (
    <>
      <div className="mb-2">
        <label className="form-label">Email (optional)</label>
        <input type="email" className="form-control" placeholder="name@example.com" value={form.email || ""} onChange={(e) => set({ email: e.target.value })} />
        <div className="small text-muted mt-1">Login details are sent here when the user is added or their password is changed.</div>
      </div>

      <div className="mb-2">
        <label className="form-label">Role</label>
        <select className="form-select" value={form.role} onChange={(e) => set({ role: e.target.value })}>
          <option value="team_lead">Team Lead</option>
          <option value="management">Management</option>
          <option value="finance">Finance</option>
          <option value="qaqc">QAQC</option>
          <option value="user">User</option>
          <option value="coordinator">Coordinator</option>
          <option value="client">Client</option>
          <option value="reviewer">Reviewer</option>
          <option value="admin">Admin</option>
        </select>
        {form.role === "reviewer" && (
          <div className="small text-muted mt-1">Sees the pages an admin does, view only, except Settings, Users, Bulk Upload, Percentage &amp; Amount, Target and the logs. Can download Reports and Weekly Status, nothing else.</div>
        )}
      </div>

      {!isClient && (
        <div className="mb-2">
          <label className="form-label">Department</label>
          <select className="form-select" value={form.department_id || ""} onChange={(e) => selectDepartment(e.target.value)}>
            <option value="">— None —</option>
            {departments.map((d) => (
              <option key={d._id} value={d._id}>{d.name}</option>
            ))}
          </select>
          {deptData && !departments.length && (
            <div className="small text-muted mt-1">
              No departments yet — <a href="/departments">add one</a>.
            </div>
          )}
        </div>
      )}

      {!isClient && (
        <div className="mb-2">
          <label className="form-label">Zonal Team</label>
          <select className="form-select" value={form.zonal_team_id || ""} onChange={(e) => set({ zonal_team_id: e.target.value })}>
            <option value="">— None —</option>
            {zonalTeams.map((d) => (
              <option key={d._id} value={d._id}>{d.name}</option>
            ))}
          </select>
          <div className="small text-muted mt-1">
            Filled in from the department&apos;s linked zonal team; you can still change it. A Zonal Holiday for this team marks this user&apos;s submissions as &quot;team on leave&quot;.
            {deptData && !zonalTeams.length && <> No zonal teams yet — <a href="/departments">create one</a>.</>}
          </div>
        </div>
      )}

      {isClient && (
        <div className="mb-2 border rounded p-2">
          <div className="fw-semibold mb-1">Linked Client</div>
          <div className="small text-muted mb-1">This login sees only this client&apos;s projects that list its email (above) under Client Project Manager Email, and can answer the RFIs sent to them.</div>
          <SearchableDropdown strict value={form.client_name || ""} onChange={(v) => set({ client_name: v })} options={masterLists?.clients || []} placeholder="Search client…" />
        </div>
      )}

      {form.role === "management" && (
        <div className="mb-2 border rounded p-2">
          <div className="fw-semibold mb-1">Allowed Teams</div>
          {teamLeadAndMgmtUsernames.map((u) => (
            <label key={u} className="d-block">
              <input
                type="checkbox"
                className="form-check-input me-1"
                checked={form.allowed_teams_chk?.includes(u) || false}
                onChange={(e) =>
                  set({
                    allowed_teams_chk: e.target.checked
                      ? [...(form.allowed_teams_chk || []), u]
                      : (form.allowed_teams_chk || []).filter((x) => x !== u),
                  })
                }
              />
              {u}
            </label>
          ))}
          <label className="d-block mt-1">
            <input type="checkbox" className="form-check-input me-1" checked={form.cross_team === "1"} onChange={(e) => set({ cross_team: e.target.checked ? "1" : "0" })} />
            Allow all team leads to view each other&apos;s records
          </label>
        </div>
      )}

      {form.role === "admin" && (
        <div className="mb-2 border rounded p-2">
          <div className="fw-semibold mb-1">Linked Management &amp; Team Leads</div>
          <div className="small text-muted mb-1">Their targets add up to this admin&apos;s Auto target. Doesn&apos;t limit what the admin can see.</div>
          {teamLeadAndMgmtUsernames.map((u) => (
            <label key={u} className="d-block">
              <input
                type="checkbox"
                className="form-check-input me-1"
                checked={form.allowed_teams_chk?.includes(u) || false}
                onChange={(e) =>
                  set({
                    allowed_teams_chk: e.target.checked
                      ? [...(form.allowed_teams_chk || []), u]
                      : (form.allowed_teams_chk || []).filter((x) => x !== u),
                  })
                }
              />
              {u}
            </label>
          ))}
        </div>
      )}

      {(form.role === "user" || form.role === "coordinator" || form.role === "qaqc") && (
        <div className="mb-2 border rounded p-2">
          <div className="fw-semibold mb-1">Linked Team Leads</div>
          {teamLeadAndMgmtUsernames.map((u) => (
            <label key={u} className="d-block">
              <input
                type="checkbox"
                className="form-check-input me-1"
                checked={form.linked_tls_chk?.includes(u) || false}
                onChange={(e) =>
                  set({
                    linked_tls_chk: e.target.checked
                      ? [...(form.linked_tls_chk || []), u]
                      : (form.linked_tls_chk || []).filter((x) => x !== u),
                  })
                }
              />
              {u}
            </label>
          ))}
          {form.role === "qaqc" && (
            <div className="mt-2 p-2 bg-light rounded">
              <div className="fw-semibold small mb-1">Default Team (auto-selected on login)</div>
              <label className="d-block">
                <input type="radio" name="default_tl_radio" className="form-check-input me-1" checked={!form.default_tl_radio} onChange={() => set({ default_tl_radio: "" })} />
                None
              </label>
              {(form.linked_tls_chk || []).map((u) => (
                <label key={u} className="d-block">
                  <input type="radio" name="default_tl_radio" className="form-check-input me-1" checked={form.default_tl_radio === u} onChange={() => set({ default_tl_radio: u })} />
                  {u}
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      {!isClient && <div className="row g-2 mb-2">
        <div className="col">
          <label className="form-label">Birthday Month</label>
          <select className="form-select" value={form.bday_month || ""} onChange={(e) => set({ bday_month: e.target.value })}>
            <option value="">—</option>
            {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div className="col">
          <label className="form-label">Day</label>
          <select className="form-select" value={form.bday_day || ""} onChange={(e) => set({ bday_day: e.target.value })}>
            <option value="">—</option>
            {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
      </div>}
    </>
  );
}
