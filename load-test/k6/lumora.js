import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

// LUMORA staged load test. Default is intentionally limited to 100 VUs.
// For production stress tests, obtain permission and use a distributed generator.
const maxVUs = Math.max(1, Number(__ENV.MAX_VUS || 100));
const baseSite = (__ENV.SITE_URL || 'https://lumora-77l.pages.dev').replace(/\/$/, '');
const baseApi = (__ENV.API_URL || 'https://lumora-q55u.onrender.com').replace(/\/$/, '');
const productionAllowed = __ENV.ALLOW_PRODUCTION_STRESS === 'true';
const errors = new Rate('lumora_http_errors');
const catalogueLatency = new Trend('lumora_catalogue_ms', true);
const healthLatency = new Trend('lumora_health_ms', true);
const adSettingsLatency = new Trend('lumora_ad_settings_ms', true);
const adConfigErrors = new Rate('lumora_ad_config_errors');

if (maxVUs > 100 && !productionAllowed) {
  throw new Error('Safety stop: set ALLOW_PRODUCTION_STRESS=true only after approving a controlled production test window.');
}

const stages = maxVUs <= 100
  ? [{ duration: '30s', target: Math.min(maxVUs, 25) }, { duration: '1m', target: maxVUs }, { duration: '30s', target: 0 }]
  : [
      { duration: '1m', target: Math.round(maxVUs * 0.1) },
      { duration: '2m', target: Math.round(maxVUs * 0.25) },
      { duration: '2m', target: Math.round(maxVUs * 0.5) },
      { duration: '2m', target: maxVUs },
      { duration: '1m', target: 0 },
    ];

export const options = {
  scenarios: { lumora_visitors: { executor: 'ramping-vus', startVUs: 0, stages, gracefulRampDown: '30s' } },
  thresholds: {
    http_req_failed: ['rate<0.02'],
    http_req_duration: ['p(95)<3000'],
    lumora_http_errors: ['rate<0.02'],
    lumora_ad_config_errors: ['rate<0.02'],
    lumora_catalogue_ms: ['p(95)<3000'],
  },
};

export function setup() {
  const ad = http.get(baseApi + '/api/ad-settings', { tags: { test_type: 'ad_config' }, timeout: '15s' });
  adSettingsLatency.add(ad.timings.duration);
  let parsed = null;
  try { if (ad.status === 200) parsed = ad.json(); } catch (_) {}
  const smartlinkConfigured = !!(parsed && typeof parsed.url === 'string' && parsed.url.trim());
  let smartlinkHttps = false;
  let smartlinkHost = null;
  if (smartlinkConfigured) {
    try {
      const u = new URL(parsed.url);
      smartlinkHttps = u.protocol === 'https:';
      smartlinkHost = u.hostname;
    } catch (_) {}
  }
  const placements = {
    detail: !!(parsed && parsed.detail),
    cardWatch: !!(parsed && parsed.cardWatch),
    modalWatch: !!(parsed && parsed.modalWatch),
  };
  const activePlacements = Object.keys(placements).filter(k => placements[k]);
  const checksOK = {
    endpoint: ad.status === 200,
    json: !!parsed && (ad.headers['Content-Type'] || '').includes('application/json'),
    smartlink: smartlinkConfigured,
    https: smartlinkHttps,
    placement: activePlacements.length > 0,
  };
  const configValid = Object.values(checksOK).every(Boolean);
  adConfigErrors.add(!configValid);
  check(ad, {
    'ad settings endpoint responds': () => checksOK.endpoint,
    'ad settings returns JSON': () => checksOK.json,
    'Adsterra Smartlink is configured': () => checksOK.smartlink,
    'Smartlink uses HTTPS': () => checksOK.https,
    'at least one ad placement is enabled': () => checksOK.placement,
  });
  console.log('Ad integration diagnostics: ' + JSON.stringify({
    configValid, smartlinkConfigured, smartlinkHttps, smartlinkHost, activePlacements
  }));
  // Do not request/click Smartlink URLs: synthetic ad traffic can violate network rules.
  return {
    adSettingsStatus: ad.status,
    adDiagnostics: { configValid, smartlinkConfigured, smartlinkHttps, smartlinkHost, placements, activePlacements, checks: checksOK }
  };
}

export default function () {
  const home = http.get(baseSite + '/', { tags: { test_type: 'site' }, timeout: '20s' });
  check(home, { 'homepage HTTP 200': r => r.status === 200 });
  errors.add(home.status < 200 || home.status >= 400);

  const catalogue = http.get(baseApi + '/api/movies', { tags: { test_type: 'catalogue' }, timeout: '25s' });
  const catalogueOK = check(catalogue, {
    'catalogue HTTP 200': r => r.status === 200,
    'catalogue returns JSON array': r => {
      try { return Array.isArray(r.json()); } catch (_) { return false; }
    },
  });
  catalogueLatency.add(catalogue.timings.duration);
  errors.add(!catalogueOK || catalogue.status >= 400);

  if (catalogue.status === 200) {
    try {
      const movies = catalogue.json();
      if (movies.length && movies[0].poster) {
        const poster = http.get(movies[0].poster, { tags: { test_type: 'poster' }, timeout: '20s' });
        check(poster, { 'sample movie poster responds': r => r.status >= 200 && r.status < 400 });
        errors.add(poster.status >= 400 || poster.status === 0);
      }
    } catch (_) {
      errors.add(true);
    }
  }

  // Health is sampled every 10 iterations to avoid multiplying database probes unnecessarily.
  if (__ITER % 10 === 0) {
    const health = http.get(baseApi + '/api/health', { tags: { test_type: 'health' }, timeout: '20s' });
    check(health, { 'backend health HTTP 200': r => r.status === 200 });
    healthLatency.add(health.timings.duration);
    errors.add(health.status < 200 || health.status >= 400);
  }
  sleep(1);
}

export function handleSummary(data) {
  return {
    'lumora-load-summary.json': JSON.stringify({
      test: 'LUMORA staged virtual-user load test',
      runId: __ENV.GITHUB_RUN_ID || null,
      generatedAt: new Date().toISOString(),
      maxVUs,
      site: baseSite,
      api: baseApi,
      adSettingsHttpStatus: data.setup_data && data.setup_data.adSettingsStatus,
      note: 'Ad settings were checked without clicking ads. HTTP/iframe checks do not prove ad impressions or video playback.',
      metrics: data.metrics,
    }, null, 2),
  };
}
