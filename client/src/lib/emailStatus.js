/** Toast for a saved user, including what happened to their login-details email
 * (`email_status` from POST / PUT /users; null = no email was due). */
export function toastUserSaved(toast, text, emailStatus) {
  if (emailStatus === "sent") toast.success(`${text} Login details emailed.`);
  else if (emailStatus === "no_email") toast.info(`${text} No email address, so login details were not sent.`, 6000);
  else if (emailStatus === "failed") toast.error(`${text} But the login details email could not be sent.`, 8000);
  else toast.success(text);
}
