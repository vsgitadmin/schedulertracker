"use client";

/** On/off switch — on = "Yes", off = anything else ("No" or unset). Used for
 * QA Done, Billable, and Invoice Released (records dashboard + completed log). */
export default function SwitchToggle({ value, disabled, onChange, label = "this field", requestConfirm, title }) {
  const on = value === "Yes";
  function toggle() {
    if (disabled) return;
    const next = on ? "No" : "Yes";
    if (requestConfirm) requestConfirm(label, next, () => onChange(next));
    else onChange(next);
  }
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={title}
      className={`switch-toggle${on ? " on" : ""}`}
      disabled={disabled}
      onClick={toggle}
    >
      <span className="switch-thumb" />
    </button>
  );
}
