# FormFlow API (`forms.techservice.ng`)

Collect website form submissions without building your own backend.

## What changed in v2 (production)

### Critical fixes
- **Removed global `user_id` race condition** — concurrent requests no longer share session state. Auth uses per-request `req.user`.
- **Password hashing** with bcrypt; one-time upgrade path for legacy plaintext passwords on login.
- **Secure session cookies**: `HttpOnly`, `SameSite=Lax`, `Secure` in production, explicit `Max-Age`.
- **Auth middleware** on all dashboard routes (redirect or 401).
- **`/api/push_form` no longer crashes** when the form id is unknown.
- **Awaited form creation INSERT** (was fire-and-forget).
- **Signup `fullname` field** wired correctly (client previously sent an undefined variable).
- **Client error messages** read `data.data.message` consistently.
- **XSS mitigation** when rendering submission keys/values.
- **Input limits** on body size, field count, and field length for submissions.
- **Rate limiting** on auth and public submit endpoints.
- **Helmet** security headers, structured JSON errors, graceful shutdown.
- **`forms.html` path** corrected under `web/`.
- **Duplicate `let data` bug** fixed in `main.js`.
- **Database indexes / unique constraints** for email, uid, public_key, form_id.

### Ops
- `.env.example` for configuration
- `GET /health` for load balancers
- `npm start` / `npm run dev` (Node `--watch`, no nodemon dependency)
- Connection pool via `mysql2/promise`
- Schema file: `schema.sql`

## Requirements
- Node.js **20+**
- MySQL 8+ or MariaDB 10.5+

## Setup

```bash
cp .env.example .env
# edit DB_* and BASE_URL, COOKIE_SECURE=true behind HTTPS

mysql -u root -p < schema.sql   # or import into existing DB and run ALTERs

npm install
npm start
```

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

## API response shape

```json
{ "status": true, "data": { "message": "...", "redirect": "https://..." } }
```

Errors: `{ "status": false, "data": { "message": "..." } }`

## Security notes
- Never expose `public_key` as a secret for write access; form ids are the public submit identifiers. Treat dashboard session cookies as the real secret.
- Put TLS termination in front of Node (nginx, Caddy, Cloudflare).
- Set `COOKIE_SECURE=true` and `NODE_ENV=production` in production.
- Consider CAPTCHA / Turnstile on high-abuse forms if needed.

## License
ISC
