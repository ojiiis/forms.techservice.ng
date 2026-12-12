import { query, formatDate, escapeHtml as h } from "./func.js";
import { page } from "./layout.js";

const stat = (label, n, href) => `<a class="card stat" href="${href}"><span>${label}</span><b>${Number(n)}</b></a>`;

async function dashboard(req, res) {
  const k = req.user.public_key;
  const week = Math.floor(Date.now() / 1000) - 604800;
  const [[s], [f], recent] = await Promise.all([
    query(`SELECT COUNT(*) AS total, COALESCE(SUM(\`view\` = 0), 0) AS unread,
      COALESCE(SUM(IF(date + 0 > 1000000000000, date / 1000, date + 0) >= ?), 0) AS week
      FROM form_submission WHERE owner_id = ?`, [week, k]),
    query("SELECT COUNT(*) AS active FROM forms WHERE owner_id = ? AND status = 'active'", [k]),
    query("SELECT s.id, s.data, s.`view`, s.date, f.form_label FROM form_submission s LEFT JOIN forms f ON f.form_id = s.form_id AND f.owner_id = s.owner_id WHERE s.owner_id = ? ORDER BY s.id DESC LIMIT 8", [k]),
  ]);
  const rows = recent.map((r) => {
    let text = "";
    try { text = Object.values(JSON.parse(r.data)).join(", ").slice(0, 100); } catch {}
    return `<li class="${r.view ? "" : "unread"}"><a href="/submissions/view/${r.id}"><span>${h(r.form_label || "Deleted form")}</span><span>${h(text)}</span><small>${h(formatDate(r.date))}</small></a></li>`;
  }).join("") || "<li>No submissions yet. Create a form and share its link.</li>";
  res.type("html").send(page(req, "/dashboard", "Overview", `
<div class="head"><h1>Overview</h1><a class="btn btn-primary" href="/new">New form</a></div>
<div class="grid">${stat("Total submissions", s.total, "/submissions")}${stat("Unread", s.unread, "/submissions")}${stat("Last 7 days", s.week, "/submissions")}${stat("Active forms", f.active, "/forms")}</div>
<div class="card"><h2>Recent submissions</h2><ul class="recent">${rows}</ul><a href="/submissions">View all</a></div>`));
}

async function forms(req, res, base) {
  const k = req.user.public_key;
  const list = await query(`SELECT f.form_id, f.form_label, f.status, f.last_active, COUNT(s.id) AS total,
    COALESCE(SUM(s.\`view\` = 0), 0) AS unread
    FROM forms f LEFT JOIN form_submission s ON s.form_id = f.form_id AND s.owner_id = f.owner_id
    WHERE f.owner_id = ? GROUP BY f.id ORDER BY f.id DESC`, [k]);
  const cards = list.map((f) => {
    const id = h(f.form_id);
    const share = h(`${base}/f/${f.form_id}`);
    const embed = h(`<div tsf-embed="${f.form_id}"></div>\n<script src="${base}/script"></script>`);
    return `<article class="card form-item" data-search="${h(`${f.form_label} ${f.form_id}`.toLowerCase())}">
<div class="head"><h2>${h(f.form_label)}</h2><span class="pill ${h(f.status)}">${h(f.status)}</span></div>
<p><b>${Number(f.total)}</b> submissions, <b>${Number(f.unread)}</b> unread<br><small>Last: ${h(formatDate(f.last_active))} · ID ${id}</small></p>
<div class="actions"><a class="btn btn-primary btn-sm" href="/submissions/${id}">Submissions</a>
<a class="btn btn-secondary btn-sm" href="/forms/${id}/edit">Edit</a>
<a class="btn btn-secondary btn-sm" href="/f/${id}" target="_blank" rel="noopener">Open</a>
<button class="btn btn-secondary btn-sm" data-copy="${share}">Copy link</button>
<button class="btn btn-secondary btn-sm" data-copy="${embed}">Copy embed</button>
<button class="btn btn-secondary btn-sm danger" data-remove="${id}" data-label="${h(f.form_label)}">Delete</button></div></article>`;
  }).join("") || '<p class="card">No forms yet.</p>';
  res.type("html").send(page(req, "/forms", "My Forms", `
<div class="head"><h1>My Forms</h1><a class="btn btn-primary" href="/new">New form</a></div>
<input id="search-form" class="control-input" placeholder="Search by name or ID" aria-label="Search forms">
<div class="grid wide">${cards}</div>`, "forms.js"));
}

export function registerPages(app, requireAuth, base) {
  app.get("/dashboard", requireAuth, dashboard);
  app.get("/forms", requireAuth, (req, res) => forms(req, res, base));
}
