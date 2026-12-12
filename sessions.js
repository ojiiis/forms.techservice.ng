import crypto from "crypto";
import fs from "fs";
import { query, getCookie, buildSessionCookie } from "./func.js";

// Only a hash is stored, so a leaked database does not hand out working logins.
const hash = (t) => crypto.createHash("sha256").update(t).digest("hex");
const now = () => Math.floor(Date.now() / 1000);
const TTL = Number(process.env.SESSION_MAX_AGE) || 604800;

export const initSessions = () => query(fs.readFileSync("migrate_sessions.sql", "utf8").trim().replace(/;$/, ""));

export async function createSession(res, uid) {
  const token = crypto.randomBytes(32).toString("hex");
  await query("DELETE FROM sessions WHERE expires < ?", [now()]);
  await query("INSERT INTO sessions (token_hash, uid, expires) VALUES (?, ?, ?)", [hash(token), uid, now() + TTL]);
  res.setHeader("Set-Cookie", buildSessionCookie("sid", token, { maxAge: TTL }));
}

export async function sessionUid(req) {
  const token = getCookie(req, "sid");
  if (!token) return null;
  const [row] = await query("SELECT uid FROM sessions WHERE token_hash = ? AND expires >= ?", [hash(token), now()]);
  return row?.uid || null;
}

export async function endSession(req, res) {
  const token = getCookie(req, "sid");
  if (token) await query("DELETE FROM sessions WHERE token_hash = ?", [hash(token)]);
  res.setHeader("Set-Cookie", buildSessionCookie("sid", "", { clear: true }));
}

export const endAllSessions = (uid) => query("DELETE FROM sessions WHERE uid = ?", [uid]);
