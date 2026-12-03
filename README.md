# DailyPulse

![DailyPulse — daily editorial briefings](docs/hero.svg)

Personal daily-briefing PWA: one editorial briefing every morning at **5:30 AM Central**,
spanning US & local news, world events, India, and markets. Editorial-light, newspaper-style,
installable, offline-capable. Six tabs:

1. **USA** — the day's weather + 5 ranked US national stories, plus a **St. Louis Metro** subsection
2. **World** — 5 ranked world stories
3. **India** — 5 ranked India stories + a dedicated **US–India immigration** section
4. **Finance** — index quotes (S&P/Nasdaq/Dow, India, world via ETF proxies) + 5 ranked markets stories
5. **Learn** — 3–5 original microlearning cards on a theme that rotates daily + an **AI News** section with 5 ranked AI stories
6. **History** — every past briefing, from the `data` branch's commit history, plus a **↻ Build now** button

The USA tab also closes with **Three things to watch** (3 forward-looking lines), and Finance carries a
short **markets note** synthesising oil, stocks and one other pressure.

## How it works

A scheduled **GitHub Action** (`.github/workflows/build-digest.yml`) runs `scripts/build-digest.mjs`, which:

1. fetches free **RSS** feeds for the seven news pools (`rss-parser`; direct publisher feeds plus Google
   News, which is throttled to 2 concurrent requests with jittered retries),
2. fetches **Open-Meteo** weather + **NWS alerts** and **market quotes** from Yahoo's chart endpoint, Stooq as
   fallback (all keyless). Weather is non-fatal: if it fails the briefing ships with
   "Weather temporarily unavailable" rather than stale numbers,
3. drops junk and off-topic items, collapses syndicated wire reprints, and ranks sources by trust,
4. calls Claude (Haiku) in **two stages**, both with forced tool output:
   - **select**: one call sees every pool under globally unique IDs (`L0`, `S0`, `W0`, `I0`, `M0`, `F0`, `A0`)
     and returns ranked picks + 2 backups per section, the markets note, watch list and microlearning
     cards. It is also shown the previous briefing as "recently covered" so it skips unchanged repeats;
   - **write**: grounded headlines and summaries for only the selected stories, in two parallel batches.
     A failed batch keeps the feed titles instead of failing the build,
5. de-duplicates across tabs (same link or near-identical title), promoting backups, and checks each
   summary actually matches its story (`coherent()`),
6. publishes the result as `digest.json` to the repo's **`data` branch** (via the contents API).

Decoupling the data onto its own branch means a content refresh **never redeploys the app** —
`main` only changes when code changes. The browser fetches `digest.json` from the `data` branch
over GitHub raw; it never holds an API key and makes no AI calls. The service worker caches the
shell and last digest for offline use, shows an **update prompt** when a new version ships, and the
header flags the briefing as **stale** once it is over 30 hours old. A failed build opens a tracking
**issue** automatically.

```
Scheduled Action (5:30 AM CT gate) ─┐
↻ → GitHub "Run workflow" ──────────┴→ build digest → PUT to `data` branch (Vercel ignores it)
                                                              ↓
Deployed app (on main) → fetch raw.githubusercontent.com/.../data/digest.json
```

### The 5:30 AM schedule

GitHub cron is UTC-only, so the workflow fires at **10:30 and 11:30 UTC** and
`scripts/schedule-gate.mjs` lets exactly one of them through: 10:30 UTC is 5:30 AM in summer (CDT),
11:30 UTC is 5:30 AM in winter (CST). The gate skips a slot that is before 5:15 AM Central or when
today's briefing already exists, so the 11:30 slot also recovers a dropped 10:30 one. A
`concurrency` group queues overlapping runs instead of running them in parallel.

GitHub does **not** start scheduled runs on time — past runs started 3–9 hours late. The gate makes
a late run correct (one briefing a day), not early; use **↻ Build now** when you want one immediately.

### Build now (manual run from the app)

On the **History** tab, the ↻ button in the header opens the **Build daily digest** workflow on
GitHub; tap **Run workflow** there (a `workflow_dispatch`, which skips the 5:30 gate). The app holds
no GitHub token: starting a workflow needs one, and a static PWA has nowhere safe to keep it.

While the icon spins, the app polls GitHub's public commits API for a new commit to `digest.json` on
the `data` branch (every 20s for up to 8 minutes, well inside the 60 requests/hour keyless limit),
then loads the digest at that commit, which bypasses raw.githubusercontent's 5-minute cache. When it
lands (~1 minute after the run starts) the app jumps to the USA tab and shows a toast.

## Deploy (Vercel)

`vercel.json` serves the static `docs/` folder with no build step and disables deploys for the
`data` branch. Point a Vercel project at the repo; production is `main`. (GitHub Pages from `/docs`
also works as an alternative static host.)

## Setup

1. Push to a GitHub repo (public — the app fetches the digest from GitHub raw, which needs public + CORS).
2. **Settings → Secrets and variables → Actions** → add `ANTHROPIC_API_KEY`. (Weather and market quotes are keyless.)
3. Connect the repo to **Vercel** (or enable **Pages** from `/docs`).
4. **Actions** tab → run **Build daily digest** once via *Run workflow* to create the `data` branch and real data.

## Local development

```bash
npm install
npm test                                      # unit + render + schedule + browser-flow e2e, then digest self-check
npm run check                                 # validate the committed seed digest shape
npm run dryrun                                # all fetches, no Claude call: pool diversity report
ANTHROPIC_API_KEY=sk-ant-... npm run build    # do a real build (writes docs/data/digest.json locally)
npm run serve                                 # http://localhost:3000  (do NOT open via file://)
```

## Notes / tuning

- **Weather** is St. Charles, MO (lat/lon + `PLACE` in `build-digest.mjs`), with current conditions and
  active **NWS alerts** (keyless, `api.weather.gov`); a severe alert renders above the news. The
  St. Louis Metro *news* feed is separate and still metro-wide.
- **Story selection**: feeds are capped **per feed** (`PER_FEED_CAP`), not per pool. Capping after the
  merge let the chattiest feed take the whole pool — measured at 14 of 15 India slots from one outlet
  over an 18-minute window, which is how the DeepSeek federal ban and the Sudan strike went unbriefed.
  Run `npm run dryrun` to see pool size, outlet share and time span per pool without an API call; it
  warns when one outlet holds >60% of a pool.
- **Feeds**: St. Louis (KSDK, KMOV, FOX 2, STLPR), AI (Ars Technica, MIT Technology Review, OpenAI,
  Hugging Face) and finance (CNBC, MarketWatch, Livemint) have direct publisher feeds, so a Google News
  outage no longer empties a section (it emptied St. Louis and AI on Nov 28–29). TechCrunch was dropped:
  it returns 403 to CI runners. Federal Register queries are scoped to DHS (H-1B) and DOL (PERM), and
  off-topic notices are filtered out of `immigration`.
- **Source trust** (`srcRank`, lower wins the primary link): `0` free/primary (AP, Reuters, BBC, NPR,
  Federal Register, USCIS…), `1` unknown, `2` paywalled (NYT, WSJ, FT, Bloomberg…), `3` content mills and
  stock-tip sites (`LOW_TRUST_SRC`). Unknown deliberately ranks above paywalled, so the primary link stays
  freely readable.
- **Age windows** differ by pool: news pools keep the last `NEWS_MAX_AGE_DAYS` (4), because broad
  Google News keyword queries otherwise return correctly-dated but evergreen vendor content
  (research notes, conference notices, partner hires) months old. `immigration` uses
  `STANDING_MAX_AGE_DAYS` (90) on purpose — it is status tracking, and the rule governing a decision
  today may have been finalized weeks ago. It may show fewer than 3 items rather than pad with filler.
  Undated items are always dropped: `new Date('')` is NaN, which makes the recency sort implementation-defined.
- **Headlines** are written by the model from the feed title + snippet (feed titles are often
  procedural live-blog updates); the original is kept as `feedTitle`. Google News titles are split on
  their " - Outlet" suffix so paywall ranking and source credits name the real publisher; items with no
  suffix are credited to "Google News", never the raw search query.
- **Markets**: quotes are US-listed ETF proxies labelled with their ticker; the Finance tab degrades to
  news-only if both quote sources are unreachable. `isMarketClosed` treats weekends, NYSE holidays and
  anything outside 9:30–16:00 ET as closed, and the model is told to frame quotes as the latest session
  close. The 5:30 AM build is always pre-open, so it always says closed. **`NYSE_HOLIDAYS` is hardcoded
  through 2027 — extend it each December.**
- **Version**: keep `APP_VERSION` in `docs/app.js` in sync with `CACHE_NAME` in `docs/sw.js` when shipping a UI change.
- **Code map**: `graphify-out/GRAPH_REPORT.md` / `graph.html` is a knowledge graph of the project (288 nodes,
  13 communities — e.g. Digest Build Pipeline, PWA Rendering & State, Schedule Gate & E2E Tests). Rebuild
  with `/graphify` after large changes.
