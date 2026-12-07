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
  if (!title || !poster || !embed) throw new Error("Title, poster URL and OK.ru embed URL are required");
  let p, e;
  try { p = new URL(poster); e = new URL(embed); } catch { throw new Error("Invalid URL"); }
  if (!["https:"].includes(p.protocol)) throw new Error("Poster must use HTTPS");
  if (!["https:"].includes(e.protocol) || !["ok.ru", "www.ok.ru", "odnoklassniki.ru", "www.odnoklassniki.ru"].includes(e.hostname) || !e.pathname.startsWith("/videoembed/")) {
    throw new Error("Only official OK.ru videoembed links are allowed");
  }
  return { title, description, poster: p.href, embed: e.href };
}
app.disable("x-powered-by");
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    fontSrc: ["'self'", "https://fonts.gstatic.com"], imgSrc: ["'self'", "data:", "https:"],
    frameSrc: ["https://ok.ru", "https://www.ok.ru", "https://odnoklassniki.ru", "https://www.odnoklassniki.ru"],
    connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"], upgradeInsecureRequests: []
  }}
}));
app.use(compression());
app.use(express.json({ limit: "30kb" }));
app.use(express.static("public", { extensions: ["html"], maxAge: "1h" }));
app.use("/api/admin", rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }));

async function initDb() {
  await pool.query(`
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
  `);
}
app.get("/api/health", async (_req, res) => {
  try { await pool.query("SELECT 1"); res.json({ ok: true, service: "LUMORA" }); }
  catch { res.status(503).json({ ok: false, service: "LUMORA" }); }
});
app.get("/api/movies", async (_req, res) => {
  try {
    const { rows } = await pool.query("SELECT id, title, description, poster, created_at FROM movies WHERE published = TRUE ORDER BY created_at DESC");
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
