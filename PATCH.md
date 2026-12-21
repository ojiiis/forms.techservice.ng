# Forms — enable traffic logging

## 1. Copy file

Put `traffic-logger.mjs` next to `index.js` (or in a `lib/` folder).

## 2. In `index.js`

Near the other imports:

```js
import { createTrafficLogger } from "./traffic-logger.mjs";
```

After `app.use(express.static(...))` (and after body parsers is fine):

```js
const traffic = createTrafficLogger({
  query,           // already imported from ./func.js
  product: "forms",
  extraSkipPrefixes: ["/script", "/api/"],
});
app.use(traffic.middleware());
// optional: warm the table on boot
traffic.ensureTable().catch((e) => console.warn("traffic table:", e.message));
```

## 3. Database

Uses the same DB as forms (`doksummz_form`). Table is auto-created.

```bash
# optional manual:
mysql -u ... doksummz_form < traffic.sql
```

## 4. Restart

```bash
touch tmp/restart.txt   # or pm2 restart forms
```
