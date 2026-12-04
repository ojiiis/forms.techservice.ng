import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { ojs } from "ojs-loader";
import {
  query,
  formatDate,
  escapeHtml,
  randomId,
  getCookie,
  buildSessionCookie,
  closePool,
} from "./func.js";
import {
  sendPasswordResetEmail,
  sendSubmissionNotification,
  sendWelcomeEmail,
  isMailConfigured,
} from "./mail.js";

// Load .env when present (Node 20+)
try {
  process.loadEnvFile();
} catch {
  // optional in production if env is injected by process manager
}

const PORT = Number(process.env.PORT) || 3000;
const BASE_URL = (process.env.BASE_URL || `https://forms.techservice.ng`).replace(
  /\/$/,
  ""
);
const BCRYPT_ROUNDS = 12;
const MAX_BODY = "256kb";
const MAX_FORM_LABEL = 100;
const MAX_SUCCESS_MSG = 200;
const MAX_SUBMISSION_KEYS = 50;
const MAX_FIELD_LENGTH = 5000;
const RESET_TOKEN_TTL_SEC = 3600; // 1 hour

const app = express();

// ── Security & middleware ──────────────────────────────────────────
app.set("trust proxy", 1);
// Embed script + public API must be loadable/callable from any third-party origin.
// Helmet v7+ defaults Cross-Origin-Resource-Policy to "same-origin", which causes
// ERR_BLOCKED_BY_RESPONSE.NotSameOrigin when sites load /script.
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
  })
);

const corsOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Dashboard/auth can use credentials; public embed uses any origin (handled below).
app.use(
  cors({
    origin: corsOrigins.length ? corsOrigins : true,
    credentials: true,
  })
);

app.use(express.json({ limit: MAX_BODY }));
app.use(express.urlencoded({ extended: false, limit: MAX_BODY }));
app.use(express.static("public", { maxAge: "1d", etag: true }));

// Rate limits
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: false,
    data: { message: "Too many attempts. Try again later." },
  },
});

const submitLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: false, data: { message: "Rate limit exceeded." } },
});

const forgotLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: false,
    data: { message: "Too many reset requests. Try again later." },
  },
});

// ── Helpers ────────────────────────────────────────────────────────
function json(res, statusCode, payload) {
  res.status(statusCode).type("json").end(JSON.stringify(payload));
}

function ok(res, data = {}) {
  json(res, 200, { status: true, data });
}

function fail(res, message, statusCode = 400) {
  json(res, statusCode, { status: false, data: { message } });
}

/** Send HTML with explicit Content-Type so browsers don't render as plain text. */
function sendHtml(res, html, statusCode = 200) {
  res
    .status(statusCode)
    .type("html")
    .set("Content-Type", "text/html; charset=utf-8")
    .end(typeof html === "string" ? html : String(html ?? ""));
}

async function getUserByUid(uid) {
  if (!uid) return null;
  const rows = await query(
    `SELECT id, email, fullname, uid, public_key, status,
            COALESCE(email_notifications, 1) AS email_notifications
     FROM \`users\`
     WHERE \`uid\` = ? AND \`status\` = 'active'
     LIMIT 1`,
    [uid]
  );
  return rows[0] || null;
}

async function getPublicKey(uid) {
  const user = await getUserByUid(uid);
  return user?.public_key || null;
}

/** Auth middleware: attaches req.user or redirects / fails */
async function requireAuth(req, res, next) {
  try {
    const uid = getCookie(req, "uid");
    const user = await getUserByUid(uid);
    if (!user) {
      if (req.path.startsWith("/api/") || req.method !== "GET") {
        return fail(res, "Authentication required", 401);
      }
      return res.redirect("/auth");
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

function sanitizeSubmissionBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.length > MAX_SUBMISSION_KEYS) return null;
  const clean = {};
  for (const key of keys) {
    const k = String(key).slice(0, 100);
    let v = body[key];
    if (v == null) v = "";
    else if (typeof v === "object") v = JSON.stringify(v);
    else v = String(v);
    if (v.length > MAX_FIELD_LENGTH) v = v.slice(0, MAX_FIELD_LENGTH);
    clean[k] = v;
  }
  return clean;
}


function sanitizeFields(raw) {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set([
    "text",
    "email",
    "tel",
    "number",
    "url",
    "textarea",
    "select",
    "radio",
    "checkbox",
    "hidden",
  ]);
  const out = [];
  const used = new Set();
  for (const f of raw.slice(0, 40)) {
    if (!f || typeof f !== "object") continue;
    const type = String(f.type || "text")
      .toLowerCase()
      .trim();
    if (!allowed.has(type)) continue;
    let name = String(f.name || "")
      .trim()
      .replace(/[^a-zA-Z0-9_]/g, "_")
      .slice(0, 60);
    if (!name) continue;
    if (used.has(name)) name = `${name}_${out.length + 1}`;
    used.add(name);
    const label = String(f.label || name).trim().slice(0, 120);
    const placeholder = String(f.placeholder || "").trim().slice(0, 120);
    const required = Boolean(f.required);
    let options = [];
    if (type === "select" || type === "radio") {
      const src = Array.isArray(f.options)
        ? f.options
        : String(f.options || "").split(/\n|,/);
      options = src
        .map((o) => String(o).trim())
        .filter(Boolean)
        .slice(0, 40);
    }
    out.push({ type, name, label, placeholder, required, options });
  }
  return out;
}

function parseFormFields(row) {
  if (!row) return [];
  if (Array.isArray(row.fields)) return row.fields;
  if (typeof row.fields === "string" && row.fields.trim()) {
    try {
      const parsed = JSON.parse(row.fields);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

// ── Public routes ──────────────────────────────────────────────────
app.get("/health", async (_req, res) => {
  try {
    await query("SELECT 1");
    ok(res, {
      healthy: true,
      time: Date.now(),
      mail: isMailConfigured(),
    });
  } catch {
    json(res, 503, {
      status: false,
      data: { message: "Database unavailable" },
    });
  }
});

app.get("/", (_req, res) => {
  sendHtml(res, ojs.get("web/index.html"));
});

app.get("/auth", (req, res) => {
  const uid = getCookie(req, "uid");
  if (uid) return res.redirect("/dashboard");
  sendHtml(res, ojs.get("web/auth.html"));
});

app.get("/logout", (req, res) => {
  res.setHeader("Set-Cookie", buildSessionCookie("uid", "", { clear: true }));
  res.redirect("/");
});

// Embed script: (1) form[tsf] intercept  (2) [tsf-embed] full form render
app.get("/script", async (_req, res) => {
  const endpoint = `${BASE_URL}/api/push_form/`;
  const schemaBase = `${BASE_URL}/api/form/`;
  const script = `
(function(){
  var ENDPOINT = ${JSON.stringify(endpoint)};
  var SCHEMA = ${JSON.stringify(schemaBase)};

  function submitForm(formId, data, formEl, msgEl){
    return fetch(ENDPOINT + formId, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }).then(function(r){ return r.json(); }).then(function(run){
      if(run && run.status){
        var m = (run.data && run.data.message) || "Submitted";
        if(msgEl){ msgEl.className = "tsf-msg ok"; msgEl.textContent = m; }
        else alert(m);
        if(run.data && run.data.redirect){
          setTimeout(function(){ window.location = run.data.redirect; }, 1200);
        }
        if(formEl) formEl.reset();
      } else {
        var err = (run && run.data && run.data.message) || "Submission failed";
        if(msgEl){ msgEl.className = "tsf-msg err"; msgEl.textContent = err; }
        else alert(err);
      }
    }).catch(function(err){
      console.error(err);
      if(msgEl){ msgEl.className = "tsf-msg err"; msgEl.textContent = "Network error. Please try again."; }
      else alert("Network error. Please try again.");
    });
  }

  function bindNativeForms(){
    document.querySelectorAll("form[tsf]").forEach(function(v){
      if(v.__tsBound) return;
      v.__tsBound = true;
      v.addEventListener("submit", function(e){
        e.preventDefault();
        var data = Object.fromEntries(new FormData(v));
        var id = v.getAttribute("tsf");
        if(!id) return;
        submitForm(id, data, v, null);
      });
    });
  }

  function el(tag, attrs, children){
    var n = document.createElement(tag);
    if(attrs){
      Object.keys(attrs).forEach(function(k){
        if(k === "text") n.textContent = attrs[k];
        else if(k === "html") n.innerHTML = attrs[k];
        else if(attrs[k] != null && attrs[k] !== false) n.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
      });
    }
    (children || []).forEach(function(c){ if(c) n.appendChild(c); });
    return n;
  }

  function renderField(f){
    var wrap = el("div", { "class": "tsf-field" });
    if(f.type !== "checkbox" && f.type !== "hidden"){
      var lab = el("label", { text: f.label || f.name });
      if(f.required) lab.appendChild(el("span", { "class": "req", text: " *" }));
      wrap.appendChild(lab);
    }
    if(f.type === "textarea"){
      wrap.appendChild(el("textarea", { name: f.name, placeholder: f.placeholder || "", required: !!f.required }));
    } else if(f.type === "select"){
      var sel = el("select", { name: f.name, required: !!f.required });
      sel.appendChild(el("option", { value: "", text: "Select…" }));
      (f.options || []).forEach(function(o){ sel.appendChild(el("option", { value: o, text: o })); });
      wrap.appendChild(sel);
    } else if(f.type === "radio"){
      (f.options || []).forEach(function(o, i){
        var id = f.name + "_" + i;
        var row = el("label", { "class": "tsf-radio" });
        row.appendChild(el("input", { type: "radio", name: f.name, value: o, id: id, required: !!f.required && i===0 }));
        row.appendChild(document.createTextNode(" " + o));
        wrap.appendChild(row);
      });
    } else if(f.type === "checkbox"){
      var row = el("label", { "class": "tsf-check" });
      row.appendChild(el("input", { type: "checkbox", name: f.name, value: "yes", required: !!f.required }));
      row.appendChild(document.createTextNode(" " + (f.label || f.name)));
      wrap.appendChild(row);
    } else {
      wrap.appendChild(el("input", {
        type: f.type || "text",
        name: f.name,
        placeholder: f.placeholder || "",
        required: !!f.required
      }));
    }
    return wrap;
  }

  function ensureStyles(){
    if(document.getElementById("tsf-embed-css")) return;
    var css = document.createElement("style");
    css.id = "tsf-embed-css";
    css.textContent = ".tsf-embed-root{font-family:system-ui,Inter,sans-serif;max-width:100%}.tsf-embed-root .tsf-field{margin:0 0 12px}.tsf-embed-root label{display:block;font-weight:600;font-size:14px;margin:0 0 4px}.tsf-embed-root .req{color:#dc2626}.tsf-embed-root input,.tsf-embed-root textarea,.tsf-embed-root select{width:100%;padding:10px 12px;border:1px solid #d1d5db;border-radius:8px;font:inherit;box-sizing:border-box}.tsf-embed-root textarea{min-height:100px}.tsf-embed-root .tsf-radio,.tsf-embed-root .tsf-check{display:flex;gap:8px;align-items:flex-start;font-weight:400;margin:4px 0}.tsf-embed-root .tsf-radio input,.tsf-embed-root .tsf-check input{width:auto;margin-top:3px}.tsf-embed-root .tsf-submit{width:100%;padding:12px;border:0;border-radius:8px;background:#007bff;color:#fff;font-weight:600;cursor:pointer;font-size:15px}.tsf-embed-root .tsf-submit:hover{background:#0056b3}.tsf-embed-root .tsf-submit:disabled{opacity:.6;cursor:not-allowed}.tsf-embed-root .tsf-msg{margin-top:10px;font-size:13px;text-align:center;min-height:1.2em}.tsf-embed-root .tsf-msg.ok{color:#059669}.tsf-embed-root .tsf-msg.err{color:#dc2626}.tsf-embed-root .tsf-title{font-size:18px;font-weight:700;margin:0 0 12px}";
    document.head.appendChild(css);
  }

  function mountEmbed(node){
    if(node.__tsMounted) return;
    var formId = node.getAttribute("tsf-embed") || node.getAttribute("data-tsf");
    if(!formId) return;
    node.__tsMounted = true;
    ensureStyles();
    node.classList.add("tsf-embed-root");
    node.textContent = "Loading form…";
    fetch(SCHEMA + encodeURIComponent(formId), { credentials: "omit" })
      .then(function(r){ return r.json(); })
      .then(function(payload){
        if(!payload || !payload.status || !payload.data){
          node.textContent = (payload && payload.data && payload.data.message) || "Form not available";
          return;
        }
        var d = payload.data;
        node.innerHTML = "";
        if(d.form_label) node.appendChild(el("div", { "class": "tsf-title", text: d.form_label }));
        var form = el("form", { novalidate: true });
        (d.fields || []).forEach(function(f){ form.appendChild(renderField(f)); });
        var btn = el("button", { type: "submit", "class": "tsf-submit", text: d.submit_label || "Submit" });
        form.appendChild(btn);
        var msg = el("div", { "class": "tsf-msg" });
        form.appendChild(msg);
        form.addEventListener("submit", function(e){
          e.preventDefault();
          btn.disabled = true;
          msg.textContent = "";
          var data = {};
          var fd = new FormData(form);
          fd.forEach(function(val, key){
            if(data[key] != null){
              if(!Array.isArray(data[key])) data[key] = [data[key]];
              data[key].push(val);
            } else data[key] = val;
          });
          // unchecked checkboxes omitted by FormData — fine
          submitForm(formId, data, form, msg).finally(function(){ btn.disabled = false; });
        });
        node.appendChild(form);
      })
      .catch(function(err){
        console.error(err);
        node.textContent = "Could not load form.";
      });
  }

  function bindEmbeds(){
    document.querySelectorAll("[tsf-embed], [data-tsf]").forEach(mountEmbed);
  }

  function boot(){
    bindNativeForms();
    bindEmbeds();
  }
  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
`.trim();

  res
    .type("application/javascript")
    .set({
      "Cache-Control": "public, max-age=120",
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "X-Content-Type-Options": "nosniff",
    })
    .end(script);
});


// ── Auth API ───────────────────────────────────────────────────────
app.post("/signin", authLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    const password = String(req.body?.password || "");

    if (!email || !password) {
      return fail(res, "Email and password are required");
    }

    const rows = await query(
      "SELECT * FROM `users` WHERE `email` = ? AND `status` = 'active' LIMIT 1",
      [email]
    );
    const user = rows[0];
    if (!user || !user.password) {
      return fail(res, "Invalid email or password", 401);
    }

    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      // Support legacy plaintext once, then upgrade hash
      if (user.password === password) {
        const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
        await query("UPDATE `users` SET `password` = ? WHERE `id` = ?", [
          hash,
          user.id,
        ]);
      } else {
        return fail(res, "Invalid email or password", 401);
      }
    }

    res.setHeader("Set-Cookie", buildSessionCookie("uid", user.uid));
    ok(res, { message: "Login successful", redirect: "/dashboard" });
  } catch (err) {
    next(err);
  }
});

app.post("/signup", authLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    const password = String(req.body?.password || "");
    const fullname = String(
      req.body?.fullname || req.body?.fullName || ""
    ).trim();

    if (!email || !password || !fullname) {
      return fail(res, "Name, email and password are required");
    }
    if (password.length < 8) {
      return fail(res, "Password must be at least 8 characters");
    }
    if (fullname.length > 200 || email.length > 320) {
      return fail(res, "Invalid input length");
    }

    const existing = await query(
      "SELECT id FROM `users` WHERE `email` = ? LIMIT 1",
      [email]
    );
    if (existing.length) {
      return fail(res, "Email already exists");
    }

    const uid = randomId(20);
    const publicKey = randomId(24);
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const now = Math.floor(Date.now() / 1000);

    await query(
      `INSERT INTO \`users\`
        (\`uid\`, \`email\`, \`password\`, \`fullname\`, \`public_key\`, \`date\`, \`status\`, \`email_notifications\`)
       VALUES (?,?,?,?,?,?,?,1)`,
      [uid, email, hash, fullname, publicKey, String(now), "active"]
    );

    // Fire-and-forget welcome email
    sendWelcomeEmail({ email, fullname }).catch(() => {});

    res.setHeader("Set-Cookie", buildSessionCookie("uid", uid));
    ok(res, { message: "Signup successful", redirect: "/dashboard" });
  } catch (err) {
    next(err);
  }
});

// ── Forgot / Reset password ────────────────────────────────────────
app.post("/forgot-password", forgotLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    if (!email) {
      return fail(res, "Email is required");
    }

    // Always return success to avoid email enumeration
    const generic = {
      message:
        "If an account exists for that email, a reset link has been sent.",
    };

    const rows = await query(
      "SELECT id, email, fullname, uid FROM `users` WHERE `email` = ? AND `status` = 'active' LIMIT 1",
      [email]
    );
    if (!rows.length) {
      return ok(res, generic);
    }

    const user = rows[0];
    const token = randomId(48);
    const expires = Math.floor(Date.now() / 1000) + RESET_TOKEN_TTL_SEC;

    await query(
      "UPDATE `users` SET `reset_token` = ?, `reset_token_expires` = ? WHERE `id` = ?",
      [token, expires, user.id]
    );

    await sendPasswordResetEmail(user, token);

    ok(res, generic);
  } catch (err) {
    next(err);
  }
});

app.get("/reset-password", (req, res) => {
  const token = String(req.query?.token || "").trim();
  sendHtml(
    res,
    ojs.get("web/reset-password.html", {
      token: escapeHtml(token),
      has_token: token ? "1" : "",
    })
  );
});

app.post("/reset-password", authLimiter, async (req, res, next) => {
  try {
    const token = String(req.body?.token || "").trim();
    const password = String(req.body?.password || "");
    const confirm = String(req.body?.confirm || req.body?.password2 || "");

    if (!token) {
      return fail(res, "Invalid or missing reset token");
    }
    if (!password || password.length < 8) {
      return fail(res, "Password must be at least 8 characters");
    }
    if (password !== confirm) {
      return fail(res, "Passwords do not match");
    }

    const now = Math.floor(Date.now() / 1000);
    const rows = await query(
      `SELECT id, uid FROM \`users\`
       WHERE \`reset_token\` = ? AND \`reset_token_expires\` >= ? AND \`status\` = 'active'
       LIMIT 1`,
      [token, now]
    );
    if (!rows.length) {
      return fail(res, "Reset link is invalid or has expired", 400);
    }

    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await query(
      `UPDATE \`users\`
       SET \`password\` = ?, \`reset_token\` = NULL, \`reset_token_expires\` = NULL
       WHERE \`id\` = ?`,
      [hash, rows[0].id]
    );

    // Log them in
    res.setHeader("Set-Cookie", buildSessionCookie("uid", rows[0].uid));
    ok(res, {
      message: "Password updated successfully",
      redirect: "/dashboard",
    });
  } catch (err) {
    next(err);
  }
});

// ── Protected dashboard routes ─────────────────────────────────────
app.get("/dashboard", requireAuth, async (req, res, next) => {
  try {
    const pubKey = req.user.public_key;
    const [statsRows, recent] = await Promise.all([
      query(
        `SELECT
          (SELECT COUNT(*) FROM form_submission WHERE owner_id = ?) AS submission,
          (SELECT COUNT(*) FROM forms WHERE status = 'active' AND owner_id = ?) AS active`,
        [pubKey, pubKey]
      ),
      query(
        "SELECT form_id, data, date FROM form_submission WHERE owner_id = ? ORDER BY id DESC LIMIT 5",
        [pubKey]
      ),
    ]);

    const { submission, active } = statsRows[0] || {
      submission: 0,
      active: 0,
    };

    const forms = recent.map((row) => {
      let preview = "";
      try {
        const data = JSON.parse(row.data);
        preview = Object.values(data).join(", ").slice(0, 100);
      } catch {
        preview = "";
      }
      return {
        form_id: escapeHtml(row.form_id),
        data: escapeHtml(preview),
        date: formatDate(row.date),
      };
    });

    sendHtml(
      res,
      ojs.get("web/dashboard.html", {
        forms,
        submission,
        active,
        user: escapeHtml(req.user.fullname),
        key: escapeHtml(req.user.public_key),
      })
    );
  } catch (err) {
    next(err);
  }
});

app.get("/submissions", requireAuth, async (req, res, next) => {
  try {
    await renderSubmissions(req, res, null);
  } catch (err) {
    next(err);
  }
});

app.get("/submissions/:form_id", requireAuth, async (req, res, next) => {
  try {
    const formId = String(req.params.form_id || "").replace(/[^a-zA-Z0-9]/g, "");
    await renderSubmissions(req, res, formId || null);
  } catch (err) {
    next(err);
  }
});

async function renderSubmissions(req, res, formId) {
  const pubKey = req.user.public_key;
  let forms;
  if (formId) {
    forms = await query(
      `SELECT q1.id, q1.form_id, q1.data, q1.view, q1.date, q2.form_label
       FROM form_submission q1
       INNER JOIN forms q2 ON q1.form_id = q2.form_id
       WHERE q1.owner_id = ? AND q1.form_id = ?
       ORDER BY q1.id DESC
       LIMIT 500`,
      [pubKey, formId]
    );
  } else {
    forms = await query(
      `SELECT q1.id, q1.form_id, q1.data, q1.view, q1.date, q2.form_label
       FROM form_submission q1
       INNER JOIN forms q2 ON q1.form_id = q2.form_id
       WHERE q1.owner_id = ?
       ORDER BY q1.id DESC
       LIMIT 500`,
      [pubKey]
    );
  }

  const rows = forms.map((row) => {
    let values = [];
    try {
      values = Object.values(JSON.parse(row.data));
    } catch {
      values = [];
    }
    return {
      id: row.id,
      form_id: escapeHtml(row.form_id),
      form_label: escapeHtml(row.form_label),
      firstData: escapeHtml(values[0] ?? "—"),
      secoundData: escapeHtml(values[1] ?? "—"),
      date: formatDate(row.date),
      data: values.map(escapeHtml),
    };
  });

  sendHtml(
    res,
    ojs.get("web/submission.html", {
      user: escapeHtml(req.user.fullname),
      forms: rows,
      total_forms: rows.length,
    })
  );
}

app.get("/submissions/view/:id", requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      return res.redirect("/submissions");
    }

    const rows = await query(
      "SELECT * FROM form_submission WHERE id = ? AND owner_id = ? LIMIT 1",
      [id, req.user.public_key]
    );
    if (!rows.length) {
      return res.redirect("/submissions");
    }

    let data = {};
    try {
      data = JSON.parse(rows[0].data);
    } catch {
      data = { raw: rows[0].data };
    }

    let table = `<table class="table"><tr><th>Key</th><th>Value</th></tr>`;
    for (const [k, v] of Object.entries(data)) {
      table += `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`;
    }
    table += `</table>`;

    await query("UPDATE form_submission SET `view` = 1 WHERE id = ?", [id]);

    sendHtml(
      res,
      ojs.get("web/view.html", {
        data: table,
        user: escapeHtml(req.user.fullname),
      })
    );
  } catch (err) {
    next(err);
  }
});

app.get("/forms", requireAuth, async (req, res, next) => {
  try {
    const pubKey = req.user.public_key;
    const forms = await query(
      "SELECT * FROM forms WHERE owner_id = ? ORDER BY id DESC",
      [pubKey]
    );

    const enriched = [];
    for (const f of forms) {
      const countRows = await query(
        "SELECT COUNT(*) AS c FROM form_submission WHERE owner_id = ? AND form_id = ?",
        [pubKey, f.form_id]
      );
      enriched.push({
        form_id: escapeHtml(f.form_id),
        form_label: escapeHtml(f.form_label),
        status: f.status,
        total_received: countRows[0]?.c ?? 0,
        last_received: formatDate(f.last_active),
        share_url: escapeHtml(`${BASE_URL}/f/${f.form_id}`),
        script_url: escapeHtml(`${BASE_URL}/script`),
      });
    }

    sendHtml(
      res,
      ojs.get("web/forms.html", {
        forms: enriched,
        user: escapeHtml(req.user.fullname),
      })
    );
  } catch (err) {
    next(err);
  }
});


// Edit form page
app.get("/forms/:form_id/edit", requireAuth, async (req, res, next) => {
  try {
    const formId = String(req.params.form_id || "").replace(/[^a-zA-Z0-9]/g, "");
    if (!formId) return res.redirect("/forms");
    const pubKey = req.user.public_key;
    let rows;
    try {
      rows = await query(
        `SELECT form_id, form_label, success_message, redirect_url, status, fields
         FROM forms WHERE form_id = ? AND owner_id = ? LIMIT 1`,
        [formId, pubKey]
      );
    } catch (e) {
      if (e && (e.code === "ER_BAD_FIELD_ERROR" || String(e.message).includes("fields"))) {
        rows = await query(
          `SELECT form_id, form_label, success_message, redirect_url, status
           FROM forms WHERE form_id = ? AND owner_id = ? LIMIT 1`,
          [formId, pubKey]
        );
      } else throw e;
    }
    if (!rows.length) return res.redirect("/forms");
    const form = rows[0];
    const fields = parseFormFields(form);
    const boot = {
      form_id: form.form_id,
      form_label: form.form_label || "",
      success_message: form.success_message || "",
      redirect_url: form.redirect_url || "",
      status: form.status,
      fields,
    };
    sendHtml(
      res,
      ojs.get("web/edit.html", {
        user: escapeHtml(req.user.fullname),
        form_id: escapeHtml(form.form_id),
        form_label: escapeHtml(form.form_label || ""),
        // Safe for embedding inside <script type="application/json">
        boot_json: JSON.stringify(boot).replace(/</g, "\\u003c"),
      })
    );
  } catch (err) {
    next(err);
  }
});

// Update form
app.post("/api/forms/:form_id", requireAuth, async (req, res, next) => {
  try {
    const formId = String(req.params.form_id || "").replace(/[^a-zA-Z0-9]/g, "");
    if (!formId) return fail(res, "Invalid form id");

    const formName = String(req.body?.formName || "").trim();
    const responseMessage = String(
      req.body?.responseMessage ||
        "Your form has been submitted successfully."
    ).trim();
    let redirectUrl = String(req.body?.redirectUrl || "").trim();
    const fields = sanitizeFields(req.body?.fields);
    const statusRaw = String(req.body?.status || "").toLowerCase();
    const status = statusRaw === "inactive" ? "inactive" : "active";

    if (!formName || formName.length > MAX_FORM_LABEL) {
      return fail(res, "Form label is required (max 100 characters)");
    }
    if (responseMessage.length > MAX_SUCCESS_MSG) {
      return fail(res, "Success message is too long");
    }
    if (redirectUrl && !/^https?:\/\//i.test(redirectUrl)) {
      return fail(res, "Redirect URL must start with http:// or https://");
    }
    if (!redirectUrl) redirectUrl = null;

    const pubKey = req.user.public_key;
    const owned = await query(
      "SELECT id FROM forms WHERE form_id = ? AND owner_id = ? LIMIT 1",
      [formId, pubKey]
    );
    if (!owned.length) return fail(res, "Form not found", 404);

    const fieldsJson = fields.length ? JSON.stringify(fields) : null;
    try {
      await query(
        `UPDATE forms SET
          form_label = ?,
          success_message = ?,
          redirect_url = ?,
          fields = ?,
          status = ?
         WHERE form_id = ? AND owner_id = ?`,
        [
          formName,
          responseMessage || "Your form has been submitted successfully.",
          redirectUrl,
          fieldsJson,
          status,
          formId,
          pubKey,
        ]
      );
    } catch (e) {
      if (e && (e.code === "ER_BAD_FIELD_ERROR" || String(e.message).includes("fields"))) {
        await query(
          `UPDATE forms SET
            form_label = ?,
            success_message = ?,
            redirect_url = ?,
            status = ?
           WHERE form_id = ? AND owner_id = ?`,
          [
            formName,
            responseMessage || "Your form has been submitted successfully.",
            redirectUrl,
            status,
            formId,
            pubKey,
          ]
        );
      } else throw e;
    }

    ok(res, {
      message: "Form updated",
      form_id: formId,
      redirect: "/forms",
      share_url: `${BASE_URL}/f/${formId}`,
    });
  } catch (err) {
    next(err);
  }
});

// Delete form (+ its submissions)
app.post("/api/forms/:form_id/delete", requireAuth, async (req, res, next) => {
  try {
    const formId = String(req.params.form_id || "").replace(/[^a-zA-Z0-9]/g, "");
    if (!formId) return fail(res, "Invalid form id");
    const pubKey = req.user.public_key;

    const owned = await query(
      "SELECT id FROM forms WHERE form_id = ? AND owner_id = ? LIMIT 1",
      [formId, pubKey]
    );
    if (!owned.length) return fail(res, "Form not found", 404);

    await query(
      "DELETE FROM form_submission WHERE form_id = ? AND owner_id = ?",
      [formId, pubKey]
    );
    await query("DELETE FROM forms WHERE form_id = ? AND owner_id = ?", [
      formId,
      pubKey,
    ]);

    ok(res, { message: "Form deleted", redirect: "/forms" });
  } catch (err) {
    next(err);
  }
});


app.get("/new", requireAuth, async (req, res, next) => {
  try {
    sendHtml(
      res,
      ojs.get("web/new.html", {
        user: escapeHtml(req.user.fullname),
        base_url: BASE_URL,
      })
    );
  } catch (err) {
    next(err);
  }
});

app.post("/new", requireAuth, async (req, res, next) => {
  try {
    const formName = String(req.body?.formName || "").trim();
    const responseMessage = String(
      req.body?.responseMessage ||
        "Your form has been submitted successfully."
    ).trim();
    let redirectUrl = String(req.body?.redirectUrl || "").trim();
    const fields = sanitizeFields(req.body?.fields);

    if (!formName || formName.length > MAX_FORM_LABEL) {
      return fail(res, "Form label is required (max 100 characters)");
    }
    if (responseMessage.length > MAX_SUCCESS_MSG) {
      return fail(res, "Success message is too long");
    }
    if (redirectUrl && !/^https?:\/\//i.test(redirectUrl)) {
      return fail(res, "Redirect URL must start with http:// or https://");
    }
    if (!redirectUrl) redirectUrl = null;

    const formId = randomId(10);
    const now = Math.floor(Date.now() / 1000);
    const fieldsJson = fields.length ? JSON.stringify(fields) : null;

    try {
      await query(
        `INSERT INTO forms
          (owner_id, form_id, form_label, last_active, redirect_url, success_message, fields, date, status)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [
          req.user.public_key,
          formId,
          formName,
          String(now),
          redirectUrl,
          responseMessage || "Your form has been submitted successfully.",
          fieldsJson,
          String(now),
          "active",
        ]
      );
    } catch (e) {
      // Fallback if migrate_fields.sql not applied yet
      if (String(e.message || e).includes("fields") || e.code === "ER_BAD_FIELD_ERROR") {
        await query(
          `INSERT INTO forms
            (owner_id, form_id, form_label, last_active, redirect_url, success_message, date, status)
           VALUES (?,?,?,?,?,?,?,?)`,
          [
            req.user.public_key,
            formId,
            formName,
            String(now),
            redirectUrl,
            responseMessage || "Your form has been submitted successfully.",
            String(now),
            "active",
          ]
        );
      } else {
        throw e;
      }
    }

    ok(res, {
      message: "Form created",
      form_id: formId,
      redirect: "/forms",
      script_url: `${BASE_URL}/script`,
      share_url: `${BASE_URL}/f/${formId}`,
      embed: `<div tsf-embed="${formId}"></div>\n<script src="${BASE_URL}/script"></script>`,
      fields_count: fields.length,
    });
  } catch (err) {
    next(err);
  }
});

// ── Settings / Profile ─────────────────────────────────────────────
app.get("/settings", requireAuth, async (req, res, next) => {
  try {
    const u = req.user;
    sendHtml(
      res,
      ojs.get("web/settings.html", {
        user: escapeHtml(u.fullname),
        fullname: escapeHtml(u.fullname),
        email: escapeHtml(u.email),
        email_notifications: Number(u.email_notifications) ? "1" : "0",
        notify_checked: Number(u.email_notifications) ? "checked" : "",
        public_key: escapeHtml(u.public_key),
        mail_configured: isMailConfigured() ? "1" : "0",
      })
    );
  } catch (err) {
    next(err);
  }
});

app.post("/api/settings/profile", requireAuth, async (req, res, next) => {
  try {
    const fullname = String(req.body?.fullname || "").trim();
    if (!fullname || fullname.length > 200) {
      return fail(res, "Full name is required (max 200 characters)");
    }

    await query("UPDATE `users` SET `fullname` = ? WHERE `id` = ?", [
      fullname,
      req.user.id,
    ]);

    ok(res, { message: "Profile updated", fullname });
  } catch (err) {
    next(err);
  }
});

app.post(
  "/api/settings/notifications",
  requireAuth,
  async (req, res, next) => {
    try {
      const enabled =
        req.body?.email_notifications === true ||
        req.body?.email_notifications === 1 ||
        req.body?.email_notifications === "1" ||
        req.body?.email_notifications === "on";

      await query(
        "UPDATE `users` SET `email_notifications` = ? WHERE `id` = ?",
        [enabled ? 1 : 0, req.user.id]
      );

      ok(res, {
        message: enabled
          ? "Email notifications enabled"
          : "Email notifications disabled",
        email_notifications: enabled,
      });
    } catch (err) {
      next(err);
    }
  }
);

app.post("/api/settings/password", requireAuth, async (req, res, next) => {
  try {
    const current = String(req.body?.current_password || "");
    const nextPass = String(req.body?.new_password || "");
    const confirm = String(req.body?.confirm_password || "");

    if (!current || !nextPass) {
      return fail(res, "Current and new password are required");
    }
    if (nextPass.length < 8) {
      return fail(res, "New password must be at least 8 characters");
    }
    if (nextPass !== confirm) {
      return fail(res, "New passwords do not match");
    }

    const rows = await query(
      "SELECT password FROM `users` WHERE `id` = ? LIMIT 1",
      [req.user.id]
    );
    if (!rows.length) return fail(res, "User not found", 404);

    const match = await bcrypt.compare(current, rows[0].password);
    if (!match) {
      return fail(res, "Current password is incorrect", 401);
    }

    const hash = await bcrypt.hash(nextPass, BCRYPT_ROUNDS);
    await query("UPDATE `users` SET `password` = ? WHERE `id` = ?", [
      hash,
      req.user.id,
    ]);

    ok(res, { message: "Password changed successfully" });
  } catch (err) {
    next(err);
  }
});

// ── Public form submission API ─────────────────────────────────────
// Always allow any origin (no credentials) so embed scripts work on customer sites
// even when CORS_ORIGINS is restricted for dashboard routes.
app.options("/api/push_form/:form_id", (req, res) => {
  res
    .status(204)
    .set({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Cross-Origin-Resource-Policy": "cross-origin",
    })
    .end();
});

app.post(
  "/api/push_form/:form_id",
  submitLimiter,
  (req, res, next) => {
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    next();
  },
  async (req, res, next) => {
    try {
      const formId = String(req.params.form_id || "").replace(
        /[^a-zA-Z0-9]/g,
        ""
      );
      if (!formId) return fail(res, "Invalid form id");

      const data = sanitizeSubmissionBody(req.body);
      if (!data) {
        return fail(res, "Invalid or empty form data");
      }

      const forms = await query(
        "SELECT owner_id, form_id, form_label, success_message, redirect_url, status FROM forms WHERE form_id = ? LIMIT 1",
        [formId]
      );
      if (!forms.length || forms[0].status !== "active") {
        return fail(res, "Form not found or inactive", 404);
      }

      const form = forms[0];
      const now = Math.floor(Date.now() / 1000);

      await Promise.all([
        query(
          "INSERT INTO form_submission (form_id, owner_id, data, date, `view`) VALUES (?,?,?,?,0)",
          [formId, form.owner_id, JSON.stringify(data), String(now)]
        ),
        query("UPDATE forms SET last_active = ? WHERE form_id = ?", [
          String(now),
          formId,
        ]),
      ]);

      // Email notification (async, non-blocking)
      notifyOwnerOfSubmission(form, data).catch((e) =>
        console.error("[notify]", e.message)
      );

      ok(res, {
        message:
          form.success_message ||
          "Your form has been submitted successfully.",
        redirect: form.redirect_url || null,
      });
    } catch (err) {
      next(err);
    }
  }
);

async function notifyOwnerOfSubmission(form, submissionData) {
  const owners = await query(
    `SELECT email, fullname, COALESCE(email_notifications, 1) AS email_notifications
     FROM \`users\`
     WHERE \`public_key\` = ? AND \`status\` = 'active'
     LIMIT 1`,
    [form.owner_id]
  );
  if (!owners.length) return;
  const owner = owners[0];
  if (!Number(owner.email_notifications)) return;
  await sendSubmissionNotification(owner, form, submissionData);
}


// Public form schema for embed renderer
app.get("/api/form/:form_id", async (req, res, next) => {
  try {
    const formId = String(req.params.form_id || "").replace(/[^a-zA-Z0-9]/g, "");
    if (!formId) return fail(res, "Invalid form id");
    const rows = await query(
      "SELECT form_id, form_label, success_message, redirect_url, status, fields FROM forms WHERE form_id = ? LIMIT 1",
      [formId]
    );
    if (!rows.length || rows[0].status !== "active") {
      return fail(res, "Form not found or inactive", 404);
    }
    const form = rows[0];
    const fields = parseFormFields(form);
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Cache-Control": "public, max-age=60",
    });
    ok(res, {
      form_id: form.form_id,
      form_label: form.form_label,
      success_message: form.success_message,
      redirect_url: form.redirect_url || null,
      fields,
      submit_label: "Submit",
    });
  } catch (err) {
    // Column may not exist yet
    if (err && (err.code === "ER_BAD_FIELD_ERROR" || String(err.message).includes("fields"))) {
      try {
        const formId = String(req.params.form_id || "").replace(/[^a-zA-Z0-9]/g, "");
        const rows = await query(
          "SELECT form_id, form_label, success_message, redirect_url, status FROM forms WHERE form_id = ? LIMIT 1",
          [formId]
        );
        if (!rows.length || rows[0].status !== "active") {
          return fail(res, "Form not found or inactive", 404);
        }
        res.set({
          "Access-Control-Allow-Origin": "*",
          "Cross-Origin-Resource-Policy": "cross-origin",
        });
        return ok(res, {
          form_id: rows[0].form_id,
          form_label: rows[0].form_label,
          success_message: rows[0].success_message,
          redirect_url: rows[0].redirect_url || null,
          fields: [],
          submit_label: "Submit",
        });
      } catch (e2) {
        return next(e2);
      }
    }
    next(err);
  }
});

// Hosted shareable form page
app.get("/f/:form_id", async (req, res, next) => {
  try {
    const formId = String(req.params.form_id || "").replace(/[^a-zA-Z0-9]/g, "");
    if (!formId) return res.status(404).type("text").end("Not found");
    let rows;
    try {
      rows = await query(
        "SELECT form_id, form_label, status FROM forms WHERE form_id = ? LIMIT 1",
        [formId]
      );
    } catch (e) {
      rows = await query(
        "SELECT form_id, form_label, status FROM forms WHERE form_id = ? LIMIT 1",
        [formId]
      );
    }
    if (!rows.length || rows[0].status !== "active") {
      return res.status(404).type("html").end(
        "<!DOCTYPE html><html><body style='font-family:system-ui;padding:2rem'><h1>Form not found</h1><p>This form is inactive or does not exist.</p></body></html>"
      );
    }
    const html = ojs.get("web/form-public.html", {
      form_id: escapeHtml(rows[0].form_id),
      form_label: escapeHtml(rows[0].form_label || "Form"),
    });
    sendHtml(res, html);
  } catch (err) {
    next(err);
  }
});

// Public marketing & legal pages
app.get("/docs", (_req, res) => {
  sendHtml(res, ojs.get("web/docs.html"));
});
app.get("/docs/api-reference", (_req, res) => {
  res.redirect(301, "/docs");
});
app.get("/docs/quickstart", (_req, res) => {
  res.redirect(301, "/docs");
});
app.get("/privacy-policy", (_req, res) => {
  sendHtml(res, ojs.get("web/privacy-policy.html"));
});
app.get("/terms-of-service", (_req, res) => {
  sendHtml(res, ojs.get("web/terms-of-service.html"));
});

// ── Errors ─────────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  console.error("[error]", err);
  if (res.headersSent) return;
  json(res, 500, {
    status: false,
    data: { message: "Internal server error" },
  });
});

app.use((_req, res) => {
  res.status(404).type("text").end("Not found");
});

// ── Start ──────────────────────────────────────────────────────────
const server = app.listen(PORT, () => {
  console.log(`TechService Form listening on ${BASE_URL} (port ${PORT})`);
  if (!isMailConfigured()) {
    console.log(
      "[mail] SMTP not configured — emails will be logged only. Set SMTP_HOST, SMTP_USER, SMTP_PASS, MAIL_FROM."
    );
  }
});

async function shutdown(signal) {
  console.log(`${signal} received, shutting down…`);
  server.close(async () => {
    try {
      await closePool();
    } catch (e) {
      console.error(e);
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
