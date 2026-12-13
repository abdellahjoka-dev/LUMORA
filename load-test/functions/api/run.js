const SITE = "https://lumora-77l.pages.dev";
const API = "https://lumora-q55u.onrender.com";
const now = () => Date.now();
async function probe(name, url, opts = {}) {
  const start = now();
  try {
    const response = await fetch(url, { method: opts.method || "GET", headers: opts.headers || {}, redirect: "follow", signal: AbortSignal.timeout(18000) });
    const ms = now() - start;
    let detail = response.statusText || "HTTP response";
    if (opts.json) {
      try { const data = await response.clone().json(); detail = opts.describe ? opts.describe(data) : "JSON response"; }
      catch { detail = "Response was not valid JSON"; }
    }
    return { name, ok: response.ok && (!opts.validate || await opts.validate(response)), status: response.status, ms, detail };
  } catch (e) { return { name, ok: false, status: 0, ms: now() - start, detail: String(e.message || e).slice(0, 160) }; }
}
export async function onRequestGet() {
  return Response.json({ ok: true, service: "LUMORA real load test", target: SITE, backend: API, limits: { rounds: 5, concurrency: 3 }, loadTestScript: "/k6/lumora.js" });
}
export async function onRequestPost({ request }) {
  let input = {};
  try { input = await request.json(); } catch {}
  const rounds = Math.min(5, Math.max(1, Number(input.rounds) || 3));
  const concurrency = Math.min(3, Math.max(1, Number(input.concurrency) || 2));
  const started = now();
  const checks = [];
  checks.push(await probe("Main website", SITE));
  checks.push(await probe("Backend health", API + "/api/health", { json: true, describe: d => d.ok ? "Database connection healthy" : "Health check returned unhealthy", validate: async r => { const d = await r.clone().json(); return d.ok === true; } }));
  const cat = await probe("Live movie catalogue", API + "/api/movies", { json: true, describe: d => Array.isArray(d) ? d.length + " published movie(s)" : "Unexpected catalogue format", validate: async r => Array.isArray(await r.clone().json()) });
  checks.push(cat);
  let movies = [];
  if (cat.ok) {
    try { movies = await (await fetch(API + "/api/movies", { signal: AbortSignal.timeout(15000) })).json(); } catch {}
  }
  const sampled = Array.isArray(movies) ? movies.slice(0, 5) : [];
  let ads = { ok: false, configured: false, activePlacements: [] };
  const adCheck = await probe("Ad settings endpoint", API + "/api/ad-settings", { json: true, describe: () => "Ad configuration endpoint responded", validate: async response => response.ok });
  checks.push(adCheck);
  if (adCheck.ok) {
    try {
      const cfg = await (await fetch(API + "/api/ad-settings", { signal: AbortSignal.timeout(10000) })).json();
      ads = { ok: true, configured: !!cfg.url, activePlacements: [cfg.detail && "Detail click", cfg.cardWatch && "Card Watch", cfg.modalWatch && "Detail Watch"].filter(Boolean) };
    } catch {}
  }
  for (const m of sampled) {
    if (m.poster) checks.push(await probe("Poster · " + String(m.title).slice(0, 35), m.poster));
    if (m.embed && /^https:\/\/(www\.)?ok\.ru\/videoembed\/[0-9]+/.test(m.embed)) {
      checks.push(await probe("OK.ru embed · " + String(m.title).slice(0, 30), m.embed, { method: "GET", headers: { Range: "bytes=0-0" } }));
    } else checks.push({ name: "Embed URL · " + String(m.title).slice(0, 30), ok: false, status: 0, ms: 0, detail: "Missing or unexpected embed URL" });
  }
  const jobs = Array.from({ length: rounds }, (_, i) => i + 1);
  const results = [];
  for (let i = 0; i < jobs.length; i += concurrency) {
    const batch = jobs.slice(i, i + concurrency);
    const done = await Promise.all(batch.map(n => probe("Catalogue load #" + n, API + "/api/movies", { json: true, describe: d => Array.isArray(d) ? d.length + " movie(s)" : "Invalid JSON", validate: async r => Array.isArray(await r.clone().json()) })));
    results.push(...done);
  }
  checks.push(...results);
  const times = checks.map(x => x.ms).filter(Number.isFinite);
  const failed = checks.filter(x => !x.ok).length;
  return Response.json({
    ok: failed === 0,
    movies: sampled.map(m => ({ id: m.id, title: m.title, poster: m.poster, embed: m.embed })),
    ads,
    checks,
    summary: {
      total: checks.length, failed, website: checks.find(x => x.name === "Main website")?.ok ? "UP" : "DOWN",
      api: checks.find(x => x.name === "Backend health")?.ok ? "UP" : "DOWN",
      movies: Array.isArray(movies) ? movies.length : 0,
      avgMs: times.length ? Math.round(times.reduce((a,b)=>a+b,0)/times.length) : 0,
      durationMs: now() - started
    }
  }, { headers: { "Cache-Control": "no-store" } });
}