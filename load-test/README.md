# LUMORA Load Test

Independent Cloudflare Pages dashboard for safe diagnostics plus a real k6 virtual-user test script.

## What the dashboard checks

- Live website and backend health.
- Published movie catalogue and a small sample of poster URLs.
- OK.ru embed URL HTTP reachability (not actual video playback).
- Ad settings endpoint, whether a Smartlink is configured, and enabled placements.

Ad checks never click/open the Smartlink. They do not create artificial ad impressions. Popup-open telemetry is not a billable impression; iframe load is not proof of decoded video.

## Actual load test

The browser dashboard is not a 10,000-user generator. Use the k6 script at `/k6/lumora.js` from a dedicated, adequately sized load generator or distributed k6 service.

Install k6, download `lumora.js`, then start with 100 VUs:

```bash
k6 run -e MAX_VUS=100 lumora.js
```

The script uses a staged ramp, checks homepage, catalogue, sample poster and periodically checks backend health. It checks ad configuration once during setup but never clicks ads.

For higher targets (500, 1,000, 2,500, 5,000, 10,000), only after explicit approval of a controlled production test window:

```bash
k6 run -e MAX_VUS=1000 -e ALLOW_PRODUCTION_STRESS=true lumora.js
```

Replace 1000 with the desired target. The script intentionally refuses targets above 100 unless `ALLOW_PRODUCTION_STRESS=true` is supplied. This is a safety interlock, not a recommendation to stress the free Render service. A single laptop/browser is not an appropriate generator for 10,000 VUs; use a distributed generator and confirm its capacity.

## Important limitations

- A successful HTTP response does not mean the OK.ru video played.
- Ad settings being present does not mean an ad network served an ad or recorded an impression. Real ad quality/revenue validation requires the ad provider's reporting dashboard and policy-compliant real traffic.
- Do not use this test to generate fake ad clicks/impressions or to load-test third-party ad networks.
- Do not run high-volume tests against production until the owner approves the time window and the hosting plan can handle it.
