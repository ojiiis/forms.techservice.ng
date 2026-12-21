/**
 * Shared page-traffic logger for TechService products.
 *
 * Usage (Express):
 *   import { createTrafficLogger } from './traffic-logger.mjs';
 *   const traffic = createTrafficLogger({ query: yourQueryFn, product: 'forms' });
 *   await traffic.ensureTable();
 *   app.use(traffic.middleware());
 *
 * `query` must be async (sql, params?) => rows  (promise-style).
 * Works with mysql2/promise pool.query wrappers and callback-promisified helpers.
 */
const SKIP_PREFIXES = [
  '/admin',
  '/api/',
  '/assets',
  '/public',
  '/.well-known',
  '/favicon',
  '/robots.txt',
  '/sitemap',
  '/health',
  '/script', // forms embed script
];

const SKIP_EXACT = new Set([
  '/favicon.ico',
  '/robots.txt',
  '/sitemap.xml',
  '/health',
  '/script',
]);

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf.length) return xf.split(',')[0].trim();
  return req.socket?.remoteAddress || req.ip || 'unknown';
}

function dateIntLagos(d = new Date()) {
  // YYYYMMDD in Africa/Lagos
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Lagos',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    // en-CA → YYYY-MM-DD
    const parts = fmt.format(d).replace(/-/g, '');
    return Number(parts);
  } catch {
    const t = new Date(d.getTime() + 60 * 60 * 1000);
    const y = t.getUTCFullYear();
    const m = String(t.getUTCMonth() + 1).padStart(2, '0');
    const day = String(t.getUTCDate()).padStart(2, '0');
    return Number(`${y}${m}${day}`);
  }
}

function shouldSkip(path) {
  const p = (path || '/').split('?')[0] || '/';
  if (SKIP_EXACT.has(p)) return true;
  for (const pre of SKIP_PREFIXES) {
    if (p === pre || p.startsWith(pre + '/') || (pre.endsWith('/') && p.startsWith(pre))) {
      return true;
    }
  }
  // static files
  if (/\.(css|js|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|mp4|webm|pdf)$/i.test(p)) {
    return true;
  }
  return false;
}

/**
 * @param {object} opts
 * @param {(sql: string, params?: any[]) => Promise<any>} opts.query
 * @param {string} [opts.product] label stored nowhere by default; for logs only
 * @param {string[]} [opts.extraSkipPrefixes]
 */
export function createTrafficLogger(opts) {
  const query = opts.query;
  if (typeof query !== 'function') {
    throw new Error('createTrafficLogger requires opts.query');
  }
  const product = opts.product || 'app';
  const extraSkip = opts.extraSkipPrefixes || [];
  let tableReady = false;

  async function ensureTable() {
    if (tableReady) return;
    await query(`
      CREATE TABLE IF NOT EXISTS traffic (
        id INT NOT NULL AUTO_INCREMENT,
        url VARCHAR(200) NOT NULL,
        url_referal VARCHAR(200) NOT NULL DEFAULT '',
        ip_addr VARCHAR(45) NOT NULL,
        user_agent TEXT NULL,
        date_time DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        date_int INT NOT NULL,
        date DATE NOT NULL,
        PRIMARY KEY (id),
        KEY idx_traffic_date_int (date_int),
        KEY idx_traffic_ip (ip_addr),
        KEY idx_traffic_date (date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    // older MySQL without DEFAULT (curdate()) on DATE — set via insert
    tableReady = true;
  }

  async function logHit(req) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return;
    const path = req.originalUrl || req.url || '/';
    const pathOnly = path.split('?')[0] || '/';
    if (shouldSkip(pathOnly)) return;
    for (const pre of extraSkip) {
      if (pathOnly === pre || pathOnly.startsWith(pre)) return;
    }
    try {
      await ensureTable();
      const ip = clientIp(req).slice(0, 45);
      const url = pathOnly.slice(0, 200) || '/';
      const ref = String(req.get?.('referer') || req.headers['referer'] || req.headers['referrer'] || '').slice(0, 200);
      const ua = String(req.get?.('user-agent') || req.headers['user-agent'] || '').slice(0, 500);
      const di = dateIntLagos();
      await query(
        `INSERT INTO traffic (url, url_referal, ip_addr, user_agent, date_int, date)
         VALUES (?, ?, ?, ?, ?, CURDATE())`,
        [url, ref, ip, ua, di]
      );
    } catch (err) {
      // never break the response
      if (process.env.TRAFFIC_LOG_DEBUG === '1') {
        console.error(`[traffic:${product}]`, err.message);
      }
    }
  }

  function middleware() {
    return function trafficMiddleware(req, res, next) {
      // fire-and-forget
      logHit(req).catch(() => {});
      next();
    };
  }

  return { ensureTable, logHit, middleware, product };
}

export default createTrafficLogger;
