/**
 * Email service using Nodemailer.
 * Configure via env:
 *   SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS
 *   MAIL_FROM (e.g. "TechService.ng <noreply@forms.techservice.ng>")
 *   MAIL_REPLY_TO (optional)
 * If SMTP is not configured, emails are logged and skipped (dev-friendly).
 */

import nodemailer from "nodemailer";

const SMTP_HOST = process.env.SMTP_HOST || "forms.techservice.ng";
const SMTP_PORT = Number(process.env.SMTP_PORT) || 465;
const SMTP_SECURE = process.env.SMTP_SECURE === true;
const SMTP_USER = process.env.SMTP_USER || "noreply@forms.techservice.ng";
const SMTP_PASS = process.env.SMTP_PASS || "09=?QoAt!O$Xb~+5";
const MAIL_FROM =
  process.env.MAIL_FROM || "TechService.ng Form <noreply@forms.techservice.ng>";
const MAIL_REPLY_TO = process.env.MAIL_REPLY_TO || "noreply@forms.techservice.ng";
const BASE_URL = (process.env.BASE_URL || "https://forms.techservice.ng").replace(
  /\/$/,
  ""
);

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  if (!SMTP_HOST) {
    return null;
  }
  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_SECURE,
    auth: SMTP_USER
      ? {
          user: SMTP_USER,
          pass: SMTP_PASS,
        }
      : undefined,
  });
  return transporter;
}

/**
 * Send an email. Returns { ok, messageId?, error? }.
 * Never throws — callers can fire-and-forget.
 */
export async function sendMail({ to, subject, text, html }) {
  if (!to) {
    return { ok: false, error: "No recipient" };
  }

  const transport = getTransporter();
  if (!transport) {
    console.log(
      "[mail:dev] SMTP not configured — would send:",
      JSON.stringify({ to, subject, text: (text || "").slice(0, 200) })
    );
    return { ok: true, messageId: "dev-skipped" };
  }

  try {
    const info = await transport.sendMail({
      from: MAIL_FROM,
      to,
      replyTo: MAIL_REPLY_TO || undefined,
      subject,
      text,
      html: html || undefined,
    });
    return { ok: true, messageId: info.messageId };
  } catch (err) {
    console.error("[mail] send failed:", err.message);
    return { ok: false, error: err.message };
  }
}

export function isMailConfigured() {
  return Boolean(SMTP_HOST);
}

/** Password reset email */
export async function sendPasswordResetEmail(user, token) {
  const resetUrl = `${BASE_URL}/reset-password?token=${encodeURIComponent(token)}`;
  const subject = "Reset your TechService Form password";
  const text = `Hi ${user.fullname || "there"},

We received a request to reset the password for your TechService Form account (${user.email}).

Open this link to choose a new password (valid for 1 hour):
${resetUrl}

If you did not request this, you can ignore this email. Your password will stay the same.

— TechService (forms.techservice.ng)`;

  const html = `
  <div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#222">
    <h2 style="margin:0 0 12px">Reset your password</h2>
    <p>Hi ${escapeMail(user.fullname || "there")},</p>
    <p>We received a request to reset the password for your TechService Form account (<strong>${escapeMail(user.email)}</strong>).</p>
    <p style="margin:24px 0">
      <a href="${resetUrl}" style="background:#007bff;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block;font-weight:600">
        Choose a new password
      </a>
    </p>
    <p style="font-size:13px;color:#666">Or copy this link (valid for 1 hour):<br>
      <a href="${resetUrl}">${escapeMail(resetUrl)}</a>
    </p>
    <p style="font-size:13px;color:#666">If you did not request this, ignore this email — your password will not change.</p>
    <hr style="border:none;border-top:1px solid #eee;margin:24px 0">
    <p style="font-size:12px;color:#999">TechService · forms.techservice.ng</p>
  </div>`;

  return sendMail({ to: user.email, subject, text, html });
}

/** New form submission notification */
export async function sendSubmissionNotification(user, form, submissionData) {
  const subject = `New submission: ${form.form_label || form.form_id}`;
  const rows = Object.entries(submissionData || {})
    .map(([k, v]) => `• ${k}: ${String(v).slice(0, 500)}`)
    .join("\n");

  const text = `Hi ${user.fullname || "there"},

You received a new submission on form "${form.form_label || form.form_id}".

${rows || "(no fields)"}

View all submissions: ${BASE_URL}/submissions/${form.form_id}

You can turn off these emails in Settings → Email notifications.

— TechService.ng`;

  const tableRows = Object.entries(submissionData || {})
    .map(
      ([k, v]) =>
        `<tr><td style="padding:8px 12px;border-bottom:1px solid #eee;font-weight:600">${escapeMail(k)}</td><td style="padding:8px 12px;border-bottom:1px solid #eee">${escapeMail(String(v).slice(0, 500))}</td></tr>`
    )
    .join("");

  const html = `
  <div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#222">
    <h2 style="margin:0 0 8px">New form submission</h2>
    <p style="color:#555;margin:0 0 16px">Form: <strong>${escapeMail(form.form_label || form.form_id)}</strong></p>
    <table style="width:100%;border-collapse:collapse;font-size:14px;background:#fafafa;border-radius:8px">
      ${tableRows || "<tr><td style='padding:12px'>No fields</td></tr>"}
    </table>
    <p style="margin:20px 0">
      <a href="${BASE_URL}/submissions/${escapeMail(form.form_id)}" style="background:#007bff;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">View submissions</a>
    </p>
    <p style="font-size:12px;color:#999">You can disable these emails under Settings → Email notifications.</p>
  </div>`;

  return sendMail({ to: user.email, subject, text, html });
}

/** Welcome / account email (optional on signup) */
export async function sendWelcomeEmail(user) {
  const subject = "Welcome to TechService.ng";
  const text = `Hi ${user.fullname || "there"},

Your TechService Form account is ready. Create a form endpoint and start collecting submissions without building a backend.

Dashboard: ${BASE_URL}/dashboard

— TechService.ng`;

  const html = `
  <div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#222">
    <h2>Welcome to TechService.ng</h2>
    <p>Hi ${escapeMail(user.fullname || "there")},</p>
    <p>Your account is ready. Create a form endpoint and embed it on any site.</p>
    <p><a href="${BASE_URL}/dashboard" style="background:#007bff;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">Open dashboard</a></p>
  </div>`;

  return sendMail({ to: user.email, subject, text, html });
}

function escapeMail(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

//sendMail({to:"official.ojingirisamuel@gmail.com",subject:"Testing email connection",text:"Hello world",html:"<p>Hello world</p>"})