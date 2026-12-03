#!/usr/bin/env node
// Builds docs/data/digest.json for DailyPulse.
// Fetches free RSS feeds + Open-Meteo weather + keyless market quotes, runs a 2-stage
// Claude pipeline (Stage 1: global coordinated ID selection with prefixed IDs; Stage 2:
// small-batch grounded summarization), validates coherence/dedupe, and writes digest.json.
// The browser never does any of this and never sees a key.
//
// Run:   ANTHROPIC_API_KEY=... node scripts/build-digest.mjs
// Check: node scripts/build-digest.mjs --selfcheck   (validates existing digest.json)

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import Parser from 'rss-parser';
import Anthropic from '@anthropic-ai/sdk';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, '..', 'docs', 'data', 'digest.json');

const MODEL = 'claude-haiku-4-5-20251001'; // cheap; this is a daily ranking/summary job
const PER_FEED_CAP = 25;                    // newest N per FEED (NOT per pool)

// St. Charles, MO — where the briefing is actually read. (The St. Louis *metro news*
// feed is separate; this is the weather point only.)
const LAT = 38.7881, LON = -90.4974, TZ = 'America/Chicago';
const PLACE = 'St. Charles, MO';

const TARGETS = {
  local: 5, stlouis: 3, world: 5, india: 5, immigration: 3, finance: 5, ai: 5,
};
const POOL_PREFIX = {
  local: 'L', stlouis: 'S', world: 'W', india: 'I', immigration: 'M', finance: 'F', ai: 'A',
};

const FEEDS = {
  // "Local" tab = US national news. Several feeds so one flaky source can't empty the pool.
  local: [
    'https://feeds.npr.org/1003/rss.xml',
    'https://www.pbs.org/newshour/feeds/rss/headlines',
    'https://thehill.com/news/feed/',
    'https://news.google.com/rss/headlines/section/topic/NATION?hl=en-US&gl=US&ceid=US:en',
  ],
  // St. Louis metro subsection shown under the USA tab.
  // Direct local station/public-radio RSS feeds keep the pool healthy even if Google News 503s.
  stlouis: [
    'https://www.ksdk.com/feeds/syndication/rss/news/local',
    'https://www.kmov.com/arc/outboundfeeds/rss/?outputType=xml',
    'https://fox2now.com/feed/',
    'https://www.stlpr.org/news.rss',
    'https://news.google.com/rss/search?q=%22St.+Louis%22+Missouri&hl=en-US&gl=US&ceid=US:en',
    'https://news.google.com/rss/search?q=%22St.+Louis%22+metro&hl=en-US&gl=US&ceid=US:en',
  ],
  world: [
    'https://feeds.bbci.co.uk/news/world/rss.xml',
    'https://www.theguardian.com/world/rss',
    'https://www.aljazeera.com/xml/rss/all.xml',
    'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en',
    'https://news.google.com/rss/search?q=Yemen+OR+Houthi+OR+%22Strait+of+Hormuz%22+OR+Iran+strike&hl=en-US&gl=US&ceid=US:en',
  ],
  india: [
    'https://www.thehindu.com/news/national/feeder/default.rss',
    'https://news.google.com/rss/search?q=India&hl=en-IN&gl=IN&ceid=IN:en',
    'https://news.google.com/rss/headlines/section/topic/NATION?hl=en-IN&gl=IN&ceid=IN:en',
  ],
  // Immigration is a STANDING interest: rules finalized days ago can still govern decisions today.
  // Federal Register queries are scoped to DHS/DOL so unrelated labor paperwork doesn't leak in.
  immigration: [
    'https://news.google.com/rss/search?q=H-1B+OR+%22green+card%22+OR+USCIS+OR+%22India+immigration%22&hl=en-US&gl=US&ceid=US:en',
    'https://news.google.com/rss/search?q=USCIS+OR+%22H-1B+visa%22+OR+%22employment+green+card%22+OR+%22visa+bulletin%22&hl=en-US&gl=US&ceid=US:en',
    'https://news.google.com/rss/search?q=%22H-4+EAD%22+OR+%22EAD+automatic+extension%22+OR+%22labor+certification%22+OR+%22deference+to+prior+approvals%22+OR+%22visa+bulletin%22+OR+%22H-1B+extension%22&hl=en-US&gl=US&ceid=US:en',
    'https://news.google.com/rss/search?q=%22visa+revocation%22+OR+%22revoked+visas%22+OR+%22State+Department%22+visa&hl=en-US&gl=US&ceid=US:en',
    'https://www.federalregister.gov/api/v1/documents.rss?conditions%5Bagencies%5D%5B%5D=homeland-security&conditions%5Bterm%5D=H-1B',
    'https://www.federalregister.gov/api/v1/documents.rss?conditions%5Bagencies%5D%5B%5D=labor&conditions%5Bterm%5D=PERM',
  ],
  // Finance tab: US stocks, world + India markets, major market-moving news.
  finance: [
    'https://www.theguardian.com/business/rss',
    'https://www.cnbc.com/id/100003114/device/rss/rss.html',
    'https://feeds.marketwatch.com/marketwatch/topstories/',
    'https://www.livemint.com/rss/markets',
    'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-US&gl=US&ceid=US:en',
    'https://news.google.com/rss/search?q=stock+market+OR+S%26P+500+OR+Nasdaq+OR+Dow&hl=en-US&gl=US&ceid=US:en',
    'https://news.google.com/rss/search?q=Sensex+OR+Nifty+OR+%22Indian+stock+market%22&hl=en-IN&gl=IN&ceid=IN:en',
    'https://news.google.com/rss/search?q=global+markets+OR+FTSE+OR+Nikkei+OR+%22Hang+Seng%22&hl=en-US&gl=US&ceid=US:en',
  ],
  // AI news subsection shown under the Microlearning tab.
  // Direct editorial/lab RSS feeds replace TechCrunch (which 403s automated runners).
  ai: [
    'https://arstechnica.com/ai/feed/',
    'https://www.technologyreview.com/topic/artificial-intelligence/feed',
    'https://openai.com/news/rss.xml',
    'https://huggingface.co/blog/feed.xml',
    'https://news.google.com/rss/search?q=%22artificial+intelligence%22+OR+OpenAI+OR+Anthropic+OR+%22Google+DeepMind%22&hl=en-US&gl=US&ceid=US:en',
    'https://news.google.com/rss/search?q=AI+model+OR+LLM+OR+%22AI+chips%22+OR+%22AI+regulation%22&hl=en-US&gl=US&ceid=US:en',
  ],
};

// Source trust tiers:
//   0 = vetted freely-readable outlets & primary .gov sources (preferred first)
//   1 = unmapped regional/trade outlets
//   2 = vetted reputable paywalled outlets (keep as corroboration, deprioritized for primary click)
//   3 = low-trust SEO/content-mill/stock-tip farms (ranked below paywalled outlets)
const FREE_SRC = ['ap', 'associated press', 'reuters', 'bbc', 'npr', 'pbs', 'guardian', 'al jazeera', 'the hill',
  'axios', 'cbs', 'abc news', 'cnbc', 'deutsche welle', 'dw.com', 'france 24', 'the hindu', 'ndtv', 'pti',
  'times of india', 'economic times', 'indian express', 'al-monitor', 'marketwatch', 'the conversation',
  'propublica', '.gov', 'kmov', 'ksdk', 'fox 2', 'stlpr', 'st. louis public radio', 'stltoday',
  'st. louis american', 'ars technica', 'mit technology review', 'livemint', 'business standard',
  'theprint', 'openai', 'hugging face', 'scotusblog', 'yahoo finance',
  // Primary sources named by OUTLET_BY_HOST (no ".gov" in the label) and common free outlets.
  'federal register', 'uscis', 'state dept', 'nbc news', 'usa today', 'hindustan times', 'india today'];
const PAID_SRC = ['new york times', 'nytimes', 'wall street journal', 'wsj', 'financial times', ' ft ', 'bloomberg',
  'washington post', 'the economist', 'the atlantic', 'foreign policy', 'barron', 'business insider',
  'the information', 'seeking alpha'];
const LOW_TRUST_SRC = ['motley fool', 'crypto briefing', 'cryptorank', 'biggo finance', 'wocult', 'nacionale',
  'startup fortune', 'wisevoter', 'trak.in', 'journalarta', 'around prague', 'demokratis.co.id',
  'cedarnews', 'flipitmoney', 'social news xyz', 'google news'];

/**
 * Rank an outlet by readability & trustworthiness (lower = preferred primary link).
 */
export function srcRank(name) {
  const s = ` ${String(name || '').toLowerCase()} `;
  if (LOW_TRUST_SRC.some(l => s.includes(l))) return 3;
  if (PAID_SRC.some(p => s.includes(p))) return 2;
  if (FREE_SRC.some(f => s.includes(f))) return 0;
  return 1;
}

// Microlearning theme rotates by day-of-year so it's deterministic and varied.
const THEMES = [
  'productivity & focus', 'stoic philosophy', 'personal finance', 'physical & mental health',
  'decision-making', 'communication & persuasion', 'habits & behavior change', 'creativity',
];

// WMO weather codes -> {label, emoji}. Covers the common buckets.
const WMO = {
  0: ['Clear', '☀️'], 1: ['Mainly clear', '🌤️'], 2: ['Partly cloudy', '⛅'], 3: ['Overcast', '☁️'],
  45: ['Fog', '🌫️'], 48: ['Rime fog', '🌫️'],
  51: ['Light drizzle', '🌦️'], 53: ['Drizzle', '🌦️'], 55: ['Heavy drizzle', '🌧️'],
  61: ['Light rain', '🌧️'], 63: ['Rain', '🌧️'], 65: ['Heavy rain', '🌧️'],
  66: ['Freezing rain', '🌧️'], 67: ['Freezing rain', '🌧️'],
  71: ['Light snow', '🌨️'], 73: ['Snow', '🌨️'], 75: ['Heavy snow', '❄️'], 77: ['Snow grains', '🌨️'],
  80: ['Showers', '🌦️'], 81: ['Showers', '🌧️'], 82: ['Violent showers', '⛈️'],
  85: ['Snow showers', '🌨️'], 86: ['Snow showers', '❄️'],
  95: ['Thunderstorm', '⛈️'], 96: ['Thunderstorm + hail', '⛈️'], 99: ['Thunderstorm + hail', '⛈️'],
};

const OUTLET_BY_HOST = {
  'apnews.com': 'AP News', 'reuters.com': 'Reuters', 'bbc.co.uk': 'BBC', 'bbc.com': 'BBC',
  'npr.org': 'NPR', 'pbs.org': 'PBS NewsHour', 'thehill.com': 'The Hill',
  'bbci.co.uk': 'BBC',
  'theguardian.com': 'The Guardian', 'aljazeera.com': 'Al Jazeera', 'axios.com': 'Axios',
  'cbsnews.com': 'CBS News', 'abcnews.go.com': 'ABC News', 'nbcnews.com': 'NBC News',
  'cnbc.com': 'CNBC', 'techcrunch.com': 'TechCrunch', 'thehindu.com': 'The Hindu',
  'ndtv.com': 'NDTV', 'timesofindia.indiatimes.com': 'Times of India',
  'economictimes.indiatimes.com': 'Economic Times', 'indianexpress.com': 'Indian Express',
  'livemint.com': 'Livemint', 'business-standard.com': 'Business Standard', 'theprint.in': 'ThePrint',
  'marketwatch.com': 'MarketWatch', 'feeds.marketwatch.com': 'MarketWatch',
  'arstechnica.com': 'Ars Technica', 'technologyreview.com': 'MIT Technology Review',
  'openai.com': 'OpenAI', 'huggingface.co': 'Hugging Face', 'scotusblog.com': 'SCOTUSblog',
  'propublica.org': 'ProPublica', 'dw.com': 'DW.com', 'france24.com': 'France 24',
  'ksdk.com': 'KSDK', 'kmov.com': 'KMOV', 'fox2now.com': 'FOX 2', 'stlpr.org': 'STLPR',
  'stlpublicradio.org': 'STLPR', 'news.stlpublicradio.org': 'STLPR',
  'stltoday.com': 'STLtoday.com', 'stlamerican.com': 'St. Louis American',
  'federalregister.gov': 'Federal Register', 'uscis.gov': 'USCIS', 'travel.state.gov': 'State Dept',
  'nytimes.com': 'The New York Times', 'wsj.com': 'The Wall Street Journal',
  'washingtonpost.com': 'The Washington Post', 'bloomberg.com': 'Bloomberg', 'ft.com': 'Financial Times',
  'fortune.com': 'Fortune', 'forbes.com': 'Forbes',
};

/**
 * Derive a clean publisher name from the article URL host, falling back to the feed title.
 */
export function outletFor(link, feedTitle) {
  try {
    const host = new URL(link).hostname.replace(/^www\./, '');
    if (OUTLET_BY_HOST[host]) return OUTLET_BY_HOST[host];
    const shorter = host.replace(/^[^.]+\./, '');
    if (OUTLET_BY_HOST[shorter]) return OUTLET_BY_HOST[shorter];
  } catch { /* not a parseable URL — fall through */ }
  return String(feedTitle || 'Source').trim();
}

/**
 * Extract the real publisher suffix from Google News titles ("Headline - Outlet").
 */
export function splitOutlet(title, fallback) {
  const m = /^(.*\S)\s+[-–—]\s+([^-–—]{2,40})$/.exec(String(title || '').trim());
  return m ? { title: m[1].trim(), source: m[2].trim() } : { title: String(title || '').trim(), source: fallback };
}

// Live blogs, sports match reports/highlights, and retail stock-tip listicle spam.
export const JUNK_TITLE = /\blive\s*[:|]|\blive updates?\b|[–-]\s*(?:europe|us politics|business)\s+live\b|\bvs\b.*\b(?:t20|odi|test match)\b|\bhighlights\s*[:|]|[:|]\s*highlights\b|\bbetter\b.*\bstock to buy\b|\bstock to buy with \$\d+|\blooking for bargains\?/i;

const IMMIGRATION_RELEVANT = /\b(h-?1b|h-?4|uscis|visa|green card|perm\b|labor certification|employment authorization|ead\b|immigration|immigrant|nonimmigrant|deference|birth tourism|retrogression)\b/i;
const STL_SPORTS_RE = /\b(blues|cardinals|city sc|billikens|mizzou|chiefs)\b.*\b(win|loss|advance|beat|defeat|trade|goalie|prospect|game \d|playoff|series|draft)\b/i;

/**
 * Filter pool-specific off-topic primary-source noise (e.g., WIOA/telemedicine notices in Federal Register).
 */
export function isRelevantToPool(poolName, item) {
  const text = `${item?.title || ''} ${item?.snippet || ''}`;
  if (poolName === 'immigration' && (item?.link || '').includes('federalregister.gov')) {
    return IMMIGRATION_RELEVANT.test(text);
  }
  return true;
}

const UA = 'Mozilla/5.0 (compatible; DailyPulse/1.0; +https://github.com/rishihjoshi/DailyPulse)';
const parser = new Parser({ timeout: 15000 });

// Per-host concurrency limiter so Google News isn't hit with 18 concurrent requests at once.
const hostQueues = new Map();
function limitHost(url, maxConcurrent, gapMs, fn) {
  let host = 'default';
  try { host = new URL(url).hostname; } catch { /* noop */ }
  const isGoogle = host === 'news.google.com';
  const limit = isGoogle ? maxConcurrent : 6;
  const minGap = isGoogle ? gapMs : 0;

  let state = hostQueues.get(host);
  if (!state) {
    state = { active: 0, lastStart: 0, waiters: [] };
    hostQueues.set(host, state);
  }
  const run = async () => {
    const wait = Math.max(0, state.lastStart + minGap - Date.now());
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    state.lastStart = Date.now();
    try { return await fn(); }
    finally {
      state.active--;
      const next = state.waiters.shift();
      if (next) next();
    }
  };
  if (state.active < limit) {
    state.active++;
    return run();
  }
  return new Promise(resolve => {
    state.waiters.push(() => {
      state.active++;
      resolve(run());
    });
  });
}

async function parseFeed(url, tries = 3) {
  return limitHost(url, 2, 150, async () => {
    for (let attempt = 1; ; attempt++) {
      try { return await parser.parseURL(url); }
      catch (err) {
        if (attempt >= tries) throw err;
        const jitter = Math.floor(Math.random() * 500);
        await new Promise(r => setTimeout(r, 1200 * attempt + jitter));
      }
    }
  });
}

const byNewest = (a, b) => new Date(b.isoDate) - new Date(a.isoDate);

// Hard ceiling on the whole feed phase. Returns whatever `work` produced by the
// deadline instead of hanging the build; a short pool is recoverable, a hung job is not.
const FETCH_DEADLINE_MS = 90000;
export function withDeadline(work, ms, fallback, label = 'task') {
  let timer;
  const guard = new Promise(resolve => {
    timer = setTimeout(() => {
      console.warn(`${label}: deadline hit after ${ms}ms — continuing with partial data`);
      resolve(fallback);
    }, ms);
  });
  return Promise.race([work, guard]).finally(() => clearTimeout(timer));
}

const NEWS_MAX_AGE_DAYS = 4;
const STANDING_MAX_AGE_DAYS = 90;   // immigration: primary sources + currently-governing rules
export function datedWithin(isoDate, now = Date.now(), maxAgeDays = NEWS_MAX_AGE_DAYS) {
  const t = new Date(isoDate || '').getTime();
  if (!Number.isFinite(t)) return false;
  const days = (now - t) / 864e5;
  return days <= maxAgeDays && days >= -1;      // -1 tolerates clock skew, not "news" dated next month
}

/**
 * Collapse near-identical syndicated wire reprints within the same pool (Jaccard >= 0.75
 * and >= 4 shared tokens) while keeping distinct story developments intact.
 * Preserves up to 2 alternative outlet links on `altSources` for multi-source attribution.
 */
export function collapseSyndications(items) {
  const kept = [];
  for (const it of items) {
    const tok = contentTokens(it.title);
    let merged = false;
    if (tok.size >= 4) {
      for (const k of kept) {
        const kTok = k._tok;
        if (kTok.size < 4) continue;
        let inter = 0;
        for (const t of tok) if (kTok.has(t)) inter++;
        const union = tok.size + kTok.size - inter;
        const sim = union ? inter / union : 0;
        if (inter >= 4 && sim >= 0.75) {
          // Prefer lower srcRank (free > unknown > paid > low-trust), then longer snippet.
          const replacePrimary = srcRank(it.source) < srcRank(k.source)
            || (srcRank(it.source) === srcRank(k.source) && (it.snippet || '').length > (k.snippet || '').length);
          const alts = [...(k.altSources || [])];
          if (replacePrimary) {
            alts.unshift({ source: k.source, link: k.link });
            Object.assign(k, it, { _tok: tok, altSources: alts });
          } else {
            alts.push({ source: it.source, link: it.link });
            k.altSources = alts;
          }
          // Dedupe altSources by outlet name and cap at 2 extras.
          const seen = new Set([k.source]);
          k.altSources = (k.altSources || []).filter(s => {
            if (!s.source || seen.has(s.source) || !/^https?:\/\//.test(s.link || '')) return false;
            seen.add(s.source);
            return true;
          }).slice(0, 2);
          merged = true;
          break;
        }
      }
    }
    if (!merged) {
      kept.push({ ...it, _tok: tok, altSources: it.altSources ? [...it.altSources] : [] });
    }
  }
  return kept.map(({ _tok, ...rest }) => rest);
}

async function fetchPool(poolName, urls, maxAgeDays = NEWS_MAX_AGE_DAYS) {
  const out = [];
  for (const url of urls) {
    try {
      const feed = await parseFeed(url);
      const isGoogle = url.includes('news.google.com');
      const feedName = feed.title || new URL(url).hostname;
      const raw = (feed.items || []).filter(it => it.title && it.link && !JUNK_TITLE.test(it.title));
      const dated = raw.filter(it => datedWithin(it.isoDate || it.pubDate, Date.now(), maxAgeDays));
      const items = dated
        .map(it => {
          const link = String(it.link).trim();
          const { title, source } = isGoogle
            ? splitOutlet(it.title, 'Google News')        // opaque redirect URL; use the suffix
                                                          // (the feed title is the raw search query)
            : { title: String(it.title).trim(), source: outletFor(link, feedName) };
          return {
            title, source, link,
            isoDate: it.isoDate || it.pubDate || '',
            snippet: (it.contentSnippet || it.content || '').replace(/\s+/g, ' ').trim().slice(0, 300),
          };
        })
        .filter(it => isRelevantToPool(poolName, it))
        .sort(byNewest)
        .slice(0, PER_FEED_CAP);     // cap each feed BEFORE merging
      out.push(...items);
      const skipped = raw.length - dated.length;
      console.log(`  ${feedName.slice(0, 34)}: ${items.length}`
        + (skipped ? ` (${skipped} undated/stale)` : ''));
    } catch (err) {
      console.warn(`feed failed: ${url} -> ${err.message}`);
    }
  }
  const sorted = out.sort((a, b) => {
    if (poolName === 'stlouis') {
      const sa = STL_SPORTS_RE.test(a.title) ? 1 : 0;
      const sb = STL_SPORTS_RE.test(b.title) ? 1 : 0;
      if (sa !== sb) return sa - sb; // civic/economic/safety stories before sports boxscores
    }
    return byNewest(a, b);
  });
  return collapseSyndications(sorted);
}

const fToC = f => Math.round((f - 32) * 5 / 9);

// Open-Meteo returns sunrise/sunset as a local-time ISO string (no offset, e.g.
// "2026-10-13T07:12") — format the HH:MM directly so it's correct for any viewer.
export const fmtClock = iso => {
  const m = /T(\d{2}):(\d{2})/.exec(iso || '');
  if (!m) return '';
  let h = +m[1];
  const ap = h < 12 ? 'AM' : 'PM';
  h = h % 12 || 12;
  return `${h}:${m[2]} ${ap}`;
};

async function fetchJson(url, tries = 3, headers = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000), headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt >= tries) throw err;
      console.warn(`fetch ${url} failed (attempt ${attempt}/${tries}): ${err.message} — retrying`);
      await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
}

async function fetchAlerts() {
  try {
    const j = await fetchJson(`https://api.weather.gov/alerts/active?point=${LAT},${LON}`, 2,
      { 'User-Agent': UA, Accept: 'application/geo+json' });
    return (j.features || [])
      .map(f => f.properties || {})
      .filter(a => ['Extreme', 'Severe', 'Moderate'].includes(a.severity))
      .slice(0, 3)
      .map(a => ({ event: String(a.event || '').trim(), severity: a.severity,
                   headline: String(a.headline || '').trim().slice(0, 200) }))
      .filter(a => a.event);
  } catch (err) {
    console.warn(`NWS alerts unavailable (forecast still published): ${err.message}`);
    return [];
  }
}

// Weather is non-fatal: a transient Open-Meteo connect timeout must never abort the news briefing.
// Returns null on failure (never stale cached weather, which could hide live warnings).
async function fetchWeather() {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}`
      + `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,sunrise,sunset,wind_speed_10m_max`
      + `&current=temperature_2m,weather_code`
      + `&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=${encodeURIComponent(TZ)}&forecast_days=1`;
    const [j, alerts] = await Promise.all([fetchJson(url, 2), fetchAlerts()]);
    const d = j.daily, c = j.current || {};
    const [label, emoji] = WMO[d.weather_code[0]] || ['—', '🌡️'];
    const highF = d.temperature_2m_max[0], lowF = d.temperature_2m_min[0];
    const nowF = c.temperature_2m;
    return {
      high: Math.round(highF),  low: Math.round(lowF),   // °F
      highC: fToC(highF),       lowC: fToC(lowF),         // °C
      precip: d.precipitation_probability_max[0] ?? 0,
      wind: Math.round(d.wind_speed_10m_max[0]),          // mph
      sunrise: fmtClock(d.sunrise[0]),
      sunset: fmtClock(d.sunset[0]),
      now: Number.isFinite(nowF) ? Math.round(nowF) : null,
      nowLabel: (WMO[c.weather_code] || [label])[0],
      alerts,
      label, emoji,
    };
  } catch (err) {
    console.warn(`weather unavailable (continuing without forecast): ${err.message}`);
    return null;
  }
}

const MARKET_SYMBOLS = [
  ['SPY', 'S&P 500 · SPY'], ['QQQ', 'Nasdaq · QQQ'], ['DIA', 'Dow · DIA'],
  ['INDA', 'India · INDA'], ['EWJ', 'Japan · EWJ'], ['EWU', 'UK · EWU'],
  ['EWH', 'Hong Kong · EWH'], ['VT', 'World · VT'],
  ['BZ=F', 'Brent crude · BZ=F'],
];
const NAME_BY = Object.fromEntries(MARKET_SYMBOLS);

// ponytail: hardcoded NYSE full-day holidays; extend the list each December (or swap
// for a calendar API if it keeps getting forgotten). Early-close days count as open.
const NYSE_HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19',
  '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18',
  '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

/**
 * True when US equities are not trading right now (New York time): weekends, NYSE
 * holidays, and outside 9:30-16:00. The 5:30 AM Central build is always pre-open, so
 * its quotes are the previous session's close and must not be narrated as live moves.
 */
export function isMarketClosed(nowMs = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(nowMs)).map(x => [x.type, x.value]));
  if (p.weekday === 'Sat' || p.weekday === 'Sun') return true;
  if (NYSE_HOLIDAYS.has(`${p.year}-${p.month}-${p.day}`)) return true;
  const mins = Number(p.hour) * 60 + Number(p.minute);
  return mins < 9 * 60 + 30 || mins >= 16 * 60;
}

async function fetchYahooQuote(symbol) {
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=1d`,
      { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const m = (await res.json())?.chart?.result?.[0]?.meta;
    if (!m || typeof m.regularMarketPrice !== 'number') return null;
    const prev = m.chartPreviousClose ?? m.previousClose;
    const changePct = (typeof prev === 'number' && prev > 0)
      ? Math.round(((m.regularMarketPrice - prev) / prev) * 10000) / 100 : 0;
    return { symbol, name: NAME_BY[symbol] || symbol, price: Math.round(m.regularMarketPrice * 100) / 100, changePct };
  } catch { return null; }
}

export function parseStooqQuotes(csv) {
  const out = [];
  for (const row of String(csv).trim().split('\n').slice(1)) {
    const c = row.split(',');
    const base = (c[0] || '').replace(/\.US$/i, '').toUpperCase();
    const open = parseFloat(c[3]), close = parseFloat(c[6]);
    if (!base || !Number.isFinite(close) || close <= 0) continue;
    const changePct = Number.isFinite(open) && open > 0 ? Math.round(((close - open) / open) * 10000) / 100 : 0;
    out.push({ symbol: base, name: NAME_BY[base] || base, price: close, changePct });
  }
  return out;
}

async function fetchStooq() {
  const syms = MARKET_SYMBOLS.filter(([s]) => !s.includes('=')).map(([s]) => `${s.toLowerCase()}.us`).join(',');
  const res = await fetch(`https://stooq.com/q/l/?s=${syms}&f=sd2t2ohlcv&h&e=csv`,
    { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`stooq HTTP ${res.status}`);
  return parseStooqQuotes(await res.text());
}

async function fetchMarkets() {
  try {
    const yahoo = (await Promise.all(MARKET_SYMBOLS.map(([s]) => fetchYahooQuote(s)))).filter(Boolean);
    if (yahoo.length) { console.log(`Markets via Yahoo: ${yahoo.length}/${MARKET_SYMBOLS.length}`); return yahoo; }
    console.warn('Yahoo returned 0 quotes; trying Stooq');
  } catch (err) { console.warn(`Yahoo error (${err.message}); trying Stooq`); }
  try {
    const stooq = await fetchStooq();
    if (stooq.length) { console.log(`Markets via Stooq: ${stooq.length}/${MARKET_SYMBOLS.length}`); return stooq; }
    console.warn('Stooq returned 0 quotes');
  } catch (err) { console.warn(`Stooq error (${err.message})`); }
  console.warn('No market source returned quotes (news-only finance this run)');
  return [];
}

// Fetch the most recent published digest from `data` branch (or local docs/data/digest.json)
// as soft novelty context so unchanged stories aren't blindly repeated across consecutive days.
async function fetchPreviousDigest() {
  const repo = process.env.GITHUB_REPOSITORY || 'rishihjoshi/DailyPulse';
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${repo}/data/digest.json`, {
      signal: AbortSignal.timeout(5000),
      headers: { 'User-Agent': UA },
    });
    if (res.ok) return await res.json();
  } catch { /* non-fatal */ }
  try {
    if (existsSync(OUT)) return JSON.parse(readFileSync(OUT, 'utf8'));
  } catch { /* non-fatal */ }
  return null;
}

export function summarizeRecentHeadlines(prev) {
  if (!prev?.tabs) return '';
  const groups = [
    ['local', prev.tabs.local?.items],
    ['stlouis', prev.tabs.local?.stlouis],
    ['world', prev.tabs.world?.items],
    ['india', prev.tabs.india?.items],
    ['immigration', prev.tabs.india?.immigration],
    ['finance', prev.tabs.finance?.items],
    ['ai', prev.micro?.ai],
  ];
  const lines = [];
  for (const [name, list] of groups) {
    // feedTitle = the original headline, i.e. what candidates look like; title is our rewrite.
    const titles = (list || []).map(x => x.feedTitle || x.title).filter(Boolean);
    if (titles.length) lines.push(`  ${name}: ${titles.join(' | ')}`);
  }
  return lines.length
    ? `\nRECENTLY COVERED (last digest ${prev.generatedAt || ''}) — skip exact repeats unless there is a genuine new development, ruling, or status change:\n${lines.join('\n')}\n`
    : '';
}

function buildSelectionPrompt(pools, theme, quotes, marketClosed, prevDigest) {
  const show = (poolName, arr) => {
    const p = POOL_PREFIX[poolName];
    return arr.map((it, i) =>
      `  [${p}${i}] ${it.title} — ${it.source}${it.snippet ? ` :: ${it.snippet.slice(0, 180)}` : ''}`
    ).join('\n');
  };
  const qLine = quotes.length
    ? quotes.map(q => `${q.name}: ${q.price} (${q.changePct >= 0 ? '+' : ''}${q.changePct}%)`).join(', ')
    : 'unavailable';
  const marketStatus = marketClosed
    ? 'NOTE: US equity markets are CLOSED right now (pre-open, after-hours, weekend or holiday). Frame quotes as the latest session close, NOT live intraday trading.'
    : 'Markets context reflects latest available session/quotes.';

  return `You are the editor of a personal daily briefing. Select the most important, distinct stories
for each section using ONLY the prefixed candidate IDs shown below (e.g. "L0", "S2", "W5", "I1", "M0", "F3", "A4").
Do NOT write story summaries in this step — only choose the ranked IDs, corroborating source IDs,
"marketsNote", "watch", and "micro" cards via the publish_selection tool.

Selection Rules:
- For each pool, return up to (target + 2) ranked picks so cross-section deduplication has clean backups:
  local=7 (target 5), stlouis=5 (target 3), world=7 (target 5), india=7 (target 5),
  immigration=5 (target 3), finance=7 (target 5), ai=7 (target 5).
- Order each array by importance (first = Top Story).
- NO STORY TWICE across sections: if an event fits two pools (e.g. Nvidia scandal in local vs ai vs finance),
  pick it in the single best-fitting pool and choose a different story for the other pool.
- "sources": 1-3 candidate IDs FROM THE SAME POOL covering the SAME story from DIFFERENT outlets (include "id").
  Prefer freely-readable outlets (AP, Reuters, BBC, NPR, PBS, Guardian, Al Jazeera, Ars Technica, KSDK, KMOV, STLPR)
  over paywalled ones (NYT, WSJ, FT, Bloomberg, WaPo) and avoid low-trust blogs/stock-tip sites.
- "stlouis": prioritize civic, public safety, health, education, infrastructure, and metro economy news;
  avoid routine sports scores/trade rumors unless major civic impact.
- "immigration": US-India immigration status tracking (H-1B, H-4 EAD, green card, PERM, USCIS, Visa Bulletin).
  Prefer primary Federal Register rules or real policy/bulletin changes over clickbait chatter. If fewer than 3
  truly relevant, non-repetitive items exist, return fewer rather than padding off-topic notices.
- "marketsNote": 2-3 sentences on oil, stocks, and one other pressure, then what to watch. ${marketStatus}
  Quotes: ${qLine}
- "watch": 3 short forward-looking items for what could move today/tomorrow (not a recap).
- "micro": theme "${theme}", 4 ORIGINAL insight cards (do NOT quote/summarize any copyrighted book).
${summarizeRecentHeadlines(prevDigest)}
POOL local (${POOL_PREFIX.local}*) — US national news:
${show('local', pools.local)}

POOL stlouis (${POOL_PREFIX.stlouis}*) — St. Louis, MO metro:
${show('stlouis', pools.stlouis)}

POOL world (${POOL_PREFIX.world}*):
${show('world', pools.world)}

POOL india (${POOL_PREFIX.india}*):
${show('india', pools.india)}

POOL immigration (${POOL_PREFIX.immigration}*) — US–India:
${show('immigration', pools.immigration)}

POOL finance (${POOL_PREFIX.finance}*) — markets & money:
${show('finance', pools.finance)}

POOL ai (${POOL_PREFIX.ai}*) — artificial intelligence:
${show('ai', pools.ai)}`;
}

function buildSummaryPrompt(batchItems, quotes, marketClosed) {
  const list = batchItems.map(x => {
    const corr = x.corroboratingTitles.length
      ? `\n    Corroborating headlines: ${x.corroboratingTitles.join(' | ')}` : '';
    return `[${x.id}] (${x.section}) ${x.title} — ${x.source}${x.snippet ? `\n    Snippet: ${x.snippet}` : ''}${corr}`;
  }).join('\n\n');
  const marketHint = quotes.length
    ? `\nMarket quotes (${marketClosed ? 'market closed — latest session close' : 'live'}): ${quotes.map(q => `${q.symbol} ${q.changePct >= 0 ? '+' : ''}${q.changePct}%`).join(', ')}`
    : '';

  return `Write concise, strictly grounded headlines and summaries for ONLY the pre-selected stories below.
Return them via the write_briefs tool, matching each exact "id" (e.g. "L0", "F3", "A2").
${marketHint}

Rules:
- "headline": 4-12 words naming the actual event, derived ONLY from the provided title/snippet/corroborating headlines.
  Introduce NO entity, company, person, number, or date absent from the text.
- "summary": 3-5 sentences (what happened and why it matters) based STRICTLY on the provided text.
- EPISTEMIC DISCIPLINE:
  * Never substitute entities (e.g. do NOT swap OpenAI for Anthropic/Microsoft, or invent titles like "chief justice").
  * Distinguish proposed rules or legislative common ground from enacted/finalized law ("proposed, not final" vs "finalized and in effect").
  * Attribute allegations and official claims ("police say", "regulators allege").
  * For "immigration", explicitly label rule status ("finalized and in effect" vs "proposed, not final").

STORIES:
${list}`;
}

const SELECTION_TOOL = {
  name: 'publish_selection',
  description: 'Return ranked candidate IDs for each briefing section, plus marketsNote, watch, and micro cards.',
  input_schema: {
    type: 'object',
    required: ['local', 'stlouis', 'world', 'india', 'immigration', 'finance', 'ai', 'marketsNote', 'watch', 'micro'],
    properties: Object.fromEntries([
      ...Object.keys(TARGETS).map(sec => [sec, {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'sources'],
          properties: {
            id: { type: 'string' },
            sources: { type: 'array', items: { type: 'string' } },
          },
        },
      }]),
      ['marketsNote', { type: 'string' }],
      ['watch', { type: 'array', items: { type: 'string' } }],
      ['micro', {
        type: 'object',
        required: ['theme', 'cards'],
        properties: {
          theme: { type: 'string' },
          cards: {
            type: 'array',
            items: {
              type: 'object',
              required: ['title', 'insight', 'takeaway'],
              properties: {
                title: { type: 'string' },
                insight: { type: 'string' },
                takeaway: { type: 'string' },
              },
            },
          },
        },
      }],
    ]),
  },
};

const BRIEFS_TOOL = {
  name: 'write_briefs',
  description: 'Return grounded headline and 3-5 sentence summary for each selected story ID.',
  input_schema: {
    type: 'object',
    required: ['briefs'],
    properties: {
      briefs: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'headline', 'summary'],
          properties: {
            id: { type: 'string' },
            headline: { type: 'string' },
            summary: { type: 'string' },
          },
        },
      },
    },
  },
};

const STOPWORDS = new Set(('a an the of in on at to for from by with and or as is are was were be been '
  + 'has have had its it his her their this that these those not no but after amid over under up down '
  + 'new more most says said report reports could would may might will can also than into out off '
  + 'what when where who why how')
  .split(' '));

function stemWord(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/**
 * Extract normalized content tokens from headline/prose, collapsing hyphenated compounds
 * (H-1B -> h1b, H-4 -> h4, 2°C -> 2c) and lightly stemming English inflections.
 */
export function contentTokens(s) {
  const norm = String(s ?? '')
    .toLowerCase()
    .replace(/\b([a-z])-(\d+[a-z]?)\b/g, '$1$2')   // h-1b -> h1b, h-4 -> h4, covid-19 -> covid19
    .replace(/(\d+)°([cf])\b/g, '$1$2')             // 2°c -> 2c
    .replace(/([a-z0-9])['’]s\b/g, '$1');           // possessive 's
  const raw = norm.match(/[a-z0-9$]+/g) || [];
  const out = new Set();
  for (const w of raw) {
    const isCode = /^[a-z]\d+[a-z]?$|^\d+[a-z]$/.test(w); // keep h4, q3, g7, 2c
    if ((w.length > 2 || isCode) && !STOPWORDS.has(w)) {
      out.add(stemWord(w));
    }
  }
  return out;
}

/**
 * Guard against LLM index desyncs: verifies prose covers the source item's subject matter.
 * Anchors strictly on `item.title` whenever the title has >= 4 content tokens (preventing
 * same-topic off-by-one desyncs from passing via shared snippet words), and consults
 * `title + snippet` only for short/vague clickbait titles (< 4 tokens).
 */
export function coherent(prose, item, floor = 0.30, minShared = 2) {
  let src = contentTokens(item?.title);
  if (src.size < 4 && item?.snippet) {
    src = contentTokens(`${item.title || ''} ${item.snippet}`);
  }
  if (!src.size) return false;
  const p = contentTokens(prose);
  let shared = 0;
  for (const t of src) if (p.has(t)) shared++;
  return shared >= Math.min(minShared, src.size) && shared / src.size >= floor;
}

export const cleanHeadline = h => {
  const t = String(h ?? '').trim().replace(/^[“"']+|[”"']+$/g, '').trim();
  return t.length >= 10 && t.length <= 120 ? t : '';
};

function parsePickIndex(p, prefix) {
  if (p?.id != null && prefix) {
    const m = new RegExp(`^${prefix}(\\d+)$`, 'i').exec(String(p.id).trim());
    return m ? Number(m[1]) : NaN;
  }
  return Number(p?.i);
}

const PICK_META = new WeakMap();

/**
 * Resolve model picks (numeric `i` or prefixed `id`) back to trusted pool items and
 * free-first source links. Drops invalid/duplicate picks and pads from non-spam pool items.
 */
export function resolvePicks(pool, picks, n, opts = {}) {
  const { prefix = '', allowShort = false, skipLowTrustPad = false } = opts;
  const out = [], used = new Set(), usedTitles = new Set();
  const normTitle = t => [...contentTokens(t)].sort().join(' ');

  const makeSources = (primaryI, extra) => {
    const srcs = [], seenNames = new Set();
    const extraIdxs = (Array.isArray(extra) ? extra : []).map(x => {
      if (typeof x === 'string' && prefix) {
        const m = new RegExp(`^${prefix}(\\d+)$`, 'i').exec(x.trim());
        return m ? Number(m[1]) : NaN;
      }
      return Number(x);
    });
    for (const k of [primaryI, ...extraIdxs]) {
      if (!Number.isInteger(k) || k < 0 || k >= pool.length) continue;
      const name = pool[k].source || 'Source';
      if (seenNames.has(name) || !/^https?:\/\//.test(pool[k].link || '')) continue;
      seenNames.add(name);
      srcs.push({ source: name, link: pool[k].link });
      if (srcs.length === 3) break;
    }
    // Also merge pre-collapsed syndication altSources if under 3 sources.
    for (const alt of pool[primaryI]?.altSources || []) {
      if (srcs.length >= 3) break;
      if (!alt.source || seenNames.has(alt.source) || !/^https?:\/\//.test(alt.link || '')) continue;
      seenNames.add(alt.source);
      srcs.push({ source: alt.source, link: alt.link });
    }
    srcs.sort((a, b) => srcRank(a.source) - srcRank(b.source));
    return srcs;
  };

  const add = (i, summary, extra, headline) => {
    used.add(i);
    usedTitles.add(normTitle(pool[i].title));
    const sources = makeSources(i, extra);
    const primary = sources[0] || { source: pool[i].source, link: pool[i].link };
    const item = {
      title: headline || pool[i].title,
      feedTitle: pool[i].title,
      summary,
      source: primary.source,
      link: primary.link,
      sources,
    };
    PICK_META.set(item, { poolIdx: i, extraIdxs: extra });
    out.push(item);
  };

  for (const p of Array.isArray(picks) ? picks : []) {
    const i = parsePickIndex(p, prefix);
    if (!Number.isInteger(i) || i < 0 || i >= pool.length || used.has(i)) continue;
    const headline = cleanHeadline(p?.headline);
    const summary = String(p?.summary ?? '').trim();
    if (summary && !coherent(`${headline} ${summary}`, pool[i])) {
      console.warn(`desynced prose for pick [${prefix}${i}]: "${(headline || summary).slice(0, 60)}"`
        + ` != "${pool[i].title.slice(0, 60)}" — falling back to the feed title`);
      add(i, 'Summary unavailable for this update.', p?.sources, '');
      if (out.length === n) break;
      continue;
    }
    add(i, summary || 'Summary unavailable for this update.', p?.sources, headline);
    if (out.length === n) break;
  }

  if (!allowShort) {
    // Pad from unpicked pool items, preferring higher-trust outlets and skipping duplicate titles.
    const padOrder = pool
      .map((it, i) => ({ it, i }))
      .filter(({ i }) => !used.has(i))
      .filter(({ it }) => !skipLowTrustPad || srcRank(it.source) < 3)
      .sort((a, b) => srcRank(a.it.source) - srcRank(b.it.source) || a.i - b.i);

    for (const { it, i } of padOrder) {
      if (out.length >= n) break;
      const nt = normTitle(it.title);
      if (nt && usedTitles.has(nt)) continue;
      add(i, 'Summary unavailable for this update.', [i]);
    }
  }
  return out;
}

function titleOverlap(a, b) {
  const ta = contentTokens(a), tb = contentTokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const union = ta.size + tb.size - inter;
  return inter >= 3 && union ? inter / union : 0;
}

/**
 * Cross-section deduplication: eliminates both exact-URL duplicates and semantic
 * near-duplicates (title token Jaccard >= 0.40 with >= 3 shared tokens) across tabs,
 * then trims each section to its display target so backup picks promote cleanly.
 */
export function dedupeAcross(tabs, micro, targets = null) {
  const seenLinks = new Set();
  const seenTitles = [];
  const sweep = (list, limit) => {
    const out = [];
    for (const it of Array.isArray(list) ? list : []) {
      if (!it.link || seenLinks.has(it.link)) continue;
      const cmpTitle = it.feedTitle || it.title;
      if (seenTitles.some(prev => titleOverlap(prev, cmpTitle) >= 0.40)) continue;
      seenLinks.add(it.link);
      seenTitles.push(cmpTitle);
      out.push(it);
      if (limit && out.length >= limit) break;
    }
    return out;
  };
  tabs.world.items       = sweep(tabs.world.items, targets?.world);
  tabs.india.immigration = sweep(tabs.india.immigration, targets?.immigration);
  tabs.india.items       = sweep(tabs.india.items, targets?.india);
  tabs.finance.items     = sweep(tabs.finance.items, targets?.finance);
  micro.ai               = sweep(micro.ai, targets?.ai);
  tabs.local.items       = sweep(tabs.local.items, targets?.local);
  tabs.local.stlouis     = sweep(tabs.local.stlouis, targets?.stlouis);
}

function extractToolInput(msg, toolName) {
  const block = (msg?.content || []).find(b => b.type === 'tool_use' && b.name === toolName);
  if (!block || typeof block.input !== 'object') {
    throw new Error(`model did not return expected tool "${toolName}"`);
  }
  return block.input;
}

export function validateDigest(d) {
  assert.ok(d.generatedAt, 'missing generatedAt');
  const w = d.weather;
  if (w !== null) {
    assert.ok(w && typeof w === 'object', 'weather must be an object or null');
    for (const k of ['high', 'low', 'highC', 'lowC', 'precip', 'wind']) assert.equal(typeof w[k], 'number', `weather.${k} not a number`);
    for (const k of ['sunrise', 'sunset']) assert.ok(w[k], `weather.${k} missing`);
    if (w.now !== undefined && w.now !== null) assert.equal(typeof w.now, 'number', 'weather.now not a number');
    if (w.alerts !== undefined) {
      assert.ok(Array.isArray(w.alerts), 'weather.alerts not an array');
      for (const a of w.alerts) assert.ok(a.event, 'alert missing event');
    }
  }
  if (d.watch !== undefined) {
    assert.ok(Array.isArray(d.watch) && d.watch.length <= 3, 'watch must be an array of <=3');
    for (const x of d.watch) assert.ok(typeof x === 'string' && x.trim(), 'watch entry empty');
  }
  const check = (items, n, name) => {
    assert.ok(Array.isArray(items) && items.length <= n, `${name} expected <= ${n} items, got ${items?.length}`);
    for (const it of items) {
      assert.ok(it.title, `${name} item missing title`);
      assert.ok(/^https?:\/\//.test(it.link || ''), `${name} item missing valid link`);
      assert.ok(it.summary, `${name} item missing summary`);
      assert.ok(Array.isArray(it.sources) && it.sources.length >= 1, `${name} item missing sources`);
      for (const s of it.sources) assert.ok(/^https?:\/\//.test(s.link || ''), `${name} source missing valid link`);
    }
  };
  check(d.tabs.local.items, 5, 'local');
  check(d.tabs.local.stlouis, 3, 'stlouis');
  check(d.tabs.world.items, 5, 'world');
  check(d.tabs.india.items, 5, 'india');
  check(d.tabs.india.immigration, 3, 'immigration');
  check(d.tabs.finance.items, 5, 'finance');
  const quotes = d.tabs.finance.quotes;
  if (quotes !== undefined) {
    assert.ok(Array.isArray(quotes), 'finance.quotes not an array');
    for (const q of quotes) {
      assert.ok(q.symbol && q.name, 'quote missing symbol/name');
      assert.equal(typeof q.price, 'number', 'quote price not a number');
      assert.equal(typeof q.changePct, 'number', 'quote changePct not a number');
    }
  }
  check(d.micro.ai || [], 5, 'micro ai');
  assert.ok(d.micro.theme, 'micro.theme missing');
  assert.ok(d.micro.cards.length >= 3, 'micro needs >=3 cards');
  for (const c of d.micro.cards) assert.ok(c.title && c.insight && c.takeaway, 'micro card incomplete');
}

export async function applyBriefsToSelections(client, sectionsMeta, quotes, marketClosed) {
  // Build compact batch inputs referencing exact selected items by prefixed ID.
  const batchEntries = [];
  const lookup = new Map();
  for (const { sec, items, pool } of sectionsMeta) {
    const pfx = POOL_PREFIX[sec];
    for (const it of items) {
      const meta = PICK_META.get(it);
      if (!meta) continue;
      const id = `${pfx}${meta.poolIdx}`;
      const poolItem = pool[meta.poolIdx];
      const corrTitles = (it.sources || [])
        .map(s => s.source !== poolItem.source ? s.source : null)
        .filter(Boolean);
      const extraTitles = (Array.isArray(meta.extraIdxs) ? meta.extraIdxs : [])
        .map(raw => {
          const m = new RegExp(`^${pfx}(\\d+)$`, 'i').exec(String(raw || ''));
          const k = m ? Number(m[1]) : Number(raw);
          return Number.isInteger(k) && k !== meta.poolIdx && pool[k] ? `${pool[k].title} (${pool[k].source})` : '';
        })
        .filter(Boolean);
      const entry = {
        id,
        section: sec,
        title: poolItem.title,
        source: poolItem.source,
        snippet: poolItem.snippet || '',
        corroboratingTitles: extraTitles.length ? extraTitles : corrTitles,
        targetItem: it,
        poolItem,
      };
      batchEntries.push(entry);
      lookup.set(id, entry);
    }
  }

  if (!batchEntries.length) return;
  const mid = Math.ceil(batchEntries.length / 2);
  const batches = [batchEntries.slice(0, mid), batchEntries.slice(mid)].filter(b => b.length);

  // allSettled: one failed batch costs its summaries, not the whole briefing.
  const settled = await Promise.allSettled(batches.map(async (batch, idx) => {
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 4500,
      tools: [BRIEFS_TOOL],
      tool_choice: { type: 'tool', name: 'write_briefs' },
      messages: [{ role: 'user', content: buildSummaryPrompt(batch, quotes, marketClosed) }],
    });
    const out = extractToolInput(msg, 'write_briefs');
    console.log(`  summary batch ${idx + 1}/${batches.length}: ${(out.briefs || []).length}/${batch.length} briefs`);
    return out.briefs || [];
  }));
  for (const s of settled) if (s.status === 'rejected') console.warn(`summary batch failed (feed titles kept): ${s.reason?.message || s.reason}`);
  const results = settled.filter(s => s.status === 'fulfilled').map(s => s.value);

  for (const brief of results.flat()) {
    const id = String(brief?.id || '').trim().toUpperCase();
    const entry = lookup.get(id);
    if (!entry) continue;
    const headline = cleanHeadline(brief.headline);
    const summary = String(brief.summary ?? '').trim();
    if (summary && coherent(`${headline} ${summary}`, entry.poolItem)) {
      if (headline) entry.targetItem.title = headline;
      entry.targetItem.summary = summary;
    } else if (summary) {
      console.warn(`desynced prose for pick [${id}]: "${(headline || summary).slice(0, 60)}"`
        + ` != "${entry.poolItem.title.slice(0, 60)}" — falling back to the feed title`);
    }
  }
}

async function main() {
  if (process.argv.includes('--selfcheck')) {
    validateDigest(JSON.parse(readFileSync(OUT, 'utf8')));
    console.log('selfcheck OK:', OUT);
    return;
  }

  const dry = process.argv.includes('--dryrun');
  const apiKey = process.env.ANTHROPIC_API_KEY;
  assert.ok(apiKey || dry, 'ANTHROPIC_API_KEY not set');

  const dayOfYear = Math.floor((Date.now() - Date.UTC(new Date().getUTCFullYear(), 0, 0)) / 864e5);
  const theme = THEMES[dayOfYear % THEMES.length];

  const pool = (name, urls, age) =>
    withDeadline(fetchPool(name, urls, age), FETCH_DEADLINE_MS, [], `pool ${name}`);
  const [local, stlouis, world, india, immigration, finance, ai, weather, markets, prevDigest] = await Promise.all([
    pool('local', FEEDS.local), pool('stlouis', FEEDS.stlouis), pool('world', FEEDS.world),
    pool('india', FEEDS.india), pool('immigration', FEEDS.immigration, STANDING_MAX_AGE_DAYS),
    pool('finance', FEEDS.finance), pool('ai', FEEDS.ai),
    withDeadline(fetchWeather(), 20000, null, 'weather'),
    fetchMarkets(),
    fetchPreviousDigest(),
  ]);
  const pools = { local, stlouis, world, india, immigration, finance, ai };
  for (const [k, v] of Object.entries(pools)) if (!v.length) console.warn(`empty pool: ${k} (all feeds failed this run)`);
  assert.ok(local.length, 'primary pool (local) empty — aborting rather than publishing an empty briefing');

  const marketClosed = isMarketClosed();

  if (dry) {
    let total = 0;
    for (const [name, p] of Object.entries(pools)) {
      const bySrc = {};
      for (const it of p) bySrc[it.source] = (bySrc[it.source] || 0) + 1;
      const share = Math.max(0, ...Object.values(bySrc)) / (p.length || 1);
      const ages = p.map(i => new Date(i.isoDate).getTime()).filter(Number.isFinite);
      const hours = ages.length ? (Math.max(...ages) - Math.min(...ages)) / 3.6e6 : 0;
      total += p.length;
      console.log(`\n${name}: ${p.length} candidates, ${Object.keys(bySrc).length} outlets, `
        + `top outlet ${(share * 100).toFixed(0)}%, span ${hours.toFixed(1)}h`);
      if (share > 0.6) console.warn(`  WARN ${name}: one outlet holds ${(share * 100).toFixed(0)}% — pool is crowded`);
    }
    console.log(`\nTOTAL candidates the model would see: ${total}`);
    console.log(weather
      ? `weather: ${weather.now ?? '?'}°F now, high ${weather.high}, ${weather.alerts.length} active alert(s) @ ${PLACE}`
      : 'weather: unavailable (non-fatal)');
    for (const a of weather?.alerts || []) console.log(`  ALERT ${a.severity}: ${a.event}`);
    console.log(`markets (${marketClosed ? 'closed' : 'open'}): ${markets.map(m => `${m.symbol} ${m.changePct >= 0 ? '+' : ''}${m.changePct}%`).join(', ') || 'none'}`);
    console.log(`previous digest loaded: ${prevDigest?.generatedAt || 'none'}`);
    return;
  }

  console.log(`pools ready (${Object.values(pools).reduce((a, p) => a + p.length, 0)} candidates); calling model (stage 1: select)`);
  const t0 = Date.now();
  const client = new Anthropic({
    apiKey,
    timeout: 180000,
    maxRetries: 1,
  });

  const selMsg = await client.messages.create({
    model: MODEL,
    max_tokens: 4500,
    tools: [SELECTION_TOOL],
    tool_choice: { type: 'tool', name: 'publish_selection' },
    messages: [{ role: 'user', content: buildSelectionPrompt(pools, theme, markets, marketClosed, prevDigest) }],
  });
  const r = extractToolInput(selMsg, 'publish_selection');
  console.log(`stage 1 replied in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  // Resolve up to target + 2 ranked picks per pool so semantic dedupeAcross promotes clean backups.
  const digest = {
    generatedAt: new Date().toISOString(),
    location: PLACE,
    weather,
    watch: (Array.isArray(r.watch) ? r.watch : []).map(w => String(w).trim()).filter(Boolean).slice(0, 3),
    tabs: {
      local: {
        items: resolvePicks(local, r.local, TARGETS.local + 2, { prefix: POOL_PREFIX.local, skipLowTrustPad: true }),
        stlouis: resolvePicks(stlouis, r.stlouis, TARGETS.stlouis + 2, { prefix: POOL_PREFIX.stlouis, skipLowTrustPad: true }),
      },
      world: {
        items: resolvePicks(world, r.world, TARGETS.world + 2, { prefix: POOL_PREFIX.world, skipLowTrustPad: true }),
      },
      india: {
        items: resolvePicks(india, r.india, TARGETS.india + 2, { prefix: POOL_PREFIX.india, skipLowTrustPad: true }),
        immigration: resolvePicks(immigration, r.immigration, TARGETS.immigration + 2, {
          prefix: POOL_PREFIX.immigration, allowShort: Boolean((r.immigration || []).length), skipLowTrustPad: true,
        }),
      },
      finance: {
        items: resolvePicks(finance, r.finance, TARGETS.finance + 2, { prefix: POOL_PREFIX.finance, skipLowTrustPad: true }),
        quotes: markets,
        quotesClosed: marketClosed,
        note: String(r.marketsNote ?? '').trim(),
      },
    },
    micro: {
      ...(r.micro || { theme, cards: [] }),
      ai: resolvePicks(ai, r.ai, TARGETS.ai + 2, { prefix: POOL_PREFIX.ai, skipLowTrustPad: true }),
    },
  };

  dedupeAcross(digest.tabs, digest.micro, TARGETS);

  // Stage 2: write grounded headlines & summaries for only the final <= 31 selected stories.
  const t1 = Date.now();
  await applyBriefsToSelections(client, [
    { sec: 'local', items: digest.tabs.local.items, pool: local },
    { sec: 'stlouis', items: digest.tabs.local.stlouis, pool: stlouis },
    { sec: 'world', items: digest.tabs.world.items, pool: world },
    { sec: 'india', items: digest.tabs.india.items, pool: india },
    { sec: 'immigration', items: digest.tabs.india.immigration, pool: immigration },
    { sec: 'finance', items: digest.tabs.finance.items, pool: finance },
    { sec: 'ai', items: digest.micro.ai, pool: ai },
  ], markets, marketClosed);
  console.log(`stage 2 replied in ${((Date.now() - t1) / 1000).toFixed(1)}s`);

  validateDigest(digest);
  writeFileSync(OUT, JSON.stringify(digest, null, 2));
  console.log(`wrote ${OUT} @ ${digest.generatedAt} (theme: ${theme})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => { console.log('done'); process.exit(0); },
    err => { console.error(err); process.exit(1); },
  );
}
