# drift.codin.gg

**Silent Terms-of-Service, Pricing Quota & Canary Diff Engine.**
*Simple, Durable, Reliable — zero-database policy and quota surveillance running strictly on GitHub Actions + GitHub Pages.*

---

## 1. Overview & Problem Statement

Cloud vendors, AI providers, payment processors, and developer platforms frequently modify Free-Tier limits, AI data-training opt-out clauses, arbitration waivers, rate limits, and subprocessor lists silently in place without issuing changelog notifications.

`drift.codin.gg` monitors **50 curated high-impact service documents** every 6 hours. Instead of polluting Git history with automated bot commits or maintaining stale `gh-pages` branches, the pipeline hydrates its previous baseline directly over HTTPS from the currently deployed `https://drift.codin.gg` static endpoints, normalizes upstream HTML into canonical **sentence-per-line Markdown**, computes Myers `O(ND)` line and word diffs when SHA-256 hashes mutate, tags high-risk legal/pricing shifts, and deploys updated static artifacts and a canonical `https://drift.codin.gg/feed.xml` Atom feed strictly when real drift occurs.

---

## 2. Core Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    GitHub Actions (6h Cron / Push)                      │
│                  Node.js v26 LTS • Zero Dependencies                    │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │
          ┌─────────────────────────┴─────────────────────────┐
          ▼                                                   ▼
1. Hydrate Live Baseline                            2. Fetch 50 Upstream URLs
GET https://drift.codin.gg/api/v1/state.json        Bounded Pool (Concurrency: 8)
GET https://drift.codin.gg/snapshots/<id>.md        500ms per-host spacing + guards
          │                                                   │
          └─────────────────────────┬─────────────────────────┘
                                    ▼
                    3. Canonical Sentence Normalizer
            Strip DOM noise -> Semantic Line Breaks (1 clause/line)
                         Compute SHA-256 Digest
                                    │
                    ┌───────────────┴───────────────┐
                    ▼                               ▼
          [No SHA-256 Drift]                [SHA-256 Mutated]
       Set should_deploy = false         Myers O(ND) Line + Word Diff
       Exit cleanly in ~15s              Classify Risk Tags (AI, Quota...)
       (Zero Pages rebuilds)             Build dist/ + /feed.xml + API
                                         Deploy via actions/deploy-pages@v4
```

### Architectural Guarantees
* **Zero Database & Zero Bot Commits:** `main` contains only source code and declarative `targets/*.json` manifests. Workflow runs strictly with `contents: read` and deploys directly via `actions/upload-pages-artifact@v3` + `actions/deploy-pages@v4`.
* **Anti-Flap & Challenge Immunity:** If an upstream vendor returns HTTP `403`/`429`/`5xx`, times out, or serves a bot-challenge stub (`< minExpectedChars`), the pipeline logs `FETCH_DEGRADED` and carries forward the live deployed snapshot and SHA-256 verbatim—preventing false-positive alerts or wiped baselines.
* **Cold-Start Safety:** When a brand-new target is added (or on initial `HTTP 404` bootstrap before first deployment), its baseline snapshot is established silently without flooding `/feed.xml` with synthetic "1,000 lines added" creation noise.
* **Zero Runtime Dependencies:** Pure vanilla Node.js v26 ES Modules (`fetch`, `Temporal`, `node:crypto`, `node:test`). `devDependencies` contain exclusively `eslint` and `neostandard`.

---

## 3. Public Static Endpoints (GitHub Pages)

| Endpoint | Format | Description |
| :--- | :--- | :--- |
| `/` | HTML/JS/CSS | Zero-framework timeline, risk filter bar, vendor index & inline word-diff viewer (`#event=<id>` permalinks). |
| `/feed.xml` | Atom 1.0 XML | **Canonical global syndication feed** with autodiscovery and inline `<pre>` unified diff summaries. |
| `/feeds/<category>.xml` | Atom 1.0 XML | Filtered Atom feeds (`ai-policy`, `pricing`, `tos`, `privacy`, `subprocessors`, `acceptable-use`). |
| `/api/v1/state.json` | JSON | Current SHA-256 map, timestamps, and health status for all 50 targets (used for stateless self-hydration). |
| `/api/v1/targets.json` | JSON | Full metadata catalog of all 50 monitored services and current hashes. |
| `/api/v1/changes.json` | JSON | Rolling chronological index of detected drift events (up to 250 latest events). |
| `/api/v1/events/<eventId>.json` | JSON | Immutable Myers `O(ND)` line + word token diff payload for a specific drift event. |
| `/snapshots/<targetId>.md` | Markdown | Latest canonical sentence-per-line normalized baseline for each target. |
| `/badge/<targetId>.svg` | SVG | Embeddable shields-style status badge (e.g., `drift | stable 42d` or `drift | changed 2d ago`). |

---

## 4. Target Manifest Specification (`targets/*.json`)

Targets are grouped across five declarative registries (`targets/ai.json`, `targets/cloud.json`, `targets/fintech.json`, `targets/devtools.json`, `targets/saas.json`):

```json
{
  "group": "cloud",
  "targets": [
    {
      "id": "cloudflare-workers-limits",
      "vendor": "Cloudflare",
      "title": "Cloudflare Workers Platform Limits",
      "category": "pricing",
      "url": "https://developers.cloudflare.com/workers/platform/limits/",
      "extractRootTag": "main",
      "minExpectedChars": 1500,
      "ignorePatterns": [
        "Last updated:\\s+[^\\n]+",
        "cloudflare-ray-[a-z0-9]+"
      ]
    }
  ]
}
```

### Automated Risk Classification Tags
Every mutated diff hunk is scanned for high-impact shifts and tagged automatically:
* `AI_TRAINING` — Model training, fine-tuning rights, opt-out flips, or Customer Content usage changes.
* `PRICING_QUOTA` — Free-tier reductions, overage billing rates, compute/egress quota shifts.
* `RATE_LIMIT` — RPM/TPM throttling, concurrent connection caps, `HTTP 429` enforcement rules.
* `ARBITRATION_WAIVER` — Mandatory arbitration, class-action waivers, governing venue changes.
* `DATA_RETENTION` — Log retention windows, zero-data-retention (ZDR) terms, deletion SLAs.
* `SUBPROCESSOR_ADDED` — Third-party data subprocessor additions or geographic transfer shifts.
* `INDEMNITY_LIABILITY` — Liability cap reductions, indemnification shifts, warranty disclaimers.

---

## 5. Repository Layout

```text
drift.codin.gg/
├── .github/
│   └── workflows/
│       └── deploy.yml          # Stateless 6h cron + push CI gate + direct Pages deployment
├── targets/                    # 50 curated service manifests across 5 domain files
│   ├── ai.json
│   ├── cloud.json
│   ├── fintech.json
│   ├── devtools.json
│   └── saas.json
├── public/
│   ├── CNAME                   # drift.codin.gg
│   ├── index.html              # Editorial UI shell + /feed.xml Atom autodiscovery link
│   ├── style.css               # Swiss typographic grid, risk pills & diff viewer styles
│   └── app.js                  # Client-side timeline filter, search & word-diff renderer
├── src/
│   ├── schema.js               # Target manifest schema & uniqueness validator
│   ├── state.js                # Live https://drift.codin.gg state/snapshot hydrator (cache-busted)
│   ├── fetcher.js              # Node 26 fetch pool (concurrency=8, 500ms host spacing, guards)
│   ├── normalize.js            # HTML root scoping -> boilerplate removal -> 1-sentence/line Markdown
│   ├── diff.js                 # Zero-dep Myers O(ND) line + inline word token diff engine
│   ├── classify.js             # Clause risk classifier (AI_TRAINING, PRICING_QUOTA, etc.)
│   ├── feeds.js                # RFC 4287 Atom 1.0 (/feed.xml) & Temporal SVG badge generator
│   ├── runner.js               # Stateless pipeline orchestrator + GITHUB_OUTPUT should_deploy flag
│   ├── verify.js               # CLI target readiness & back-to-back hash stability auditor
│   └── build.js                # Compiles dist/ static site, JSON API, snapshots, badges & feeds
├── test/
│   ├── schema.test.js
│   ├── state.test.js
│   ├── fetcher.test.js
│   ├── normalize.test.js
│   ├── diff.test.js
│   ├── classify.test.js
│   ├── feeds.test.js
│   ├── runner.test.js
│   └── build.test.js
├── eslint.config.js
└── package.json
```

---

## 6. Local Development & Operations

Requires **Node.js v26.0.0+** (`npm` only).

```bash
# Install lint dependencies (eslint + neostandard only)
npm ci

# Run neostandard linter
npm run lint

# Run unit & integration suite (>= 95% line and function coverage gate)
npm test

# Audit all 50 configured target URLs for HTTP 200, minExpectedChars & deterministic SHA-256 stability
npm run verify

# Execute full stateless monitor + static dist/ build locally (hydrating against https://drift.codin.gg)
npm run build
```

---

## 7. Project Backlog

### Milestone 1 — v0.1.0 PoC (Active Scope)
- [ ] **M1.1 Project Scaffold & Tooling:** Configure `package.json` (`type: "module"`, `node >= 26.0.0`), `eslint.config.js` (`neostandard`), `.nojekyll`, and `public/CNAME` (`drift.codin.gg`).
- [ ] **M1.2 Target Schema & 50-Service Registry:** Implement `src/schema.js` validator and populate `targets/{ai,cloud,fintech,devtools,saas}.json` with the 50 verified static-HTML targets.
- [ ] **M1.3 Deterministic Sentence-Per-Line Normalizer:** Implement `src/normalize.js` with root tag extraction, `<script>`/`<nav>`/`<footer>` stripping, tracking query-param cleanup, abbreviation-safe sentence splitting, and `ignorePatterns` scrubbing.
- [ ] **M1.4 Myers `O(ND)` Diff & Clause Risk Tagger:** Implement `src/diff.js` (line hunks + inline word tokens) and `src/classify.js` (7 risk categories).
- [ ] **M1.5 Live-Site State Hydrator & Bounded Fetcher:** Implement `src/state.js` (hydrating `state.json`, `changes.json`, historical events, and `.md` baselines from `https://drift.codin.gg` with cold-start `404` grace) and `src/fetcher.js` (concurrency 8, per-host pacing, anti-flap guards).
- [ ] **M1.6 Canonical `/feed.xml`, Static JSON API & SVG Badges:** Implement `src/feeds.js` and `src/build.js` using Node.js v26 `Temporal` for elapsed-day badge calculations and RFC 4287 Atom serialization.
- [ ] **M1.7 Zero-Framework Editorial Diff UI:** Build `public/{index.html,style.css,app.js}` featuring category/risk filters, vendor search, side-by-side or unified inline word diffs, `#event=<id>` deep links, and `/feed.xml` subscription CTA.
- [ ] **M1.8 Verification CLI & >= 95% Coverage Gate:** Implement `src/verify.js` and comprehensive `node:test` suites covering every edge case.
- [ ] **M1.9 Stateless GitHub Actions Workflow:** Configure `.github/workflows/deploy.yml` with `should_deploy` short-circuiting on idle 6-hour cron runs and direct deployment to GitHub Pages.

### Milestone 2 — v0.2.0 Post-PoC Enhancements (Future)
- [ ] **M2.1 Raw Text & Markdown Native Sources:** First-class `format: "markdown" | "json"` target mode for vendors publishing `llms.txt`, raw GitHub legal repos, or JSON pricing manifests.
- [ ] **M2.2 Wayback Machine Fallback Archiver:** Trigger asynchronous `web.archive.org/save/<url>` pings whenever genuine SHA-256 drift is detected so third-party timestamped proof exists alongside `drift.codin.gg`.
- [ ] **M2.3 Per-Vendor Atom Feeds:** Generate individual `/feeds/vendors/<vendor-slug>.xml` feeds in addition to `/feed.xml` and `/feeds/<category>.xml`.
- [ ] **M2.4 OPML & JSON Feed 1.1 Export:** Add `/feed.json` alongside `/feed.xml` for modern webhook bridges.
- [ ] **M2.5 Historical Archive Compaction:** Partition older events beyond the 250-event rolling window into `/api/v1/archive/<YYYY>.json` indexes so asset size stays flat over 10+ years.
