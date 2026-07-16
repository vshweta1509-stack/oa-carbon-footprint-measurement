// measure.js — OA carbon footprint measurement pipeline
// Loads each URL in urls.txt with Playwright, records bytes by resource type,
// checks green-hosting status via the Green Web Foundation, and estimates
// per-visit grams CO2e using CO2.js with the Sustainable Web Design Model.
//
// Usage:
//   node measure.js
//
// Outputs:
//   results.csv   (one row per URL, after taking the median across attempts)
//   results.json  (full nested data including per-attempt breakdown)
//
// Production script used to collect the study's data: a stratified sample
// of 100 OA infrastructure URLs plus 15 paywalled comparators. See README.md
// for the full file list and validity criteria.

import { chromium } from 'playwright';
import { co2 } from '@tgwf/co2';
import { check } from '@tgwf/co2/hosting';
import { createObjectCsvWriter } from 'csv-writer';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ----------------------------- Configuration -----------------------------

const ATTEMPTS_PER_URL = 3;          // measure each site this many times, then take median
const NAVIGATION_TIMEOUT_MS = 90000; // 90s per page-load attempt (was 45s — too short for heavy sites)
const POLITE_DELAY_MS = 2000;        // wait between sites (be a good citizen)
const USER_AGENT = 'Mozilla/5.0 (compatible; OA-Carbon-Research-Pilot/0.1; +https://example.org/research)';

// SWDM v4 is the recommended model. We declare it explicitly so this script
// doesn't break when CO2.js v0.18 changes the default.
const swdV4 = new co2({ model: 'swd', version: 4 });
const swdV3 = new co2({ model: 'swd', version: 3 }); // for sensitivity comparison

// ----------------------------- URL loading ------------------------------

async function loadUrlList(path) {
  const raw = await readFile(path, 'utf-8');
  const items = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [category, url] = trimmed.split(',').map(s => s.trim());
    if (!category || !url) continue;
    items.push({ category, url });
  }
  return items;
}

// ------------------- Green Web Foundation hosting check ------------------

async function checkGreenHost(domain) {
  try {
    // hosting.check accepts a domain or a list of domains and returns
    // either a boolean (single-domain mode) or an array. We use single-domain.
    const result = await check(domain);
    return { ok: true, isGreen: Boolean(result), provider: null };
  } catch (err) {
    return { ok: false, isGreen: false, provider: null, error: err.message };
  }
}

function domainOf(url) {
  try { return new URL(url).hostname; }
  catch { return null; }
}

// ----------------------------- Page measurement --------------------------

const RESOURCE_TYPE_MAP = {
  document: 'html',
  stylesheet: 'css',
  script: 'js',
  image: 'image',
  font: 'font',
  media: 'video',
  xhr: 'other',
  fetch: 'other',
  websocket: 'other',
  manifest: 'other',
  texttrack: 'other',
  eventsource: 'other',
  other: 'other',
};

async function measureOnce(browser, url) {
  const context = await browser.newContext({
    userAgent: USER_AGENT,
    bypassCSP: true,
  });
  // Disable HTTP cache so every load is a "first visit"
  await context.route('**/*', (route) => route.continue());
  const page = await context.newPage();
  await context.clearCookies();

  const targetHost = domainOf(url);
  const buckets = { html: 0, css: 0, js: 0, image: 0, font: 0, video: 0, other: 0 };
  let total = 0;
  let thirdPartyRequests = 0;
  let firstPartyRequests = 0;

  page.on('response', async (response) => {
    try {
      const reqUrl = response.url();
      const host = domainOf(reqUrl);
      if (host && targetHost && host !== targetHost && !host.endsWith('.' + targetHost)) {
        thirdPartyRequests += 1;
      } else {
        firstPartyRequests += 1;
      }
      // Prefer the actual body byte count; fall back to Content-Length header
      let size = 0;
      try {
        const body = await response.body();
        size = body?.length ?? 0;
      } catch {
        const cl = response.headers()['content-length'];
        size = cl ? parseInt(cl, 10) : 0;
      }
      if (!Number.isFinite(size) || size < 0) size = 0;
      total += size;
      const rt = response.request().resourceType();
      const bucket = RESOURCE_TYPE_MAP[rt] || 'other';
      buckets[bucket] = (buckets[bucket] || 0) + size;
    } catch (_) {
      // Ignore per-response failures (e.g., aborted requests)
    }
  });

  let error = null;
  try {
    // First try: wait for full load. If that times out, we still got most bytes.
    // Switching from 'networkidle' to 'load' fixes sites with always-on analytics
    // (which never let networkidle fire).
    await page.goto(url, { waitUntil: 'load', timeout: NAVIGATION_TIMEOUT_MS });
    // Give late-loading resources a moment to arrive, but don't block forever.
    await page.waitForTimeout(2000);
  } catch (err) {
    error = err.message;
  }

  await context.close();

  return {
    url,
    bytes_total: total,
    buckets,
    first_party_requests: firstPartyRequests,
    third_party_requests: thirdPartyRequests,
    error,
  };
}

// ------------------------- Median across attempts ------------------------

function median(arr) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function summarise(attempts) {
  const successful = attempts.filter(a => a.error === null && a.bytes_total > 0);
  if (successful.length === 0) {
    return { ok: false, attempts };
  }
  // Take the attempt closest to the median total bytes — preserves a real per-bucket breakdown
  const totals = successful.map(a => a.bytes_total);
  const med = median(totals);
  const chosen = successful.reduce((best, cur) =>
    Math.abs(cur.bytes_total - med) < Math.abs(best.bytes_total - med) ? cur : best
  , successful[0]);
  return { ok: true, chosen, all_totals: totals, median_total: med };
}

// ---------------------------- CO2 estimation -----------------------------

function estimate(bytes, isGreen) {
  // SWDM v4 (primary)
  const v4 = swdV4.perVisitTrace(bytes, isGreen);
  // SWDM v3 (sensitivity)
  const v3 = swdV3.perVisitTrace(bytes, isGreen);
  return {
    g_co2e_v4: v4.co2,
    g_co2e_v3: v3.co2,
    rating_v4: v4.variables?.rating ?? null,
    v4_full: v4,
  };
}

// --------------------------------- Main ---------------------------------

async function main() {
  const items = await loadUrlList(join(__dirname, 'urls.txt'));
  if (!items.length) {
    console.error('No URLs found in urls.txt');
    process.exit(1);
  }

  console.log(`Pilot: measuring ${items.length} sites, ${ATTEMPTS_PER_URL} attempts each`);
  console.log('---');

  const browser = await chromium.launch({ headless: true });
  const records = [];

  for (let i = 0; i < items.length; i++) {
    const { category, url } = items[i];
    const host = domainOf(url);
    process.stdout.write(`[${i + 1}/${items.length}] ${category} ${url}\n`);

    const attempts = [];
    for (let a = 0; a < ATTEMPTS_PER_URL; a++) {
      try {
        const r = await measureOnce(browser, url);
        attempts.push(r);
      } catch (err) {
        attempts.push({ url, bytes_total: 0, buckets: {}, third_party_requests: 0, error: err.message });
      }
    }

    const summary = summarise(attempts);
    const greenCheck = await checkGreenHost(host);

    let estimation = null;
    if (summary.ok) {
      estimation = estimate(summary.chosen.bytes_total, greenCheck.isGreen);
    }

    const record = {
      category,
      url,
      host,
      timestamp_utc: new Date().toISOString(),
      n_successful_attempts: summary.ok ? summary.all_totals.length : 0,
      bytes_total_median: summary.ok ? summary.median_total : null,
      bytes_total_chosen: summary.ok ? summary.chosen.bytes_total : null,
      bytes_html: summary.ok ? (summary.chosen.buckets.html || 0) : null,
      bytes_css: summary.ok ? (summary.chosen.buckets.css || 0) : null,
      bytes_js: summary.ok ? (summary.chosen.buckets.js || 0) : null,
      bytes_image: summary.ok ? (summary.chosen.buckets.image || 0) : null,
      bytes_font: summary.ok ? (summary.chosen.buckets.font || 0) : null,
      bytes_video: summary.ok ? (summary.chosen.buckets.video || 0) : null,
      bytes_other: summary.ok ? (summary.chosen.buckets.other || 0) : null,
      third_party_requests: summary.ok ? summary.chosen.third_party_requests : null,
      is_green_host: greenCheck.ok ? greenCheck.isGreen : null,
      green_check_error: greenCheck.error || null,
      g_co2e_per_visit_v4: estimation?.g_co2e_v4 ?? null,
      g_co2e_per_visit_v3: estimation?.g_co2e_v3 ?? null,
      swd_rating_v4: estimation?.rating_v4 ?? null,
      first_attempt_error: attempts[0]?.error ?? null,
    };

    if (summary.ok) {
      const kb = Math.round(record.bytes_total_chosen / 1024);
      const v4 = record.g_co2e_per_visit_v4?.toFixed(3);
      let green;
      if (record.is_green_host === true) green = '🟢 green';
      else if (record.is_green_host === false) green = '⚫ grey';
      else green = '❓ unknown';
      console.log(`     ${kb} KB → ${v4} g CO2e/visit (v4) | ${green}`);
    } else {
      console.log(`     ✗ failed: ${record.first_attempt_error}`);
    }

    records.push(record);
    if (i < items.length - 1) await new Promise(r => setTimeout(r, POLITE_DELAY_MS));
  }

  await browser.close();

  // Write JSON (full data)
  await writeFile(join(__dirname, 'results.json'), JSON.stringify(records, null, 2));

  // Write CSV (flat table for analysis)
  const csv = createObjectCsvWriter({
    path: join(__dirname, 'results.csv'),
    header: Object.keys(records[0]).map(id => ({ id, title: id })),
  });
  await csv.writeRecords(records);

  // Print a small summary
  console.log('---');
  const ok = records.filter(r => r.bytes_total_chosen !== null);
  console.log(`Successfully measured: ${ok.length} / ${records.length}`);
  if (ok.length) {
    const meanKb = ok.reduce((s, r) => s + r.bytes_total_chosen, 0) / ok.length / 1024;
    const meanCo2 = ok.reduce((s, r) => s + r.g_co2e_per_visit_v4, 0) / ok.length;
    const greenCount = ok.filter(r => r.is_green_host === true).length;
    console.log(`Mean page weight: ${meanKb.toFixed(0)} KB`);
    console.log(`Mean per-visit emissions (SWDM v4): ${meanCo2.toFixed(3)} g CO2e`);
    console.log(`Green-hosted: ${greenCount} / ${ok.length}`);
  }
  console.log('Wrote results.csv and results.json');
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
