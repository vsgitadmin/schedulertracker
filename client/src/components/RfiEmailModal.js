"use client";
import { useEffect, useState } from "react";
import Modal from "./Modal";
import { useAuth } from "../lib/AuthContext";
import { useToast } from "../lib/ToastContext";
import { MAX_PDF_MB, buildRfiEmailPdf, pdfTooBig, rfiEmailFormData, useRfiEmailAction, useRfiEmailDraft } from "../hooks/useRfiEmail";

const fmtWhen = (iso) =>
  iso ? new Date(iso).toLocaleString("en-US", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const fmtSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** To / Subject / Message of the email to the client; also used by ApproveRfiModal. `form` is { to, subject, body }. */
export function RfiEmailFields({ form, setForm, readOnly = false, isAdmin, clientName, hasSubmission }) {
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  return (
    <>
      <label className="form-label mb-1" htmlFor="rfi-email-to">
        {isAdmin ? "To" : "Client email, after approval"}{clientName && ` (${clientName})`}
      </label>
      <input id="rfi-email-to" className="form-control" value={form.to} onChange={set("to")} readOnly={readOnly} placeholder="client@example.com, another@example.com" />
      {!form.to.trim() && !readOnly && (
        <div className={`form-text${isAdmin ? " text-danger" : ""}`}>
          This project has no Client Project Manager email, and no client login has one. {isAdmin ? "Enter the address to send to." : "You can leave this blank; the admin fills it in when approving."}
        </div>
      )}
      <label className="form-label mb-1 mt-3" htmlFor="rfi-email-subject">Subject</label>
      <input id="rfi-email-subject" className="form-control" maxLength={300} value={form.subject} onChange={set("subject")} readOnly={readOnly} />
      {!hasSubmission && !readOnly && (
        <div className="form-text">No submission is linked to this RFI, so its title is used. Link one to show the submission name instead.</div>
      )}
      <label className="form-label mb-1 mt-3" htmlFor="rfi-email-body">Message</label>
      <textarea id="rfi-email-body" className="form-control" rows={7} maxLength={10000} value={form.body} onChange={set("body")} readOnly={readOnly} />
    </>
  );
}

/**
 * Preview of the email asking the client to answer an RFI. Staff send it for approval, which emails the
 * users picked in Settings ("Client Activity Emails"), not the client; an admin can edit it, then approve and send it to the client, or reject it. The RFI's
 * PDF (cover page with the questions + marked-up drawings) is built here, from its current markups,
 * so the admin sends exactly the file they can open from this preview.
 * `initial` replaces the opening { to, subject, body } (an edited email that failed to send).
 */
export default function RfiEmailModal({ rfiId, onClose, initial }) {
  const { user } = useAuth();
  const toast = useToast();
  const isAdmin = user?.role === "admin";
  const { data, error } = useRfiEmailDraft(rfiId);
  const action = useRfiEmailAction();
  const [form, setForm] = useState(null); // { to, subject, body }
  const [pdf, setPdf] = useState(null); // { blob, url } | { error }
  const [rejecting, setRejecting] = useState(null); // the reason being typed, or null

  useEffect(() => {
    setForm(null);
    setPdf(null);
    setRejecting(null);
  }, [rfiId]);

  useEffect(() => {
    if (!data) return;
    const { to, subject, body } = data.email;
    setForm({ to, subject, body, ...initial });
    if (data.blocked) return;
    let stale = false;
    let url = "";
    (async () => {
      try {
        const blob = await buildRfiEmailPdf(data.rfi);
        if (stale) return;
        url = URL.createObjectURL(blob);
        setPdf({ blob, url });
      } catch (e) {
        if (!stale) setPdf({ error: e.message || "failed" });
      }
    })();
    return () => {
      stale = true;
      if (url) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  if (!rfiId) return null;

  const current = data?.rfi.client_email;
  const pending = current?.status === "Pending";
  const blocked = data?.blocked || "";
  const readOnly = !!blocked || (pending && !isAdmin);
  const approvers = data?.approval_emails_to || [];
  const busy = action.isPending;
  const tooBig = pdf?.blob && pdfTooBig(pdf.blob);
  const close = () => !busy && onClose();

  async function run(name, body) {
    try {
      const res = await action.mutateAsync({ id: rfiId, action: name, body });
      if (res.emailed === false) toast.info(res.message, 9000);
      else toast.success(res.message);
      onClose();
    } catch (e) {
      toast.error(e.message || "Something went wrong.", 8000);
    }
  }

  /** "request" or "send", with the edited email and its PDF. */
  function submit(name) {
    return run(name, rfiEmailFormData(form, data.rev, tooBig ? null : pdf?.blob));
  }

  const notice = blocked
    ? { tone: "warning", text: blocked }
    : pending
      ? {
          tone: "info",
          text: `Requested by ${current.requested_by} on ${fmtWhen(current.requested_at)}. ${
            isAdmin ? "Check it, edit it if needed, then approve it to send it to the client." : "Waiting for an admin to approve it."
          }`,
        }
      : current?.status === "Rejected"
        ? { tone: "danger", text: `Rejected by ${current.reviewed_by} on ${fmtWhen(current.reviewed_at)}${current.reject_reason ? `: ${current.reject_reason}` : "."}` }
        : current?.status === "Sent"
          ? { tone: "success", text: `Already emailed to ${current.to} on ${fmtWhen(current.reviewed_at)} (approved by ${current.reviewed_by}). Sending again emails the client a second time.` }
          : null;

  const footer =
    rejecting !== null ? (
      <>
        <button type="button" className="btn btn-secondary" onClick={() => setRejecting(null)} disabled={busy}>Back</button>
        <button type="button" className="btn btn-danger" onClick={() => run("reject", { rev: data.rev, reason: rejecting })} disabled={busy}>
          Reject email
        </button>
      </>
    ) : (
      <>
        {pending && isAdmin && (
          <button type="button" className="btn btn-outline-danger me-auto" onClick={() => setRejecting("")} disabled={busy}>Reject</button>
        )}
        <button type="button" className="btn btn-secondary" onClick={close} disabled={busy}>{readOnly ? "Close" : "Cancel"}</button>
        {form && !readOnly && (isAdmin ? (
          <button type="button" className="btn btn-success" onClick={() => submit("send")} disabled={busy || !pdf?.blob || tooBig || !form.to.trim()}>
            {busy ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-send" />} {pending ? "Approve & send to client" : "Send to client"}
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => submit("request")} disabled={busy || !pdf}>
            {busy ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-send" />} Send for approval
          </button>
        ))}
      </>
    );

  return (
    <Modal open onClose={close} title={pending && isAdmin ? "Approve email to client" : "Email preview"} maxWidth={680} footer={footer}>
      {error ? (
        <div className="alert alert-danger mb-0">{error.message}</div>
      ) : !form ? (
        <div className="text-muted"><span className="spinner-border spinner-border-sm" /> Loading…</div>
      ) : (
        <>
          {notice && <div className={`alert alert-${notice.tone} py-2 small`}>{notice.text}</div>}
          {rejecting !== null ? (
            <>
              <label className="form-label" htmlFor="rfi-email-reason">Reason (optional, shown to the requester)</label>
              <textarea id="rfi-email-reason" className="form-control" rows={3} maxLength={500} value={rejecting} onChange={(e) => setRejecting(e.target.value)} autoFocus />
            </>
          ) : (
            <>
              {!isAdmin && !readOnly && (
                <div className="alert alert-info py-2 small">
                  {approvers.length ? (
                    <>This goes to <b>{approvers.join(", ")}</b> for approval, not to the client. The client gets it once an admin approves it.</>
                  ) : (
                    "This goes to the admins' Reminders page for approval, not to the client. Nobody is emailed, because no user picked in Settings (Client Activity Emails) has an email address."
                  )}
                </div>
              )}
              <RfiEmailFields form={form} setForm={setForm} readOnly={readOnly} isAdmin={isAdmin} clientName={data.email.client_name} hasSubmission={data.has_submission} />
              {!blocked && (
                <div className="mt-3 small" style={{ overflowWrap: "anywhere" }}>
                  <i className="bi bi-paperclip" />{" "}
                  {!pdf ? (
                    <span className="text-muted">Preparing the PDF attachment…</span>
                  ) : pdf.error ? (
                    <span className="text-danger">The PDF attachment could not be created: {pdf.error}</span>
                  ) : (
                    <>
                      <a href={pdf.url} target="_blank" rel="noreferrer">{data.pdf_name}</a> <span className="text-muted">({fmtSize(pdf.blob.size)})</span>
                      {tooBig && <div className="text-danger">This PDF is over {MAX_PDF_MB} MB, too large to email.</div>}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </Modal>
  );
}
