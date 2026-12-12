import fs from "fs";
import { query, formatDate, escapeHtml as h } from "./func.js";

const PER_PAGE = 50;

function parse(raw) {
  try {
    const d = JSON.parse(raw);
    return d && typeof d === "object" ? d : { raw };
  } catch {
    return { raw };
  }
}
const cleanId = (v) => String(v || "").replace(/[^a-zA-Z0-9]/g, "");
const idList = (v) =>
  [...new Set((Array.isArray(v) ? v : String(v || "").split(",")).map(Number))]
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 500);
const marks = (a) => a.map(() => "?").join(",");

/** WHERE clause shared by the list and the export, so both always match. */
function filter(owner, formId, q, ids = []) {
  let sql = "s.owner_id = ?";
  const args = [owner];
  if (formId) { sql += " AND s.form_id = ?"; args.push(formId); }
  if (q) {
    sql += " AND LOWER(s.data) LIKE ?";
    args.push(`%${q.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`);
  }
  if (ids.length) { sql += ` AND s.id IN (${marks(ids)})`; args.push(...ids); }
  return { sql, args };
}

function page(req, body) {
  const header = fs.readFileSync("web/header.html", "utf8")
    .replace("<var>user</var>", () => h(req.user.fullname));
  const nav = [["/dashboard", "Overview"], ["/submissions", "Submissions"], ["/forms", "My Forms"], ["/settings", "Settings"]]
    .map(([u, t]) => `<li${u === "/submissions" ? ' class="active"' : ""}><a href="${u}">${t}</a></li>`)
    .join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>Submissions | TechService Form</title><link rel="icon" href="/assets/images/favicon.png">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
<link rel="stylesheet" href="https://techservice.ng/assets/css/styles.css"><link rel="stylesheet" href="/assets/css/styles.css">
<style>.bar{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0;align-items:center}.scroll{overflow-x:auto}
.scroll td{max-width:320px;overflow-wrap:anywhere;white-space:pre-wrap}tr.unread td{font-weight:700}#submissions-list-page{min-width:0}</style>
</head><body>${header}<main id="main-content"><div class="dashboard-wrapper"><nav id="app-navbar"><ul>${nav}</ul></nav>
<section id="submissions-list-page">${body}</section></div></main>
<script src="/assets/js/main.js"></script><script src="/assets/js/submissions.js"></script></body></html>`;
}

async function list(req, res) {
  const owner = req.user.public_key;
  const formId = cleanId(req.params.form_id || req.query.form);
  const q = String(req.query.q || "").trim().slice(0, 100);
  const f = filter(owner, formId, q);
  const [{ c }] = await query(`SELECT COUNT(*) AS c FROM form_submission s WHERE ${f.sql}`, f.args);
  const pages = Math.max(1, Math.ceil(Number(c) / PER_PAGE));
  const p = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  const [rows, forms] = await Promise.all([
    query(
      `SELECT s.id, s.data, s.\`view\`, s.date, f.form_label FROM form_submission s
       LEFT JOIN forms f ON f.form_id = s.form_id AND f.owner_id = s.owner_id
       WHERE ${f.sql} ORDER BY s.id DESC LIMIT ${PER_PAGE} OFFSET ${(p - 1) * PER_PAGE}`,
      f.args
    ),
    query("SELECT form_id, form_label FROM forms WHERE owner_id = ? ORDER BY form_label", [owner]),
  ]);
  const qs = (extra) => h(new URLSearchParams({ form: formId, q, ...extra }).toString());
  const options = forms
    .map((x) => `<option value="${h(x.form_id)}"${x.form_id === formId ? " selected" : ""}>${h(x.form_label)}</option>`)
    .join("");
  const body = rows.map((r) => {
    const preview = Object.entries(parse(r.data)).slice(0, 3)
      .map(([k, v]) => `${k}: ${v}`).join("\n");
    return `<tr class="${r.view ? "" : "unread"}"><td><input type="checkbox" class="pick" value="${r.id}" aria-label="Select entry"></td>
<td>${h(r.form_label || "Deleted form")}</td><td>${h(formatDate(r.date))}</td><td>${h(preview.slice(0, 200))}</td>
<td>${r.view ? "Read" : "New"}</td><td><a href="/submissions/view/${r.id}">View</a>
<button class="btn btn-secondary btn-sm" data-delete="${r.id}">Delete</button></td></tr>`;
  }).join("") || `<tr><td colspan="6">No submissions found.</td></tr>`;

  res.type("html").send(page(req, `<h1>Submissions (${Number(c)})</h1>
<form class="bar" method="get" action="/submissions">
<select name="form" class="control-input"><option value="">All forms</option>${options}</select>
<input name="q" class="control-input" placeholder="Search entries" value="${h(q)}">
<button class="btn btn-secondary btn-sm">Search</button></form>
<div class="bar"><a class="btn btn-primary btn-sm" id="export" href="/submissions/export.csv?${qs()}">Export CSV</a>
<button class="btn btn-secondary btn-sm bulk" data-action="read" disabled>Mark read</button>
<button class="btn btn-secondary btn-sm bulk" data-action="unread" disabled>Mark unread</button>
<button class="btn btn-secondary btn-sm bulk" data-action="delete" disabled>Delete selected</button>
<span id="picked" aria-live="polite"></span></div>
<div class="submissions-table-container card scroll"><table><thead><tr><th><input type="checkbox" id="select-all" aria-label="Select all"></th>
<th>Form</th><th>Received</th><th>Entry</th><th>Status</th><th>Actions</th></tr></thead><tbody>${body}</tbody></table></div>
<div class="bar">${p > 1 ? `<a href="?${qs({ page: p - 1 })}">Previous</a>` : ""}<span>Page ${p} of ${pages}</span>
${p < pages ? `<a href="?${qs({ page: p + 1 })}">Next</a>` : ""}</div>`));
}

// Spreadsheet apps run cells starting with these as formulas, so prefix them.
const cell = (v) => {
  let s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};

async function exportCsv(req, res) {
  const f = filter(req.user.public_key, cleanId(req.query.form),
    String(req.query.q || "").trim().slice(0, 100), idList(req.query.ids));
  const rows = await query(
    `SELECT s.id, s.form_id, s.data, s.date FROM form_submission s WHERE ${f.sql} ORDER BY s.id DESC LIMIT 10000`,
    f.args
  );
  const data = rows.map((r) => parse(r.data));
  const keys = [...new Set(data.flatMap((d) => Object.keys(d)))];
  const lines = [["id", "form_id", "received", ...keys].map(cell).join(",")];
  rows.forEach((r, i) => {
    const n = Number(r.date);
    const when = n ? new Date(n > 1e12 ? n : n * 1000).toISOString() : "";
    lines.push([r.id, r.form_id, when, ...keys.map((k) => data[i][k])].map(cell).join(","));
  });
  res.attachment(`submissions-${new Date().toISOString().slice(0, 10)}.csv`)
    .type("text/csv; charset=utf-8").send("\ufeff" + lines.join("\r\n"));
}

async function view(req, res) {
  const id = Number(req.params.id);
  const owner = req.user.public_key;
  const [row] = Number.isInteger(id) && id > 0
    ? await query("SELECT * FROM form_submission WHERE id = ? AND owner_id = ?", [id, owner])
    : [];
  if (!row) return res.redirect("/submissions");
  await query("UPDATE form_submission SET `view` = 1 WHERE id = ? AND owner_id = ?", [id, owner]);
  const trs = Object.entries(parse(row.data))
    .map(([k, v]) => `<tr><th>${h(k)}</th><td>${h(v)}</td></tr>`).join("");
  res.type("html").send(page(req, `<h1>Submission #${id}</h1><p>${h(formatDate(row.date))}</p>
<div class="submissions-table-container card scroll"><table>${trs}</table></div>
<div class="bar"><a href="/submissions">Back to all</a>
<button class="btn btn-secondary btn-sm" data-delete="${id}" data-next="/submissions">Delete</button></div>`));
}

async function bulk(req, res) {
  const site = req.get("sec-fetch-site");
  if (!req.is("application/json") || (site && site !== "same-origin")) {
    return res.status(403).json({ status: false, data: { message: "Request blocked" } });
  }
  const ids = idList(req.body?.ids);
  const action = req.body?.action;
  if (!ids.length || !["delete", "read", "unread"].includes(action)) {
    return res.status(400).json({ status: false, data: { message: "Nothing to do" } });
  }
  const where = `WHERE owner_id = ? AND id IN (${marks(ids)})`;
  const args = [req.user.public_key, ...ids];
  const result = action === "delete"
    ? await query(`DELETE FROM form_submission ${where}`, args)
    : await query(`UPDATE form_submission SET \`view\` = ${action === "read" ? 1 : 0} ${where}`, args);
  res.json({ status: true, data: { count: result.affectedRows } });
}

export function registerSubmissions(app, requireAuth) {
  // Specific paths come before "/submissions/:form_id".
  app.get("/submissions/export.csv", requireAuth, exportCsv);
  app.get("/submissions/view/:id", requireAuth, view);
  app.get(["/submissions", "/submissions/:form_id"], requireAuth, list);
  app.post("/api/submissions/bulk", requireAuth, bulk);
}
