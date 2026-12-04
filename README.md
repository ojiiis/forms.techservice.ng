# FormFlow API (`forms.techservice.ng`)

Collect website form submissions without building your own backend.

## What changed in v2.1

### Email services (Nodemailer)
- **Forgot password** — request reset link by email, set a new password via `/reset-password`.
- **Submission notifications** — optional email when a form receives data (toggle in Settings).
- **Welcome email** on signup (when SMTP is configured).
- SMTP is optional in development: without `SMTP_HOST`, messages are logged and skipped.

### Profile / Settings
- New **Settings** page (`/settings`): update full name, toggle email notifications, change password.
- Users table fields: `email_notifications`, `reset_token`, `reset_token_expires`.

### Critical fixes from v2.0
- Removed global `user_id` race condition — auth uses per-request `req.user`.
- Password hashing with bcrypt; one-time upgrade path for legacy plaintext passwords on login.
- Secure session cookies: `HttpOnly`, `SameSite=Lax`, `Secure` in production.
- Auth middleware on all dashboard routes.
- Rate limiting on auth, forgot-password, and public submit endpoints.
- Helmet, structured JSON errors, graceful shutdown.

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
| `MAIL_FROM` | `FormFlow <noreply@yourdomain.com>` |

`GET /health` includes `"mail": true|false` so you can confirm SMTP is loaded.

## Embed a form

1. Create a form in the dashboard (`/new`).
2. Add the script (replace `FORM_ID`):

```html
<script src="https://forms.techservice.ng/script/FORM_ID"></script>
<form tech-service-form>
  <input name="name" required>
  <input name="email" type="email" required>
  <button type="submit">Send</button>
</form>
```

Or POST JSON directly to `/api/push_form/FORM_ID`.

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
- Never expose `public_key` as a secret for write access; form ids are the public submit identifiers.
- Put TLS termination in front of Node (nginx, Caddy, Cloudflare).
- Set `COOKIE_SECURE=true` and `NODE_ENV=production` in production.
- Reset tokens expire after 1 hour and are single-use.

## License
ISC
