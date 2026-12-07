# LUMORA

Independent mobile-first movie catalogue. This repository is separate from JOKSTREAM.

## Architecture
- Node.js + Express app hosted on Render.
- PostgreSQL database for movie metadata.
- Public visitors can read published movies only.
- Admin CRUD endpoints require an HttpOnly signed session cookie.
- Admin password and session secret are server environment variables.
- OK.ru embeds are loaded directly by the visitor's browser; video bytes do not pass through Render.
- Poster art is referenced by HTTPS URL in this initial version.

## Required Render environment variables
- `DATABASE_URL`: PostgreSQL connection string.
- `ADMIN_PASSWORD`: private admin password; set in Render dashboard only.
- `SESSION_SECRET`: a long random secret; Render Blueprint can generate it.
- `NODE_ENV=production`.

## Deploy
Use the included `render.yaml` Blueprint, or create a Node Web Service:
- Build: `npm install`
- Start: `npm start`
- Health check: `/api/health`
- Region: Frankfurt

A PostgreSQL database must be provisioned and its internal connection URL assigned as `DATABASE_URL`. Do not reuse any database belonging to JOKSTREAM.

## Admin
The admin entry is the small ✦ button in the header. Configure `ADMIN_PASSWORD` in Render environment variables. Admin can create, edit and delete movies.

Only HTTPS image URLs and official OK.ru `/videoembed/` URLs are accepted. Test each embed URL in the player after publishing.
