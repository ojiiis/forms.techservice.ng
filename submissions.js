import { query, formatDate, escapeHtml as h } from "./func.js";
import { page as layout } from "./layout.js";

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

const style = `<style>.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.scroll{overflow-x:auto}
.scroll td{max-width:320px;overflow-wrap:anywhere;white-space:pre-wrap}tr.unread td{font-weight:700}</style>`;
const page = (req, body) => layout(req, "/submissions", "Submissions", style + body, "submissions.js");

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
<td data-label="Form">${h(r.form_label || "Deleted form")}</td><td data-label="Received">${h(formatDate(r.date))}</td><td data-label="Entry">${h(preview.slice(0, 200))}</td>
<td data-label="Status">${r.view ? "Read" : "New"}</td><td><a href="/submissions/view/${r.id}">View</a>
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
<div class="submissions-table-container card scroll"><table class="stack"><thead><tr><th><input type="checkbox" id="select-all" aria-label="Select all"></th>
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
