/**
 * Outbound webhooks.
 *
 * When a form receives a submission, every active webhook that matches the form
 * (or is set to "all forms") gets a signed HTTP POST.
 *
 *  - Durable queue: deliveries are rows in `webhook_deliveries`, so they survive restarts.
 *  - At-least-once delivery with exponential backoff (see RETRY_DELAYS).
 *  - HMAC-SHA256 signature over `${timestamp}.${body}` (Stripe-style) in X-TSF-Signature.
 *  - SSRF protection: destination IPs are validated at connect time, redirects are never followed.
 *  - Auto-disable after repeated failures (owner is emailed), immediate disable on HTTP 410.
 *
 * Env (all optional):
 *   WEBHOOK_ALLOW_HTTP=true      allow http:// targets (development only)
 *   WEBHOOK_ALLOW_PRIVATE=true   allow private/loopback targets (development only)
 *   WEBHOOK_TIMEOUT_MS=10000     per-attempt timeout
 *   WEBHOOK_MAX_FAILURES=10      consecutive exhausted deliveries before auto-disable
 *   WEBHOOK_WORKER=false         set on secondary processes to run no delivery worker
 */

import crypto from "crypto";
import dns from "dns";
import net from "net";
import http from "http";
import https from "https";
import { query, formatDate, escapeHtml as h } from "./func.js";
import { page as layout } from "./layout.js";
import { sendMail } from "./mail.js";

// ── Config ─────────────────────────────────────────────────────────
// Read lazily: ES imports are hoisted above process.loadEnvFile() in index.js.
const allowHttp = () => process.env.WEBHOOK_ALLOW_HTTP === "true";
const allowPrivate = () => process.env.WEBHOOK_ALLOW_PRIVATE === "true";
const timeoutMs = () => Number(process.env.WEBHOOK_TIMEOUT_MS) || 10000;
const maxFailures = () => Number(process.env.WEBHOOK_MAX_FAILURES) || 10;
const workerEnabled = () => process.env.WEBHOOK_WORKER !== "false";

const MAX_WEBHOOKS_PER_OWNER = 20;
const MAX_CUSTOM_HEADERS = 5;
const MAX_URL_LENGTH = 2000;
const MAX_NAME_LENGTH = 100;
const RESPONSE_SNIPPET_BYTES = 2048;
const LOG_PAGE_SIZE = 50;
const RETENTION_DAYS = 30;
const POLL_MS = 5000;
const BATCH_SIZE = 25;
const CONCURRENCY = 5;
const STUCK_AFTER_SEC = 120;

/** Seconds to wait before attempt N+1 (index = attempts already made). 6 attempts in total. */
const RETRY_DELAYS = [30, 120, 600, 3600, 21600];
const MAX_ATTEMPTS = RETRY_DELAYS.length + 1;

const EVENT_SUBMISSION_CREATED = "submission.created";
const EVENT_PING = "webhook.test";

const now = () => Math.floor(Date.now() / 1000);
const uuid = () => crypto.randomUUID();
const newId = () => crypto.randomBytes(12).toString("hex"); // 24 hex chars
const newSecret = () => `whsec_${crypto.randomBytes(24).toString("hex")}`;
const cleanId = (v) => String(v || "").replace(/[^a-zA-Z0-9]/g, "");

// ── SSRF protection ────────────────────────────────────────────────
const blocked = new net.BlockList();
[
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
].forEach(([a, p]) => blocked.addSubnet(a, p, "ipv4"));
[
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64], ["2001::", 32], ["2001:db8::", 32],
  ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
].forEach(([a, p]) => blocked.addSubnet(a, p, "ipv6"));

export function isBlockedAddress(address) {
  if (allowPrivate()) return false;
  const family = net.isIP(address);
  if (!family) return true;
  if (family === 6) {
    // ::ffff:a.b.c.d (and its hex form) is an IPv4 address in disguise.
    const mapped = address.toLowerCase().match(/^(?:0:0:0:0:0:|::)ffff:(.+)$/);
    if (mapped) {
      const tail = mapped[1];
      if (net.isIPv4(tail)) return isBlockedAddress(tail);
      const hex = tail.split(":");
      if (hex.length === 2) {
        const n = (parseInt(hex[0], 16) << 16) | parseInt(hex[1], 16);
        return isBlockedAddress([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."));
      }
      return true;
    }
  }
  return blocked.check(address, family === 6 ? "ipv6" : "ipv4");
}

/** Validates a destination URL. Returns { url } or { error }. */
export function validateWebhookUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return { error: "Endpoint URL is required" };
  if (value.length > MAX_URL_LENGTH) return { error: "Endpoint URL is too long" };
  let u;
  try { u = new URL(value); } catch { return { error: "Endpoint URL is not a valid URL" }; }
  if (u.protocol !== "https:" && !(allowHttp() && u.protocol === "http:")) {
    return { error: "Endpoint URL must start with https://" };
  }
  if (u.username || u.password) return { error: "Do not put credentials in the URL; use a custom header instead" };
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!allowPrivate()) {
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".") && !net.isIP(host)) {
      return { error: "Endpoint URL must be a public address" };
    }
    if (net.isIP(host) && isBlockedAddress(host)) return { error: "Endpoint URL must be a public address" };
  }
  return { url: u.toString() };
}

/** DNS lookup that refuses to hand back private addresses (also defeats DNS rebinding). */
function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => isBlockedAddress(a.address))) {
      return cb(new Error("Destination resolves to a private or reserved address"));
    }
    if (options && options.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}

// ── Signing ────────────────────────────────────────────────────────
export function sign(secret, timestamp, body) {
  return crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

// ── Custom headers ─────────────────────────────────────────────────
const RESERVED_HEADERS = new Set([
  "host", "content-length", "content-type", "content-encoding", "transfer-encoding", "connection",
  "user-agent", "accept", "accept-encoding", "expect", "upgrade", "te", "trailer", "cookie",
  "proxy-authorization", "proxy-connection", "keep-alive", "date", "origin",
]);
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** Accepts "Name: value" lines or an object. Returns { headers } or { error }. */
export function parseHeaders(input) {
  let pairs = [];
  if (Array.isArray(input)) pairs = input.map((p) => [p?.name, p?.value]);
  else if (input && typeof input === "object") pairs = Object.entries(input);
  else {
    pairs = String(input || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
      const i = line.indexOf(":");
      return i === -1 ? [line, ""] : [line.slice(0, i), line.slice(i + 1)];
    });
  }
  const headers = {};
  for (const [rawName, rawValue] of pairs) {
    const name = String(rawName ?? "").trim();
    const value = String(rawValue ?? "").trim();
    if (!name && !value) continue;
    const lower = name.toLowerCase();
    if (!TOKEN.test(name) || name.length > 100) return { error: `Invalid header name: ${name.slice(0, 40)}` };
    if (RESERVED_HEADERS.has(lower) || lower.startsWith("x-tsf-")) return { error: `The header "${name}" is reserved` };
    if (!value || value.length > 1000 || /[\r\n\0]/.test(value)) return { error: `Invalid value for header "${name}"` };
    headers[name] = value;
  }
  if (Object.keys(headers).length > MAX_CUSTOM_HEADERS) return { error: `At most ${MAX_CUSTOM_HEADERS} custom headers are allowed` };
  return { headers };
}

const headersToText = (json) => {
  try { return Object.entries(JSON.parse(json || "{}")).map(([k, v]) => `${k}: ${v}`).join("\n"); } catch { return ""; }
};

// ── HTTP delivery ──────────────────────────────────────────────────
function httpPost(urlString, headers, body) {
  return new Promise((resolve) => {
    const started = Date.now();
    const finish = (r) => resolve({ ms: Date.now() - started, ...r });
    let u;
    try { u = new URL(urlString); } catch { return finish({ error: "Invalid URL" }); }
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, "")) && isBlockedAddress(u.hostname.replace(/^\[|\]$/g, ""))) {
      return finish({ error: "Destination is a private or reserved address" });
    }
    const lib = u.protocol === "http:" ? http : https;
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; clearTimeout(timer); finish(r); } };
    const req = lib.request(
      u,
      { method: "POST", headers: { ...headers, "Content-Length": Buffer.byteLength(body) }, lookup: safeLookup, agent: false },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          if (size < RESPONSE_SNIPPET_BYTES) { chunks.push(c); size += c.length; }
          else res.destroy(); // we only keep a snippet
        });
        const end = () => done({
          status: res.statusCode,
          retryAfter: res.headers["retry-after"],
          body: Buffer.concat(chunks).toString("utf8").slice(0, RESPONSE_SNIPPET_BYTES),
        });
        res.on("end", end);
        res.on("close", end);
        res.on("error", end);
      }
    );
    const timer = setTimeout(() => { req.destroy(); done({ error: `Timed out after ${timeoutMs() / 1000}s` }); }, timeoutMs());
    req.on("error", (e) => done({ error: String(e.message || e.code || "Connection failed").slice(0, 300) }));
    req.end(body);
  });
}

/** One signed attempt against a webhook. Never throws. */
async function attempt(webhook, delivery) {
  let custom = {};
  try { custom = JSON.parse(webhook.headers || "{}"); } catch { /* ignore */ }
  const check = validateWebhookUrl(webhook.url);
  if (check.error) return { error: check.error, ms: 0 };
  const ts = now();
  const headers = {
    ...custom,
    "Content-Type": "application/json; charset=utf-8",
    "User-Agent": "TechServiceForm-Webhooks/1.0",
    "X-TSF-Event": delivery.event,
    "X-TSF-Delivery": delivery.delivery_id,
    "X-TSF-Timestamp": String(ts),
    "X-TSF-Signature": `v1=${sign(webhook.secret, ts, delivery.payload)}`,
  };
  return httpPost(check.url, headers, delivery.payload);
}

// ── Queue ──────────────────────────────────────────────────────────
function backoff(attemptsMade, retryAfter) {
  const base = RETRY_DELAYS[attemptsMade - 1];
  const jitter = 1 + (Math.random() * 0.2 - 0.1); // ±10%
  let delay = Math.round(base * jitter);
  const ra = Number(retryAfter);
  if (Number.isFinite(ra) && ra > 0) delay = Math.max(delay, Math.min(ra, 3600));
  return delay;
}

async function insertDelivery(webhook, { event, eventId, submissionId, payload }) {
  const id = uuid();
  const t = now();
  await query(
    `INSERT INTO webhook_deliveries
       (delivery_id, event_id, webhook_id, owner_id, form_id, submission_id, event, payload, status, attempts, next_attempt_at, created_at)
     VALUES (?,?,?,?,?,?,?,?, 'pending', 0, ?, ?)`,
    [id, eventId, webhook.webhook_id, webhook.owner_id, payload.data?.form?.id || webhook.form_id || null,
      submissionId ?? null, event, JSON.stringify(payload), t, t]
  );
  return id;
}

/** Builds the JSON envelope sent to endpoints. */
function envelope(eventId, type, createdAt, data) {
  return { id: eventId, type, created_at: new Date(createdAt * 1000).toISOString(), data };
}

/**
 * Queue deliveries for a new submission. Call after the submission row is saved.
 * Throws on DB errors; callers must not let that fail the submission itself.
 */
export async function queueSubmissionWebhooks({ form, submissionId, data, receivedAt = now() }) {
  const hooks = await query(
    `SELECT webhook_id, owner_id, form_id FROM webhooks
     WHERE owner_id = ? AND status = 'active' AND (form_id IS NULL OR form_id = ?)`,
    [form.owner_id, form.form_id]
  );
  if (!hooks.length) return 0;
  const eventId = `evt_${crypto.randomBytes(16).toString("hex")}`;
  const payload = envelope(eventId, EVENT_SUBMISSION_CREATED, receivedAt, {
    form: { id: form.form_id, name: form.form_label || form.form_id },
    submission: { id: submissionId, received_at: new Date(receivedAt * 1000).toISOString(), fields: data },
  });
  await Promise.all(hooks.map((w) => insertDelivery(w, { event: EVENT_SUBMISSION_CREATED, eventId, submissionId, payload })));
  kick();
  return hooks.length;
}

/** Remove webhooks scoped to one form (used when the form is deleted). */
export async function deleteFormWebhooks(ownerId, formId) {
  const rows = await query("SELECT webhook_id FROM webhooks WHERE owner_id = ? AND form_id = ?", [ownerId, formId]);
  for (const r of rows) await query("DELETE FROM webhook_deliveries WHERE webhook_id = ?", [r.webhook_id]);
  await query("DELETE FROM webhooks WHERE owner_id = ? AND form_id = ?", [ownerId, formId]);
}

async function processDelivery(id) {
  const [d] = await query("SELECT * FROM webhook_deliveries WHERE id = ?", [id]);
  if (!d) return;
  const [w] = await query("SELECT * FROM webhooks WHERE webhook_id = ?", [d.webhook_id]);
  if (!w || w.status !== "active") {
    await query(
      "UPDATE webhook_deliveries SET status='failed', error=? WHERE id=?",
      [w ? "Webhook is disabled" : "Webhook was deleted", id]
    );
    return;
  }
  await recordResult(w, d, await attempt(w, d));
}

async function recordResult(w, d, r) {
  const attempts = d.attempts + 1;
  const t = now();
  // Google Apps Script web apps run the script, then answer POST with a 302 to the output.
  // The work is already done, so a redirect from script.google.com counts as delivered.
  let appsScript = false;
  try { appsScript = new URL(w.url).hostname === "script.google.com" && [302, 303].includes(r.status); } catch { /* ignore */ }
  const success = (r.status >= 200 && r.status < 300) || appsScript;
  const gone = r.status === 410;
  const error = success ? null : (r.error || `Endpoint responded with HTTP ${r.status}`).slice(0, 500);

  if (success) {
    await query(
      `UPDATE webhook_deliveries SET status='success', attempts=?, response_status=?, response_body=?, error=NULL,
         duration_ms=?, delivered_at=? WHERE id=?`,
      [attempts, r.status, r.body ?? null, r.ms, t, d.id]
    );
    await query("UPDATE webhooks SET failure_count=0, last_delivery_at=?, last_status='success' WHERE webhook_id=?", [t, w.webhook_id]);
    return;
  }

  const final = gone || attempts >= MAX_ATTEMPTS;
  await query(
    `UPDATE webhook_deliveries SET status=?, attempts=?, response_status=?, response_body=?, error=?, duration_ms=?,
       next_attempt_at=? WHERE id=?`,
    [final ? "failed" : "retrying", attempts, r.status ?? null, r.body ?? null, error, r.ms,
      final ? t : t + backoff(attempts, r.retryAfter), d.id]
  );
  if (!final) {
    await query("UPDATE webhooks SET last_delivery_at=?, last_status='retrying' WHERE webhook_id=?", [t, w.webhook_id]);
    return;
  }

  await query("UPDATE webhooks SET failure_count = failure_count + 1, last_delivery_at=?, last_status='failed' WHERE webhook_id=?", [t, w.webhook_id]);
  if (gone) await disableWebhook(w, "Endpoint returned HTTP 410 Gone");
  else if (w.failure_count + 1 >= maxFailures()) {
    await disableWebhook(w, `Disabled automatically after ${maxFailures()} consecutive failed deliveries`);
  }
}

async function disableWebhook(w, reason) {
  await query("UPDATE webhooks SET status='disabled', disabled_reason=?, updated_at=? WHERE webhook_id=?", [reason, now(), w.webhook_id]);
  // Fire and forget: a slow mail server must never stall the delivery worker.
  (async () => {
    const [owner] = await query("SELECT email, fullname FROM users WHERE public_key = ? LIMIT 1", [w.owner_id]);
    if (!owner) return;
    const base = (process.env.BASE_URL || "https://forms.techservice.ng").replace(/\/$/, "");
    await sendMail({
      to: owner.email,
      subject: `Webhook disabled: ${w.name}`,
      text: `Hi ${owner.fullname || "there"},\n\nYour webhook "${w.name}" was disabled.\nReason: ${reason}\n\nFix the endpoint, then re-enable it here: ${base}/webhooks/${w.webhook_id}\n\n— TechService.ng`,
    });
  })().catch((e) => console.error("[webhooks] disable notice failed:", e.message));
}

let running = false;
let timer = null;
let lastPurge = 0;

async function tick() {
  if (running) return;
  running = true;
  try {
    const t = now();
    // Recover deliveries whose worker died mid-flight.
    await query("UPDATE webhook_deliveries SET status='retrying' WHERE status='sending' AND next_attempt_at < ?", [t - STUCK_AFTER_SEC]);

    for (;;) {
      const due = await query(
        `SELECT id FROM webhook_deliveries WHERE status IN ('pending','retrying') AND next_attempt_at <= ?
         ORDER BY next_attempt_at, id LIMIT ${BATCH_SIZE}`,
        [now()]
      );
      if (!due.length) break;
      const claimed = [];
      for (const { id } of due) {
        // Atomic claim so several processes never send the same delivery twice.
        const r = await query(
          "UPDATE webhook_deliveries SET status='sending', next_attempt_at=? WHERE id=? AND status IN ('pending','retrying')",
          [now(), id]
        );
        if (r.affectedRows === 1) claimed.push(id);
      }
      for (let i = 0; i < claimed.length; i += CONCURRENCY) {
        await Promise.all(claimed.slice(i, i + CONCURRENCY).map((id) =>
          processDelivery(id).catch((e) => console.error("[webhooks] delivery", id, e.message))));
      }
      if (due.length < BATCH_SIZE) break;
    }

    if (t - lastPurge > 3600) {
      lastPurge = t;
      await query("DELETE FROM webhook_deliveries WHERE created_at < ? AND status IN ('success','failed')", [t - RETENTION_DAYS * 86400]);
    }
  } catch (e) {
    console.error("[webhooks] worker:", e.message);
  } finally {
    running = false;
  }
}

function kick() {
  if (workerEnabled()) setImmediate(() => tick());
}

export async function initWebhooks(sqlText) {
  for (const stmt of sqlText.split(/;\s*(?:\r?\n|$)/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
    await query(stmt);
  }
}

export function startWebhookWorker() {
  if (!workerEnabled() || timer) return;
  timer = setInterval(tick, POLL_MS);
  timer.unref();
  kick();
}

export async function stopWebhookWorker() {
  if (timer) clearInterval(timer);
  timer = null;
  for (let i = 0; i < 50 && running; i++) await new Promise((r) => setTimeout(r, 100));
}

// ── Dashboard: API ─────────────────────────────────────────────────
const bad = (res, message, code = 400) => res.status(code).json({ status: false, data: { message } });
const good = (res, data = {}) => res.json({ status: true, data });

/** JSON-only, same-origin requests (CSRF defence in depth on top of SameSite=Lax). */
function sameOriginJson(req, res, next) {
  const site = req.get("sec-fetch-site");
  if (!req.is("application/json") || (site && site !== "same-origin")) return bad(res, "Request blocked", 403);
  next();
}

async function ownedWebhook(req) {
  const id = cleanId(req.params.id);
  if (!id) return null;
  const [w] = await query("SELECT * FROM webhooks WHERE webhook_id = ? AND owner_id = ? LIMIT 1", [id, req.user.public_key]);
  return w || null;
}

async function readInput(req) {
  const name = String(req.body?.name || "").trim();
  if (!name || name.length > MAX_NAME_LENGTH) return { error: `Name is required (max ${MAX_NAME_LENGTH} characters)` };
  const checked = validateWebhookUrl(req.body?.url);
  if (checked.error) return { error: checked.error };
  const parsed = parseHeaders(req.body?.headers);
  if (parsed.error) return { error: parsed.error };
  let formId = cleanId(req.body?.form_id);
  if (formId) {
    const [f] = await query("SELECT form_id FROM forms WHERE form_id = ? AND owner_id = ? LIMIT 1", [formId, req.user.public_key]);
    if (!f) return { error: "Form not found" };
  } else formId = null;
  const headers = Object.keys(parsed.headers).length ? JSON.stringify(parsed.headers) : null;
  return { name, url: checked.url, formId, headers };
}

async function createHook(req, res) {
  const owner = req.user.public_key;
  const [{ c }] = await query("SELECT COUNT(*) AS c FROM webhooks WHERE owner_id = ?", [owner]);
  if (Number(c) >= MAX_WEBHOOKS_PER_OWNER) return bad(res, `You can have up to ${MAX_WEBHOOKS_PER_OWNER} webhooks`);
  const input = await readInput(req);
  if (input.error) return bad(res, input.error);
  const id = newId();
  const t = now();
  await query(
    `INSERT INTO webhooks (webhook_id, owner_id, form_id, name, url, secret, headers, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?, 'active', ?, ?)`,
    [id, owner, input.formId, input.name, input.url, newSecret(), input.headers, t, t]
  );
  good(res, { message: "Webhook created", redirect: `/webhooks/${id}?new=1` });
}

async function updateHook(req, res) {
  const w = await ownedWebhook(req);
  if (!w) return bad(res, "Webhook not found", 404);
  const input = await readInput(req);
  if (input.error) return bad(res, input.error);
  await query(
    "UPDATE webhooks SET name=?, url=?, form_id=?, headers=?, updated_at=? WHERE webhook_id=?",
    [input.name, input.url, input.formId, input.headers, now(), w.webhook_id]
  );
  good(res, { message: "Webhook saved" });
}

async function setStatus(req, res) {
  const w = await ownedWebhook(req);
  if (!w) return bad(res, "Webhook not found", 404);
  const enable = req.body?.enabled === true;
  await query(
    "UPDATE webhooks SET status=?, failure_count=IF(?, 0, failure_count), disabled_reason=?, updated_at=? WHERE webhook_id=?",
    [enable ? "active" : "disabled", enable ? 1 : 0, enable ? null : "Disabled by you", now(), w.webhook_id]
  );
  good(res, { message: enable ? "Webhook enabled" : "Webhook disabled" });
}

async function removeHook(req, res) {
  const w = await ownedWebhook(req);
  if (!w) return bad(res, "Webhook not found", 404);
  await query("DELETE FROM webhook_deliveries WHERE webhook_id = ?", [w.webhook_id]);
  await query("DELETE FROM webhooks WHERE webhook_id = ?", [w.webhook_id]);
  good(res, { message: "Webhook deleted", redirect: "/webhooks" });
}

async function rotateSecret(req, res) {
  const w = await ownedWebhook(req);
  if (!w) return bad(res, "Webhook not found", 404);
  const secret = newSecret();
  await query("UPDATE webhooks SET secret=?, updated_at=? WHERE webhook_id=?", [secret, now(), w.webhook_id]);
  good(res, { message: "Signing secret rotated. Update your endpoint now.", secret });
}

/** Sends a sample event immediately (single attempt, no retries) and logs it. */
async function sendTest(req, res) {
  const w = await ownedWebhook(req);
  if (!w) return bad(res, "Webhook not found", 404);
  const eventId = `evt_${crypto.randomBytes(16).toString("hex")}`;
  const payload = envelope(eventId, EVENT_PING, now(), {
    message: "This is a test event from TechService Form.",
    form: { id: w.form_id || "sample_form", name: "Sample form" },
    submission: { id: 0, received_at: new Date().toISOString(), fields: { name: "Ada Lovelace", email: "ada@example.com", message: "Hello from a test delivery" } },
  });
  const deliveryId = await insertDelivery(w, { event: EVENT_PING, eventId, submissionId: null, payload });
  const [d] = await query("SELECT * FROM webhook_deliveries WHERE delivery_id = ?", [deliveryId]);
  const r = await attempt(w, d);
  const ok = r.status >= 200 && r.status < 300;
  await query(
    `UPDATE webhook_deliveries SET status=?, attempts=1, response_status=?, response_body=?, error=?, duration_ms=?, delivered_at=?
     WHERE id=?`,
    [ok ? "success" : "failed", r.status ?? null, r.body ?? null,
      ok ? null : (r.error || `Endpoint responded with HTTP ${r.status}`).slice(0, 500), r.ms, ok ? now() : null, d.id]
  );
  good(res, { ok, status: r.status ?? null, error: ok ? null : (r.error || `HTTP ${r.status}`), duration_ms: r.ms });
}

/** Queue a fresh delivery with the same payload (manual resend). */
async function resend(req, res) {
  const w = await ownedWebhook(req);
  if (!w) return bad(res, "Webhook not found", 404);
  const [d] = await query(
    "SELECT event, event_id, submission_id, payload FROM webhook_deliveries WHERE delivery_id = ? AND webhook_id = ?",
    [String(req.params.did || "").slice(0, 36), w.webhook_id]
  );
  if (!d) return bad(res, "Delivery not found", 404);
  await insertDelivery(w, { event: d.event, eventId: d.event_id, submissionId: d.submission_id, payload: JSON.parse(d.payload) });
  kick();
  good(res, { message: "Delivery queued" });
}

// ── Dashboard: pages ───────────────────────────────────────────────
const STYLE = `<style>
.wh-grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(min(340px,100%),1fr))}
.wh-card p{margin:.35rem 0}.wh-url{font-family:var(--font-mono);font-size:.8rem;color:var(--text-secondary);overflow-wrap:anywhere}
.wh-form{display:grid;gap:.9rem;max-width:640px}.wh-form label{display:block;font-weight:600;font-size:.875rem;margin-bottom:.3rem}
.wh-form input,.wh-form select,.wh-form textarea{width:100%;box-sizing:border-box}.wh-form textarea{min-height:84px;font-family:var(--font-mono);font-size:.8rem}
.wh-hint{font-size:.78rem;color:var(--text-muted);margin:.25rem 0 0}
.wh-msg{min-height:1.2em;font-size:.85rem}.wh-msg.ok{color:var(--success)}.wh-msg.err{color:var(--danger)}
.wh-secret{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center}.wh-secret code{background:var(--surface-2);border:1px solid var(--border);padding:.45rem .7rem;border-radius:var(--radius-sm);font-size:.82rem;overflow-wrap:anywhere}
.wh-notice{background:var(--warning-soft);border:1px solid var(--warning);border-radius:var(--radius-sm);padding:.7rem .9rem;font-size:.875rem}
.wh-notice.err{background:var(--danger-soft);border-color:var(--danger)}
.app .pill.disabled,.app .pill.failed{background:var(--danger-soft);color:var(--danger);border-color:transparent}
.app .pill.success{background:var(--success-soft);color:var(--success);border-color:transparent}
.app .pill.retrying,.app .pill.pending,.app .pill.sending{background:var(--warning-soft);color:var(--warning);border-color:transparent}
.wh-log td{vertical-align:top}.wh-detail pre{margin:.3rem 0 .8rem;padding:.7rem;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius-sm);font-size:.78rem;overflow:auto;max-height:260px;white-space:pre-wrap;overflow-wrap:anywhere}
.wh-detail h3{font-size:.85rem;margin:.4rem 0 0}.scroll{overflow-x:auto}
</style>`;

const render = (req, title, body) => layout(req, "/webhooks", title, STYLE + body, "webhooks.js");

const ago = (ts) => (ts ? h(formatDate(ts)) : "Never");
const statusLabel = (s) => ({ success: "Delivered", failed: "Failed", retrying: "Retrying", pending: "Queued", sending: "Sending" }[s] || s);

function scopeOptions(forms, selected) {
  return `<option value="">All my forms</option>` + forms.map((f) =>
    `<option value="${h(f.form_id)}"${f.form_id === selected ? " selected" : ""}>${h(f.form_label)}</option>`).join("");
}

function webhookFields(forms, w = {}) {
  return `<div><label for="wh-name">Name</label><input id="wh-name" name="name" class="control-input" maxlength="${MAX_NAME_LENGTH}" required value="${h(w.name || "")}" placeholder="e.g. Send leads to CRM"></div>
<div><label for="wh-url">Endpoint URL</label><input id="wh-url" name="url" type="url" class="control-input" required maxlength="${MAX_URL_LENGTH}" value="${h(w.url || "")}" placeholder="https://example.com/hooks/forms">
<p class="wh-hint">Must be a public https:// address. Works with Zapier, Make, n8n, Slack, or your own server.</p></div>
<div><label for="wh-form">Trigger on</label><select id="wh-form" name="form_id" class="control-input">${scopeOptions(forms, w.form_id || "")}</select></div>
<div><label for="wh-headers">Custom headers <span style="font-weight:400;color:var(--text-muted)">(optional)</span></label>
<textarea id="wh-headers" name="headers" class="control-input" placeholder="Authorization: Bearer your-token&#10;X-Source: techservice-forms">${h(headersToText(w.headers))}</textarea>
<p class="wh-hint">One per line, up to ${MAX_CUSTOM_HEADERS}. Useful for endpoints that need an API key.</p></div>`;
}

async function listPage(req, res) {
  const owner = req.user.public_key;
  // No SQL join across tables: avoids "Illegal mix of collations" on databases whose
  // existing tables use a different collation than the new ones.
  const [rawHooks, forms] = await Promise.all([
    query("SELECT * FROM webhooks WHERE owner_id = ? ORDER BY id DESC", [owner]),
    query("SELECT form_id, form_label FROM forms WHERE owner_id = ? ORDER BY form_label", [owner]),
  ]);
  const labels = new Map(forms.map((f) => [f.form_id, f.form_label]));
  const hooks = rawHooks.map((w) => ({ ...w, form_label: labels.get(w.form_id) }));
  const cards = hooks.map((w) => `<article class="card wh-card">
<div class="head"><h2><a href="/webhooks/${h(w.webhook_id)}">${h(w.name)}</a></h2><span class="pill ${h(w.status)}">${h(w.status)}</span></div>
<p class="wh-url">${h(w.url)}</p>
<p><small>Triggers on: <b>${w.form_id ? h(w.form_label || "Deleted form") : "All forms"}</b><br>Last delivery: ${ago(w.last_delivery_at)}${w.last_status ? ` · ${h(statusLabel(w.last_status))}` : ""}</small></p>
${w.status === "disabled" && w.disabled_reason ? `<p class="wh-notice err">${h(w.disabled_reason)}</p>` : ""}
<div class="actions"><a class="btn btn-primary btn-sm" href="/webhooks/${h(w.webhook_id)}">Manage</a>
<button class="btn btn-secondary btn-sm" data-test="${h(w.webhook_id)}">Send test</button></div></article>`).join("")
    || `<div class="card"><h2>No webhooks yet</h2><p>Add an endpoint and we'll send it a signed JSON request every time a form is submitted.</p></div>`;

  res.type("html").send(render(req, "Webhooks", `
<div class="head"><h1>Webhooks</h1><button class="btn btn-primary" id="toggle-create">Add webhook</button></div>
<p style="margin:0;color:var(--text-secondary)">Send each new submission to another platform in real time. <a href="/docs#webhooks">Read the webhook docs</a></p>
<form class="card wh-form" id="create-webhook" hidden><h2>New webhook</h2>${webhookFields(forms)}
<div class="actions"><button class="btn btn-primary" type="submit">Create webhook</button><button class="btn btn-secondary" type="button" id="cancel-create">Cancel</button></div>
<div class="wh-msg" role="status" aria-live="polite"></div></form>
<div class="wh-grid">${cards}</div>`));
}

async function detailPage(req, res) {
  const w = await ownedWebhook(req);
  if (!w) return res.redirect("/webhooks");
  const owner = req.user.public_key;
  const p = Math.max(1, parseInt(req.query.page, 10) || 1);
  const [forms, [{ c }]] = await Promise.all([
    query("SELECT form_id, form_label FROM forms WHERE owner_id = ? ORDER BY form_label", [owner]),
    query("SELECT COUNT(*) AS c FROM webhook_deliveries WHERE webhook_id = ?", [w.webhook_id]),
  ]);
  const pages = Math.max(1, Math.ceil(Number(c) / LOG_PAGE_SIZE));
  const page = Math.min(p, pages);
  const log = await query(
    `SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ${LOG_PAGE_SIZE} OFFSET ${(page - 1) * LOG_PAGE_SIZE}`,
    [w.webhook_id]
  );
  const pretty = (s) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s || ""; } };
  const rows = log.map((d) => `<tr><td data-label="Time">${h(formatDate(d.created_at))}</td><td data-label="Event"><code>${h(d.event)}</code></td>
<td data-label="Status"><span class="pill ${h(d.status)}">${h(statusLabel(d.status))}</span></td>
<td data-label="HTTP">${d.response_status ?? "—"}</td><td data-label="Attempts">${d.attempts}/${MAX_ATTEMPTS}</td>
<td data-label="Time taken">${d.duration_ms != null ? `${d.duration_ms} ms` : "—"}</td>
<td><button class="btn btn-secondary btn-sm" data-details>Details</button>
<button class="btn btn-secondary btn-sm" data-resend="${h(d.delivery_id)}">Resend</button></td></tr>
<tr class="wh-detail" hidden><td colspan="7">
<h3>Delivery ID</h3><pre>${h(d.delivery_id)}</pre>
${d.status === "retrying" ? `<h3>Next retry</h3><pre>${h(formatDate(d.next_attempt_at))}</pre>` : ""}
${d.error ? `<h3>Error</h3><pre>${h(d.error)}</pre>` : ""}
${d.response_body ? `<h3>Response body</h3><pre>${h(d.response_body)}</pre>` : ""}
<h3>Request payload</h3><pre>${h(pretty(d.payload))}</pre></td></tr>`).join("")
    || `<tr><td colspan="7">No deliveries yet. Use “Send test” or submit one of your forms.</td></tr>`;
  const active = w.status === "active";
  const isNew = req.query.new === "1";

  res.type("html").send(render(req, w.name, `
<div class="head"><div><a href="/webhooks">&larr; All webhooks</a><h1>${h(w.name)} <span class="pill ${h(w.status)}">${h(w.status)}</span></h1></div>
<div class="actions" data-hook="${h(w.webhook_id)}">
<button class="btn btn-primary btn-sm" data-test="${h(w.webhook_id)}">Send test</button>
<button class="btn btn-secondary btn-sm" data-toggle-status="${active ? "disable" : "enable"}">${active ? "Disable" : "Enable"}</button>
<button class="btn btn-secondary btn-sm danger" data-delete-hook>Delete</button></div></div>
${isNew ? `<div class="wh-notice">Webhook created. Copy your signing secret below and store it on your server to verify requests.</div>` : ""}
${w.status === "disabled" && w.disabled_reason ? `<div class="wh-notice err">${h(w.disabled_reason)}</div>` : ""}
<div class="wh-msg" id="top-msg" role="status" aria-live="polite"></div>

<form class="card wh-form" id="edit-webhook" data-hook="${h(w.webhook_id)}"><h2>Endpoint</h2>${webhookFields(forms, w)}
<div class="actions"><button class="btn btn-primary" type="submit">Save changes</button></div><div class="wh-msg" role="status" aria-live="polite"></div></form>

<div class="card" data-hook="${h(w.webhook_id)}"><h2>Signing secret</h2>
<p>Every request carries an <code>X-TSF-Signature</code> header. Verify it with this secret so you know the request came from us. <a href="/docs#webhooks">See how</a></p>
<div class="wh-secret"><code id="secret-value" data-secret="${h(w.secret)}">whsec_••••••••••••••••••••</code>
<button class="btn btn-secondary btn-sm" id="reveal-secret">Reveal</button>
<button class="btn btn-secondary btn-sm" id="copy-secret">Copy</button>
<button class="btn btn-secondary btn-sm danger" id="rotate-secret">Rotate</button></div></div>

<div class="card"><h2>Delivery log (${Number(c)})</h2><p class="wh-hint">Failed requests are retried up to ${MAX_ATTEMPTS} times with increasing delays. Logs are kept for ${RETENTION_DAYS} days.</p>
<div class="scroll"><table class="stack wh-log" data-hook="${h(w.webhook_id)}"><thead><tr><th>Time</th><th>Event</th><th>Status</th><th>HTTP</th><th>Attempts</th><th>Time taken</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
<div class="actions">${page > 1 ? `<a href="?page=${page - 1}">Previous</a>` : ""}<span>Page ${page} of ${pages}</span>${page < pages ? `<a href="?page=${page + 1}">Next</a>` : ""}</div></div>`));
}

export function registerWebhooks(app, requireAuth) {
  app.get("/webhooks", requireAuth, listPage);
  app.get("/webhooks/:id", requireAuth, detailPage);
  const post = (path, fn) => app.post(path, requireAuth, sameOriginJson, (req, res, next) => fn(req, res).catch(next));
  post("/api/webhooks", createHook);
  post("/api/webhooks/:id", updateHook);
  post("/api/webhooks/:id/status", setStatus);
  post("/api/webhooks/:id/delete", removeHook);
  post("/api/webhooks/:id/rotate-secret", rotateSecret);
  post("/api/webhooks/:id/test", sendTest);
  post("/api/webhooks/:id/deliveries/:did/resend", resend);
}
