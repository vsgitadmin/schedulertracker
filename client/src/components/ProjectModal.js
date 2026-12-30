"use client";
import { useEffect, useState } from "react";
import SearchableDropdown from "./SearchableDropdown";

// MAX_RECIPIENTS in server/src/services/rfiEmail.js.
const MAX_EMAILS = 20;

/**
 * Add/Edit Project — same modal pattern as ClientModal/CreateRfiModal. The
 * client field is a `strict` SearchableDropdown: it can only ever hold one
 * of `clients` (an existing client's exact name), never arbitrary typed
 * text, so a project can't end up pointing at a client that doesn't exist.
 * `initial` (edit mode) is the project's current { name, client }. In add
 * mode, `presetClient` pre-fills the client field — used by each client
 * card's own "+ Add project" shortcut so adding one doesn't require
 * re-picking the client from the full list. Job Number and Client Project
 * Manager are optional — they fill the Weekly Status report's header. The
 * PM's emails (optional, one or more; saved as one ", " list) are who RFI emails to the client are addressed to. PO
 * Number (the client's purchase order) is optional too. Team (one of `teams`,
 * optional) is who the project is assigned to: that team can open its detail page.
 */
export default function ProjectModal({ open, onClose, onSubmit, submitting, initial, presetClient, clients, teams = [] }) {
  const [name, setName] = useState("");
  const [client, setClient] = useState("");
  const [team, setTeam] = useState("");
  const [jobNumber, setJobNumber] = useState("");
  const [clientPm, setClientPm] = useState("");
  const [clientPmEmails, setClientPmEmails] = useState([""]); // one per box; always at least one box
  const [poNumber, setPoNumber] = useState("");
  const isEdit = !!initial;

  useEffect(() => {
    if (open) {
      setName(initial?.name || "");
      setClient(initial?.client || presetClient || "");
      setTeam(initial?.team || "");
      setJobNumber(initial?.job_number || "");
      setClientPm(initial?.client_project_manager || "");
      setClientPmEmails((initial?.client_project_manager_email || "").split(", "));
      setPoNumber(initial?.po_number || "");
    }
  }, [open, initial, presetClient]);

  if (!open) return null;

  function handleSubmit(e) {
    e.preventDefault();
    if (!name.trim() || !client.trim()) return;
    onSubmit({ name: name.trim(), client: client.trim(), team, job_number: jobNumber.trim(), client_project_manager: clientPm.trim(), client_project_manager_email: clientPmEmails.map((e) => e.trim()).filter(Boolean).join(", "), po_number: poNumber.trim() });
  }

  return (
    <div className="st-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="st-modal co-modal" style={{ maxWidth: 440 }}>
        <div className="co-modal-header">
          <div className="co-modal-header-icon">
            <i className="bi bi-folder-fill" />
          </div>
          <div>
            <div className="co-modal-title">{isEdit ? "Edit Project" : "Add New Project"}</div>
            <div className="co-modal-subtitle">{isEdit ? initial.name : presetClient ? `Adding to ${presetClient}` : "Every project belongs to a client"}</div>
          </div>
          <button type="button" className="co-modal-close" onClick={onClose} aria-label="Close">
            <i className="bi bi-x-lg" />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="st-modal-body">
            <div className="row g-3">
              <div className="col-12">
                <label className="form-label small fw-bold">
                  Project Name <span className="text-danger">*</span>
                </label>
                <input
                  className="form-control"
                  placeholder="Type a project name…"
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold">
                  Client <span className="text-danger">*</span>
                </label>
                <SearchableDropdown
                  value={client}
                  onChange={setClient}
                  options={clients}
                  placeholder={clients.length ? "Search and select a client…" : "Add a client first…"}
                  strict
                  required
                />
                {!clients.length && <div className="text-muted small mt-1">No clients yet — add one before creating a project.</div>}
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold" htmlFor="project-team">Team</label>
                <select id="project-team" className="form-select" value={team} onChange={(e) => setTeam(e.target.value)}>
                  <option value="">Select a team…</option>
                  {/* A saved team whose user no longer exists stays selectable. */}
                  {(team && !teams.includes(team) ? [...teams, team] : teams).map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
                <div className="text-muted small mt-1">This team can open the project&apos;s detail page.</div>
              </div>
              <div className="col-sm-6">
                <label className="form-label small fw-bold">Job Number</label>
                <input className="form-control" placeholder="e.g. 1111" value={jobNumber} onChange={(e) => setJobNumber(e.target.value)} />
              </div>
              <div className="col-sm-6">
                <label className="form-label small fw-bold">Client Project Manager</label>
                <input className="form-control" placeholder="e.g. John Smith" value={clientPm} onChange={(e) => setClientPm(e.target.value)} />
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold">Client Project Manager Email</label>
                {clientPmEmails.map((email, i) => (
                  <div className="d-flex gap-2 mb-2" key={i}>
                    <input
                      type="email"
                      multiple // so a pasted "a@x.com, b@x.com" is accepted too
                      className="form-control"
                      placeholder="e.g. john@client.com"
                      aria-label={`Client Project Manager Email ${i + 1}`}
                      autoFocus={i > 0 && !email}
                      value={email}
                      onChange={(e) => setClientPmEmails((list) => list.map((x, j) => (j === i ? e.target.value : x)))}
                    />
                    {clientPmEmails.length > 1 && (
                      <button type="button" className="btn btn-outline-danger" aria-label={`Remove email ${i + 1}`} title="Remove" onClick={() => setClientPmEmails((list) => list.filter((_, j) => j !== i))}>
                        <i className="bi bi-x-lg" />
                      </button>
                    )}
                  </div>
                ))}
                {clientPmEmails.length < MAX_EMAILS && (
                  <button type="button" className="btn btn-sm btn-outline-primary" disabled={clientPmEmails.some((e) => !e.trim())} onClick={() => setClientPmEmails((list) => [...list, ""])}>
                    <i className="bi bi-plus-lg" /> Add another email
                  </button>
                )}
                <div className="text-muted small mt-1">RFI emails go to these addresses. A client login sees this project only if its email is listed here.</div>
              </div>
              <div className="col-12">
                <label className="form-label small fw-bold">PO Number</label>
                <input className="form-control" placeholder="e.g. PO-12345" value={poNumber} onChange={(e) => setPoNumber(e.target.value)} />
              </div>
            </div>
          </div>
          <div className="st-modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting || !name.trim() || !client.trim()}>
              {isEdit ? "Save Changes" : "Add Project"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
