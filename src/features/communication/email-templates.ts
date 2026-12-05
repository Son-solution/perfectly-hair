import "server-only";

/**
 * German e-mail templates for business notifications (prepared, not sent yet). Only a short
 * title and a secure link into the app — never amounts, CVs, documents, health data or message
 * text. Auth e-mails (invitation, password) are separate (Supabase Auth templates).
 */
type Rendered = { subject: string; text: string; html: string };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function renderEmail(template: string, params: Record<string, unknown>, siteUrl: string): Rendered | null {
  if (template !== "benachrichtigung") return null;
  const title = String(params.titel ?? "Neue Benachrichtigung").slice(0, 120);
  const path = typeof params.link === "string" && /^\/(admin|staff)(\/|\?|$)/.test(params.link) ? params.link : "/";
  const url = new URL(path, siteUrl).toString();
  const subject = `Perfectly Hair: ${title}`;
  const text = [
    "Guten Tag,", "", `es gibt eine neue Benachrichtigung: ${title}.`, "", `Details nach der Anmeldung: ${url}`, "",
    "Diese E-Mail wurde automatisch versendet – bitte nicht antworten.",
    "Benachrichtigungen können Sie in Ihrem Konto unter „Nachrichten → Einstellungen“ anpassen.", "", "Perfectly Hair by Gabriel",
  ].join("\n");
  const html = `<p>Guten Tag,</p><p>es gibt eine neue Benachrichtigung: <strong>${esc(title)}</strong>.</p>`
    + `<p><a href="${esc(url)}">Nach der Anmeldung öffnen</a></p>`
    + `<p style="color:#666;font-size:12px">Automatisch versendet – bitte nicht antworten. Einstellungen: Nachrichten → Einstellungen.</p>`;
  return { subject, text, html };
}
