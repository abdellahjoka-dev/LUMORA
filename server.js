const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const crypto = require("node:crypto");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;
if (!ADMIN_PASSWORD || !SESSION_SECRET || !DATABASE_URL) {
  console.error("Missing required env vars: ADMIN_PASSWORD, SESSION_SECRET, DATABASE_URL");
  process.exit(1);
}
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : undefined,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});
const cookieName = "lumora_admin";
const secureCookie = process.env.NODE_ENV === "production";
const sign = value => crypto.createHmac("sha256", SESSION_SECRET).update(value).digest("hex");
function validSession(req) {
  const raw = req.headers.cookie || "";
  const match = raw.split(";").map(v => v.trim()).find(v => v.startsWith(cookieName + "="));
  if (!match) return false;
  const token = decodeURIComponent(match.slice(cookieName.length + 1));
  const [expires, signature] = token.split(".");
  if (!expires || !signature || Number(expires) < Date.now()) return false;
  const expected = sign(expires);
  return signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}
function requireAdmin(req, res, next) {
  if (!validSession(req)) return res.status(401).json({ error: "Admin authentication required" });
  next();
}
function cleanMovie(body) {
  const title = String(body.title || "").trim().slice(0, 140);
  const description = String(body.description || "").trim().slice(0, 2500);
  const poster = String(body.poster || "").trim();
  const embed = String(body.embed || "").trim();
  if (!title || !poster || !embed) throw new Error("Title, poster image and OK.ru embed URL are required");
  let p, e;
  try { p = new URL(poster); e = new URL(embed); } catch { throw new Error("Invalid URL"); }
  if (![ "https:" ].includes(p.protocol)) throw new Error("Poster must use HTTPS");
  if (p.hostname !== "lumora-q55u.onrender.com" || !p.pathname.startsWith("/api/posters/")) throw new Error("Poster image must be uploaded to LUMORA");
  if (!["https:"].includes(e.protocol) || !["ok.ru", "www.ok.ru", "odnoklassniki.ru", "www.odnoklassniki.ru"].includes(e.hostname) || !e.pathname.startsWith("/videoembed/")) {
    throw new Error("Only official OK.ru videoembed links are allowed");
  }
  return { title, description, poster: p.href, embed: e.href };
}
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'", "https://sufae.com", "https://carwheelcn.com"], styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    fontSrc: ["'self'", "https://fonts.gstatic.com"], imgSrc: ["'self'", "data:", "https:"],
    frameSrc: ["https://ok.ru", "https://www.ok.ru", "https://odnoklassniki.ru", "https://www.odnoklassniki.ru", "https:"],
    connectSrc: ["'self'", "https://sufae.com", "https://carwheelcn.com"], objectSrc: ["'none'"], baseUri: ["'self'"], upgradeInsecureRequests: []
  }}
}));
app.use(compression());
app.use(express.json({ limit: "30kb" }));
app.use(express.static("public", { extensions: ["html"], maxAge: "1h" }));
app.use("/api/admin", rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }));

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lumora_telemetry (
      id BIGSERIAL PRIMARY KEY,
      event_type VARCHAR(48) NOT NULL,
      test_run_id VARCHAR(80),
      session_id VARCHAR(80),
      detail JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS lumora_telemetry_created_idx ON lumora_telemetry (created_at DESC);
    CREATE INDEX IF NOT EXISTS lumora_telemetry_event_idx ON lumora_telemetry (event_type, created_at DESC);
    CREATE TABLE IF NOT EXISTS movies (
      id BIGSERIAL PRIMARY KEY,
      title VARCHAR(140) NOT NULL,
      description VARCHAR(2500) NOT NULL DEFAULT '',
      poster TEXT NOT NULL,
      embed TEXT NOT NULL,
      published BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS movies_published_created_idx ON movies (published, created_at DESC);
    CREATE TABLE IF NOT EXISTS ad_settings (id INTEGER PRIMARY KEY CHECK (id=1), url TEXT NOT NULL DEFAULT '', show_detail BOOLEAN NOT NULL DEFAULT FALSE, show_card_watch BOOLEAN NOT NULL DEFAULT FALSE, show_modal_watch BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    INSERT INTO ad_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
    CREATE TABLE IF NOT EXISTS poster_images (
      id TEXT PRIMARY KEY,
      mime_type TEXT NOT NULL,
      image_data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}
const TELEMETRY_EVENTS = new Set(["page_view","catalogue_loaded","catalogue_failed","detail_opened","watch_clicked","ad_popup_opened","ad_popup_blocked","player_iframe_loaded","player_iframe_error"]);
app.post("/api/telemetry", rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false }), async (req,res) => {
  const eventType=String(req.body.eventType||"");
  if(!TELEMETRY_EVENTS.has(eventType)) return res.status(400).json({error:"Unsupported event"});
  const runId=String(req.body.testRunId||"").slice(0,80)||null;
  const sessionId=String(req.body.sessionId||"").slice(0,80)||null;
  const detail=req.body.detail && typeof req.body.detail==="object" ? JSON.stringify(req.body.detail).slice(0,2000) : "{}";
  try { await pool.query("INSERT INTO lumora_telemetry (event_type,test_run_id,session_id,detail) VALUES ($1,$2,$3,$4::jsonb)",[eventType,runId,sessionId,detail]); res.status(202).json({ok:true}); }
  catch(e){ console.error("Telemetry write failed",e.message); res.status(503).json({error:"Telemetry temporarily unavailable"}); }
});
app.get("/api/admin/analytics", requireAdmin, async (req,res) => {
  try {
    const hours=Math.min(168,Math.max(1,Number(req.query.hours)||24));
    const {rows}=await pool.query("SELECT event_type, COUNT(*)::int AS count, COUNT(DISTINCT session_id)::int AS sessions FROM lumora_telemetry WHERE created_at >= NOW() - ($1::int * INTERVAL '1 hour') GROUP BY event_type ORDER BY count DESC",[hours]);
    const failures=await pool.query("SELECT event_type, detail, created_at FROM lumora_telemetry WHERE created_at >= NOW() - ($1::int * INTERVAL '1 hour') AND event_type IN ('catalogue_failed','player_iframe_error','ad_popup_blocked') ORDER BY created_at DESC LIMIT 100",[hours]);
    res.json({hours,events:rows,failures:failures.rows});
  } catch(e){ console.error("Analytics read failed",e.message); res.status(503).json({error:"Analytics unavailable"}); }
});
app.get("/api/health", async (_req, res) => {
  try { await pool.query("SELECT 1"); res.json({ ok: true, service: "LUMORA" }); }
  catch { res.status(503).json({ ok: false, service: "LUMORA" }); }
});
app.get("/api/posters/:id", async (req, res) => {
  try {
    const { rows } = await pool.query("SELECT mime_type, image_data FROM poster_images WHERE id=$1", [req.params.id]);
    if (!rows[0]) return res.status(404).end();
    res.set({ "Content-Type": rows[0].mime_type, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" });
    res.send(rows[0].image_data);
  } catch { res.status(503).end(); }
});
app.get("/api/ad-settings", async (_req, res) => {
  try { const { rows } = await pool.query("SELECT url, show_detail, show_card_watch, show_modal_watch FROM ad_settings WHERE id=1"); const a=rows[0]||{}; res.json({url:a.url||"",detail:!!a.show_detail,cardWatch:!!a.show_card_watch,modalWatch:!!a.show_modal_watch}); } catch { res.status(503).json({error:"Ad settings unavailable"}); }
});
app.get("/api/movies", async (_req, res) => {
  try {
    const { rows } = await pool.query("SELECT id, title, description, poster, embed, created_at FROM movies WHERE published = TRUE ORDER BY created_at DESC");
    res.json(rows);
  } catch (e) { console.error(e); res.status(503).json({ error: "Movie catalogue temporarily unavailable" }); }
});
app.post("/api/admin/login", async (req, res) => {
  const supplied = String(req.body.password || "");
  const a = Buffer.from(supplied), b = Buffer.from(ADMIN_PASSWORD);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: "Incorrect access key" });
  const expires = String(Date.now() + 8 * 60 * 60 * 1000);
  const value = encodeURIComponent(expires + "." + sign(expires));
  res.setHeader("Set-Cookie", `${cookieName}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secureCookie ? "; Secure" : ""}`);
  res.json({ ok: true });
});
app.post("/api/admin/logout", requireAdmin, (_req, res) => {
  res.setHeader("Set-Cookie", `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureCookie ? "; Secure" : ""}`);
  res.json({ ok: true });
});
app.get("/api/admin/movies", requireAdmin, async (_req, res) => {
  const { rows } = await pool.query("SELECT * FROM movies ORDER BY created_at DESC");
  res.json(rows);
});
app.put("/api/admin/ad-settings", requireAdmin, async (req,res) => {
  try { const url=String(req.body.url||"").trim(); if(url){const u=new URL(url);if(u.protocol!=="https:")throw new Error("Smartlink must use HTTPS");} const detail=!!req.body.detail, cardWatch=!!req.body.cardWatch, modalWatch=!!req.body.modalWatch; await pool.query("UPDATE ad_settings SET url=$1, show_detail=$2, show_card_watch=$3, show_modal_watch=$4, updated_at=NOW() WHERE id=1",[url,detail,cardWatch,modalWatch]); res.json({ok:true}); } catch(e){res.status(400).json({error:e.message||"Invalid Smartlink"});}
});
app.post("/api/admin/posters", requireAdmin, express.raw({ type: ["image/jpeg", "image/png", "image/webp", "image/gif"], limit: "3mb" }), async (req, res) => {
  const mime = req.headers["content-type"];
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: "Choose a valid image file" });
  const signatures = {
    "image/jpeg": req.body.length >= 3 && req.body[0] === 0xff && req.body[1] === 0xd8 && req.body[2] === 0xff,
    "image/png": req.body.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
    "image/webp": req.body.length >= 12 && req.body.toString("ascii", 0, 4) === "RIFF" && req.body.toString("ascii", 8, 12) === "WEBP",
    "image/gif": ["GIF87a", "GIF89a"].includes(req.body.toString("ascii", 0, 6))
  };
  if (!signatures[mime]) return res.status(415).json({ error: "Unsupported or invalid image file" });
  try {
    const id = crypto.randomUUID();
    await pool.query("INSERT INTO poster_images (id, mime_type, image_data) VALUES ($1,$2,$3)", [id, mime, req.body]);
    res.status(201).json({ url: `https://${req.get("host")}/api/posters/${id}` });
  } catch (e) { console.error(e); res.status(503).json({ error: "Could not save poster image" }); }
});
app.post("/api/admin/movies", requireAdmin, async (req, res) => {
  try {
    const m = cleanMovie(req.body);
    const { rows } = await pool.query("INSERT INTO movies (title, description, poster, embed) VALUES ($1,$2,$3,$4) RETURNING *", [m.title,m.description,m.poster,m.embed]);
    res.status(201).json(rows[0]);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.put("/api/admin/movies/:id", requireAdmin, async (req, res) => {
  try {
    const m = cleanMovie(req.body);
    const { rows } = await pool.query("UPDATE movies SET title=$1, description=$2, poster=$3, embed=$4, updated_at=NOW() WHERE id=$5 RETURNING *", [m.title,m.description,m.poster,m.embed,req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: "Movie not found" });
    res.json(rows[0]);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete("/api/admin/movies/:id", requireAdmin, async (req, res) => {
  const result = await pool.query("DELETE FROM movies WHERE id=$1", [req.params.id]);
  if (!result.rowCount) return res.status(404).json({ error: "Movie not found" });
  res.json({ ok: true });
});
app.get("*", (_req, res) => res.sendFile(require("node:path").resolve("public/index.html")));
initDb().then(() => app.listen(PORT, () => console.log(`LUMORA listening on ${PORT}`))).catch(err => { console.error("Database initialization failed", err); process.exit(1); });
