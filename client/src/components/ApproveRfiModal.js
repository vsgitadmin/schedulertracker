"use client";
import { useEffect, useState } from "react";
import Modal from "./Modal";
import RfiEmailModal, { RfiEmailFields } from "./RfiEmailModal";
import { api } from "../lib/api";
import { useToast } from "../lib/ToastContext";
import { buildRfiEmailPdf, rfiEmailFormData, useRfiApprovalEmail, useRfiEmailAction } from "../hooks/useRfiEmail";

const CONNECTION_DESIGN_TYPE = "Connection Design Query";

/**
 * Admin: confirm approving an RFI, with or without emailing the client. Approving an Internal RFI closes it and
 * creates an External one from its unanswered questions (rfis.js createExternalFromInternal), and that is the one
 * emailed. "View email details" shows the email, editable, before anything is approved; "Approve & send email"
 * approves and sends it straight away. `onApprove()` does the approving and resolves to the RFI that went out
 * (`true` when none did), or false when it failed. Email isn't offered when nothing would go to the client.
 */
export default function ApproveRfiModal({ rfi, onClose, onApprove }) {
  return rfi ? <ApproveDialog key={rfi.id} initialRfi={rfi} onClose={onClose} onApprove={onApprove} /> : null;
}

function ApproveDialog({ initialRfi, onClose, onApprove }) {
  const toast = useToast();
  const [rfi] = useState(initialRfi); // as it was when opened: approving changes it while the email is still going out
  const [busy, setBusy] = useState(null); // null | "approve" | "email"
  const [showEmail, setShowEmail] = useState(false);
  const [form, setForm] = useState(null); // the email: { to, subject, body }
  const [unsent, setUnsent] = useState(null); // { id, email } — approved, but its email didn't go out
  const emailAction = useRfiEmailAction();

  const type = rfi.type || "RFI";
  const internal = rfi.scope === "Internal";
  // An Internal question with a response written on it is settled, so it doesn't go out (same rule as the server).
  const open = (rfi.questions || []).filter((q) => !q.response_received_date && !(internal && (q.answer || "").trim())).length;
  // An Internal Connection Design Query goes out as a plain RFI; an External one isn't sent to the client.
  const externalType = type === CONNECTION_DESIGN_TYPE ? "RFI" : type;
  const canEmail = open > 0 && (internal || type !== CONNECTION_DESIGN_TYPE);
  const { data: draft, error: draftError } = useRfiApprovalEmail(canEmail ? rfi.id : null);

  useEffect(() => {
    if (draft) setForm({ to: draft.email.to, subject: draft.email.subject, body: draft.email.body });
  }, [draft]);

  useEffect(() => {
    if (busy || unsent) return;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      if (showEmail) setShowEmail(false);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, unsent, showEmail, onClose]);

  async function approve() {
    setBusy("approve");
    if (await onApprove()) onClose();
    else setBusy(null);
  }

  async function approveAndSend() {
    // Everything the email needs is checked first: once approved, an Internal RFI can't be un-approved.
    const addresses = form.to.split(/[\s,;]+/).filter(Boolean);
    const badAddress = addresses.find((a) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a));
    const problem = !addresses.length
      ? "Enter the client's email address first."
      : badAddress
        ? `"${badAddress}" is not a valid email address.`
        : !form.subject.trim() || !form.body.trim()
          ? "The email needs a subject and a message."
          : "";
    if (problem) {
      setShowEmail(true);
      toast.error(problem);
      return;
    }
    setBusy("email");
    const sent = await onApprove();
    if (!sent) return setBusy(null);
    if (sent === true) return onClose(); // nothing went out, so nothing to email
    let email = form;
    try {
      const live = await api.get(`/rfis/${sent.id}/email`);
      // Its number can differ from the one previewed if another RFI was approved meanwhile.
      const rename = (s) => s.split(draft.name).join(live.name);
      email = { to: form.to, subject: rename(form.subject), body: rename(form.body) };
      const pdf = await buildRfiEmailPdf(live.rfi);
      const res = await emailAction.mutateAsync({ id: sent.id, action: "send", body: rfiEmailFormData(email, live.rev, pdf) });
      toast.success(res.message);
      onClose();
    } catch (e) {
      toast.error(`Approved, but the email was not sent: ${e.message}`, 10000);
      setUnsent({ id: sent.id, email });
    }
  }

  // Approved but not emailed: the normal email window, with what was typed, to try again.
  if (unsent) return <RfiEmailModal rfiId={unsent.id} initial={unsent.email} onClose={onClose} />;

  const icon = (key, name) => (busy === key ? <span className="spinner-border spinner-border-sm" /> : <i className={`bi ${name}`} />);

  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      title={showEmail ? "Email details" : `Approve ${internal ? "Internal " : ""}${type}`}
      maxWidth={showEmail ? 680 : 560}
      aboveModals
      footer={
        <>
          <button type="button" className="btn btn-secondary me-auto" onClick={() => (showEmail ? setShowEmail(false) : onClose())} disabled={!!busy}>
            {showEmail ? "Back" : "Cancel"}
          </button>
          {!showEmail && (
            <button type="button" className={`btn ${canEmail ? "btn-outline-success" : "btn-success"}`} onClick={approve} disabled={!!busy}>
              {icon("approve", "bi-check2-all")} Approve
            </button>
          )}
          {canEmail && (
            <button type="button" className="btn btn-success" onClick={approveAndSend} disabled={!!busy || !form}>
              {icon("email", "bi-send")} Approve &amp; send email
            </button>
          )}
        </>
      }
    >
      {showEmail && form ? (
        <fieldset disabled={!!busy}>
          <RfiEmailFields form={form} setForm={setForm} isAdmin clientName={draft.email.client_name} hasSubmission={draft.has_submission} />
          <div className="mt-3 small" style={{ overflowWrap: "anywhere" }}>
            <i className="bi bi-paperclip" /> {draft.pdf_name} <span className="text-muted">(created from the markups when you approve)</span>
          </div>
        </fieldset>
      ) : (
        <>
          <p className="mb-2" style={{ overflowWrap: "anywhere" }}>Approve <b>{rfi.title}</b>?</p>
          <p className="mb-0">
            {!internal
              ? "It will then show on reminders and the weekly status report."
              : open
                ? `This Internal ${type} will be closed. Its ${open} unanswered question${open === 1 ? "" : "s"} will go out as a new External ${externalType}.`
                : `This Internal ${type} will be closed. Every question is answered, so no External ${externalType} will be created.`}
          </p>
          {canEmail && (
            <div className="mt-3">
              <button type="button" className="btn btn-sm btn-outline-primary" onClick={() => setShowEmail(true)} disabled={!!busy || !form}>
                <i className="bi bi-eye" /> View email details
              </button>
              <div className="small mt-2" style={{ overflowWrap: "anywhere" }}>
                {draftError ? (
                  <span className="text-danger">The email could not be loaded: {draftError.message}</span>
                ) : !form ? (
                  <span className="text-muted">Loading the email…</span>
                ) : form.to.trim() ? (
                  <span className="text-muted"><b>Approve &amp; send email</b> sends it to {form.to} straight away.</span>
                ) : (
                  <span className="text-danger">No client email address was found. Add one in the email details to send it.</span>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
