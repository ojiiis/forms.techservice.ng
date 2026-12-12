import mysql from "mysql2/promise";

const pool = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER ||  "doksummz_form",
  password: process.env.DB_PASS  || "[=p+sFxADuVE",
  database: process.env.DB_NAME || "doksummz_form",
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_CONNECTION_LIMIT) || 10,
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
  namedPlaceholders: false,
});

/**
 * Execute a parameterized query.
 * @param {string} sql
 * @param {any[]} [params]
 * @returns {Promise<any>}
 */
export async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

/**
 * Format a unix timestamp (seconds or ms) for display.
 * @param {string|number} timestamp
 * @returns {string}
 */
export function formatDate(timestamp = Date.now()) {
  const ts = Number(timestamp);
  if (!ts || Number.isNaN(ts)) return "—";

  const date = ts > 1e12 ? new Date(ts) : new Date(ts * 1000);
  if (Number.isNaN(date.getTime())) return "—";

  return date.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Escape HTML to prevent XSS when rendering user content.
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str == null) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    // "$" and line separators break the ojs template engine
    .replace(/\$/g, "&#36;")
    .replace(/\u2028|\u2029/g, " ");
}

/**
 * Generate a cryptographically stronger random alphanumeric string.
 * @param {number} length
 * @returns {string}
 */
export function randomId(length = 16) {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let result = "";
  for (let i = 0; i < length; i++) {
    result += chars[bytes[i] % chars.length];
  }
  return result;
}

/**
 * Parse cookie header safely.
 * @param {import('express').Request} req
 * @param {string} name
 * @returns {string|undefined}
 */
export function getCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const parts = header.split(";").map((c) => c.trim());
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq) === name) {
      return decodeURIComponent(part.slice(eq + 1));
    }
  }
  return undefined;
}

/**
 * Build Set-Cookie value for session.
 * @param {string} name
 * @param {string} value
 * @param {{ maxAge?: number, clear?: boolean }} [opts]
 * @returns {string}
 */
export function buildSessionCookie(name, value, opts = {}) {
  const maxAge = opts.maxAge ?? (Number(process.env.SESSION_MAX_AGE) || 604800);
  const secure =
    process.env.COOKIE_SECURE === "true" ||
    process.env.NODE_ENV === "production";
  const parts = [
    `${name}=${opts.clear ? "" : encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${opts.clear ? 0 : maxAge}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export async function closePool() {
  await pool.end();
}
