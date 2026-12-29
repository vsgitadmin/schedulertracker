"use client";
import { useEffect, useState } from "react";
import { useToast } from "../lib/ToastContext";
import { ApiError } from "../lib/api";

function sameMembers(a, b) {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/**
 * Settings > Teams — extra team names (free text, not user accounts) that are
 * offered in the Team dropdown of Add/Edit Record for everyone who can add
 * records (admin / management / team lead). Same card look as
 * PermissionEditor, saved independently.
 */
export default function TeamsEditor({ initial, onSave, readOnly = false }) {
  const toast = useToast();
  const [teams, setTeams] = useState(initial || []);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setTeams(initial || []);
  }, [initial]);

  const isDirty = !sameMembers(teams, initial || []);

  function addTeam() {
    const t = name.trim();
    if (!t) return;
    if (teams.some((x) => x.toLowerCase() === t.toLowerCase())) {
      toast.error(`"${t}" is already in the list.`);
      return;
    }
    setTeams((prev) => [...prev, t]);
    setName("");
  }

  async function handleSave() {
    setSaving(true);
    try {
      await onSave(teams);
      toast.success("Teams saved.");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Failed to save teams.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="detail-panel settings-permission-card">
      <div className="detail-panel-header dp-header-blue">
        <div className="dp-header-row">
          <div className="dp-header-left">
            <span className="dp-icon dp-icon-blue">
              <i className="bi bi-people-fill" />
            </span>
            <div className="dp-header-title">Teams</div>
          </div>
        </div>
      </div>

      <div className="detail-panel-body d-flex flex-column flex-grow-1">
        <p className="text-muted small">
          Team names added here appear in the Team dropdown of Add/Edit Record for every user who can add records, alongside their usual teams.
        </p>

        {!readOnly && <>
        <label className="form-label small mb-1">Add a team</label>
        <div className="input-group input-group-sm">
          <input
            className="form-control"
            placeholder="Team name…"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addTeam();
              }
            }}
          />
          <button type="button" className="btn btn-outline-primary" onClick={addTeam} disabled={!name.trim()}>
            <i className="bi bi-plus-lg" /> Add
          </button>
        </div>
        </>}

        <div className="d-flex flex-wrap gap-2 mt-3 mb-1 flex-grow-1">
          {teams.length > 0 ? (
            teams.map((t) => (
              <span key={t} className="settings-user-chip">
                <i className="bi bi-people-fill" />
                {t}
                {!readOnly && <button type="button" className="settings-chip-remove" aria-label={`Remove ${t}`} onClick={() => setTeams((prev) => prev.filter((x) => x !== t))}>
                  <i className="bi bi-x" />
                </button>}
              </span>
            ))
          ) : (
            <span className="text-muted small">No teams added yet.</span>
          )}
        </div>

        <div className="d-flex gap-2 align-items-center mt-3">
          {isDirty && (
            <button type="button" className="btn btn-primary btn-sm" onClick={handleSave} disabled={saving}>
              <i className="bi bi-check2" /> Save
            </button>
          )}
          <span className="text-muted small">{teams.length} team{teams.length === 1 ? "" : "s"}</span>
        </div>
      </div>
    </div>
  );
}
