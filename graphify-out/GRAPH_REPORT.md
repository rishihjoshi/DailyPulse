# Graph Report - BriefVault  (2026-12-03)

## Corpus Check
- Corpus is ~26,471 words - fits in a single context window. You may not need a graph.

## Summary
- 288 nodes · 463 edges · 13 communities (12 shown, 1 thin omitted)
- Extraction: 93% EXTRACTED · 6% INFERRED · 0% AMBIGUOUS · INFERRED: 30 edges (avg confidence: 0.82)
- Token cost: 190,378 input · 0 output

## Community Hubs (Navigation)
- Digest Build Pipeline
- PWA Rendering & State
- Brand Voice & App Shell
- Digest Build Workflow
- Package & npm Scripts
- Hero Art & App Icons
- PWA Web Manifest
- Schedule Gate & E2E Tests
- CI Test Workflow
- Vercel Deploy Config
- USA Tab Banner
- India Tab Banner
- Service Worker Cache

## God Nodes (most connected - your core abstractions)
1. `esc()` - 13 edges
2. `main()` - 13 edges
3. `renderTab()` - 12 edges
4. `show()` - 12 edges
5. `init()` - 11 edges
6. `fetchPool()` - 9 edges
7. `steps` - 8 edges
8. `runBuild()` - 8 edges
9. `loadDigest()` - 8 edges
10. `resolvePicks()` - 8 edges

## Surprising Connections (you probably didn't know these)
- `Editorial type (Newsreader / Roboto, display=swap)` --conceptually_related_to--> `Calm, trustworthy morning editor personality`  [INFERRED]
  docs/index.html → BRAND.md
- `Vercel deploy (vercel.json, static docs/)` --references--> `index.html app shell`  [INFERRED]
  README.md → docs/index.html
- `Style rules (sentence case, no exclamation, en dash, blame-free errors)` --rationale_for--> `Loading your briefing… message`  [INFERRED]
  BRAND.md → docs/index.html
- `Terminology table (briefing not feed/digest, Top Story, Learn)` --rationale_for--> `Bottom nav (local, world, india, finance, micro, history)`  [INFERRED]
  BRAND.md → docs/index.html
- `Bottom nav (local, world, india, finance, micro, history)` --implements--> `Tabs: USA, World, India, Finance, Learn`  [INFERRED]
  docs/index.html → README.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Scheduled digest build pipeline** — readme_build_digest_workflow, readme_build_digest_script, readme_rss_news_pools, readme_open_meteo_weather, readme_market_quotes, readme_claude_ranking_call, readme_digest_json [EXTRACTED 1.00]
- **Story selection quality controls** — readme_per_feed_cap, readme_age_windows, readme_dryrun_diversity_report, readme_model_written_headlines [INFERRED 0.85]
- **Animated 640x360 section tab banners** — docs_finance_banner_market_pulse_banner, docs_micro_banner_daily_lesson_banner, docs_world_globe_world_news_globe [INFERRED 0.85]
- **PWA icon set** — docs_icons_icon_pulse_mark, docs_icons_icon_maskable_maskable_icon, docs_icons_apple_touch_icon_apple_touch_icon [INFERRED 0.95]

## Communities (13 total, 1 thin omitted)

### Community 0 - "Digest Build Pipeline"
Cohesion: 0.06
Nodes (60): applyBriefsToSelections(), BRIEFS_TOOL, buildSelectionPrompt(), buildSummaryPrompt(), byNewest(), cleanHeadline(), coherent(), collapseSyndications() (+52 more)

### Community 1 - "PWA Rendering & State"
Cohesion: 0.09
Nodes (53): allLinks(), applyTheme(), archiveBanner(), backToLive(), computeNew(), diffNew(), digestAtSha(), esc() (+45 more)

### Community 2 - "Brand Voice & App Shell"
Cohesion: 0.07
Nodes (23): DailyPulse Brand Voice, Terminology table (briefing not feed/digest, Top Story, Learn), index.html app shell, Bottom nav (local, world, india, finance, micro, history), Manual build button (#build-btn), Loading your briefing… message, Theme toggle (#theme-btn), Update banner (#update-banner) (+15 more)

### Community 3 - "Digest Build Workflow"
Cohesion: 0.07
Nodes (29): runs-on, steps, timeout-minutes, concurrency, cancel-in-progress, group, ANTHROPIC_API_KEY, GH_TOKEN (+21 more)

### Community 4 - "Package & npm Scripts"
Cohesion: 0.13
Nodes (16): dependencies, @anthropic-ai/sdk@^0.68.0, rss-parser@^3.13.0, description, name, private, scripts, build (+8 more)

### Community 5 - "Hero Art & App Icons"
Cohesion: 0.16
Nodes (14): Market Pulse Finance Banner, DailyPulse PWA, GitHub Actions build (zero-cost API), DailyPulse Hero Banner (app mockup), Offline Ready, Section tabs (USA, World, India, Finance, Learn), St. Louis Metro & National Briefing, Why it matters story annotation (+6 more)

### Community 6 - "PWA Web Manifest"
Cohesion: 0.12
Nodes (15): background_color, categories, description, display, display_override, icons, id, lang (+7 more)

### Community 7 - "Schedule Gate & E2E Tests"
Cohesion: 0.17
Nodes (6): CENTRAL_TZ, centralParts(), shouldRunAtCentralMorning(), DIGEST, els, csv

### Community 8 - "CI Test Workflow"
Cohesion: 0.13
Nodes (14): jobs, test, name, on, pull_request, push, branches, branches (+6 more)

### Community 9 - "Vercel Deploy Config"
Cohesion: 0.25
Nodes (7): buildCommand, data, framework, git, deploymentEnabled, outputDirectory, $schema

### Community 10 - "USA Tab Banner"
Cohesion: 0.33
Nodes (7): Waving American Flag, USA General News Hero Banner, Decorative Market/Data Overlay (AI-generated pseudo-text), New York City Skyline (Empire State Building), Title: USA GENERAL NEWS - Latest Headlines & Reports, US Capitol Dome, USA Tab (DailyPulse PWA)

### Community 11 - "India Tab Banner"
Cohesion: 0.40
Nodes (6): Possibly AI-generated / composited photo, Ashoka Chakra, India Tab Hero Banner (india-flag.jpg), India Gate, New Delhi, DailyPulse India Tab, Indian National Flag (Tiranga)

## Ambiguous Edges - Review These
- `India Tab Hero Banner (india-flag.jpg)` → `Possibly AI-generated / composited photo`  [AMBIGUOUS]
  docs/india-flag.jpg · relation: conceptually_related_to
- `USA General News Hero Banner` → `Decorative Market/Data Overlay (AI-generated pseudo-text)`  [AMBIGUOUS]
  docs/usa-news.jpg · relation: references

## Knowledge Gaps
- **19 isolated node(s):** `Open-Meteo weather + NWS alerts (keyless)`, `Market quotes (Yahoo chart, Stooq fallback, ETF proxies)`, `Stale briefing flag + failed-build issue`, `npm run dryrun pool diversity report`, `APP_VERSION / CACHE_NAME sync` (+14 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 117 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **1 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Are the 3 inferred relationships involving `init()` (e.g. with `app.js` and `refreshIfStale()`) actually correct?**
  _`init()` has 3 INFERRED edges - model-reasoned connections that need verification._
- **What connects `Open-Meteo weather + NWS alerts (keyless)`, `Market quotes (Yahoo chart, Stooq fallback, ETF proxies)`, `Stale briefing flag + failed-build issue` to the rest of the system?**
  _19 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Digest Build Pipeline` be split into smaller, more focused modules?**
  _Cohesion score 0.061507936507936505 - nodes in this community are weakly interconnected._
- **Should `PWA Rendering & State` be split into smaller, more focused modules?**
  _Cohesion score 0.09415584415584416 - nodes in this community are weakly interconnected._
- **Should `Brand Voice & App Shell` be split into smaller, more focused modules?**
  _Cohesion score 0.06890756302521009 - nodes in this community are weakly interconnected._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `India Tab Hero Banner (india-flag.jpg)` and `Possibly AI-generated / composited photo`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **What is the exact relationship between `USA General News Hero Banner` and `Decorative Market/Data Overlay (AI-generated pseudo-text)`?**
  _Edge tagged AMBIGUOUS (relation: references) - confidence is low._