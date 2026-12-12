# TechService Form (`forms.techservice.ng`)

Collect website form submissions without building your own backend.

**Product of [TechService.ng](https://techservice.ng/)**

## Embed (current API)

One shared script. Form IDs live on the form via the `tsf` attribute:

```html
<script src="https://forms.techservice.ng/script"></script>

<form tsf="YOUR_FORM_ID">
  <input name="name" required>
  <input name="email" type="email" required>
  <button type="submit">Send</button>
</form>
```

Or POST JSON to `/api/push_form/YOUR_FORM_ID`.

Full guide: https://forms.techservice.ng/docs

## What this service does

- Create form endpoints from a dashboard
- Shared embed script at `/script`; identify forms with `tsf="FORM_ID"`
- Store submissions and review them in the UI
- Optional email notifications on new submissions
- Signed outbound webhooks with retries, delivery logs and a test button
- Forgot-password flow and profile settings

## Requirements

- Node.js **20+**
- MySQL 8+ or MariaDB 10.5+

## Setup

```bash
cp .env.example .env
# edit DB_* , BASE_URL, COOKIE_SECURE, and SMTP_* for real email

mysql -u root -p < schema.sql
# or on existing DB:
# mysql -u root -p doksummz_form < migrate_email.sql

npm install
npm start
```

### SMTP notes

| Variable | Example |
|----------|---------|
| `SMTP_HOST` | `smtp.gmail.com` / `smtp.mailgun.org` / your provider |
| `SMTP_PORT` | `587` (STARTTLS) or `465` (`SMTP_SECURE=true`) |
| `SMTP_USER` / `SMTP_PASS` | Provider credentials |
| `MAIL_FROM` | `TechService Form <noreply@forms.techservice.ng>` |

`GET /health` includes `"mail": true|false` so you can confirm SMTP is loaded.

## Webhooks

Webhooks POST each new submission to any HTTPS endpoint (Zapier, Make, n8n, Slack, your own API).
Manage them in the dashboard under **Webhooks**; the public guide is at `/docs#webhooks`.

```bash
mysql -u root -p doksummz_form < migrate_webhooks.sql   # existing databases (also auto-applied on boot)
```

- Durable queue in `webhook_deliveries`; a worker inside the Node process sends and retries (6 attempts, exponential backoff).
- Signed with HMAC-SHA256 (`X-TSF-Signature: v1=…` over `timestamp.body`), per-webhook secret, rotatable.
- SSRF-safe: https only, private/loopback/link-local/metadata addresses blocked at connect time, redirects not followed.
- Auto-disabled after repeated failures (owner emailed); 410 Gone disables immediately.
- If you run several Node processes, they can all run the worker (deliveries are claimed atomically). Set `WEBHOOK_WORKER=false` on any process that should not send.

| Variable | Default | Purpose |
|----------|---------|---------|
| `WEBHOOK_TIMEOUT_MS` | `10000` | Per-attempt timeout |
| `WEBHOOK_MAX_FAILURES` | `10` | Consecutive exhausted deliveries before auto-disable |
| `WEBHOOK_WORKER` | `true` | `false` disables the delivery worker in this process |
| `WEBHOOK_ALLOW_HTTP` | `false` | Development only: allow `http://` endpoints |
| `WEBHOOK_ALLOW_PRIVATE` | `false` | Development only: allow localhost/private endpoints |

## Public pages

| Path | Description |
|------|-------------|
| `/` | Marketing home (SEO) |
| `/docs` | Documentation & API reference |
| `/privacy-policy` | Privacy Policy |
| `/terms-of-service` | Terms of Service |
| `/script` | Shared embed JavaScript (CORS-open) |
| `/auth` | Login / register |
| `/dashboard` | App overview (auth required) |

## Auth endpoints

| Method | Path | Notes |
|--------|------|--------|
| POST | `/signin` | Login |
| POST | `/signup` | Register |
| POST | `/forgot-password` | `{ email }` — always returns generic success |
| GET | `/reset-password?token=…` | Reset form |
| POST | `/reset-password` | `{ token, password, confirm }` |
| GET | `/settings` | Profile UI |
| POST | `/api/settings/profile` | `{ fullname }` |
| POST | `/api/settings/notifications` | `{ email_notifications: true\|false }` |
| POST | `/api/settings/password` | `{ current_password, new_password, confirm_password }` |

## API response shape

```json
{ "status": true, "data": { "message": "...", "redirect": "https://..." } }
```

Errors: `{ "status": false, "data": { "message": "..." } }`

## Security notes

- Form IDs (`tsf` values) are public submit identifiers, not admin secrets.
- Put TLS termination in front of Node (nginx, Caddy, Cloudflare).
- Set `COOKIE_SECURE=true` and `NODE_ENV=production` in production.
- Reset tokens expire after 1 hour and are single-use.
- `/script` and `/api/push_form/*` are intentionally cross-origin friendly.

## License

ISC
