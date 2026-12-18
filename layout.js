import fs from "fs";
import { escapeHtml as h } from "./func.js";

const NAV = [["/dashboard", "Overview", "home"], ["/submissions", "Submissions", "list-alt"], ["/forms", "My Forms", "file-code"], ["/webhooks", "Webhooks", "bolt"], ["/settings", "Settings", "cogs"]];

export function page(req, active, title, body, script) {
  const header = fs.readFileSync("web/header.html", "utf8").replace("<var>user</var>", () => h(req.user.fullname));
  const nav = NAV.map(([u, t, i]) => `<li${u === active ? ' class="active"' : ""}><a href="${u}"><i class="fas fa-${i}"></i> ${t}</a></li>`).join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>${title} | TechService Form</title><link rel="icon" href="/assets/images/favicon.png">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/css/theme.css?v=1"><link rel="stylesheet" href="/assets/css/styles.css?v=1">
<link rel="stylesheet" href="/assets/css/app.css"></head><body>${header}<main id="main-content"><div class="dashboard-wrapper">
<nav id="app-navbar"><ul>${nav}</ul></nav><section class="app">${body}</section></div></main>
<script src="/assets/js/main.js"></script>${script ? `<script src="/assets/js/${script}"></script>` : ""}</body></html>`;
}
