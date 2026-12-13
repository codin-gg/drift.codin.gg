# drift.codin.gg

**Silent Terms-of-Service, Pricing Quota & Canary Diff Engine (v0.2.0).**
*Simple, Durable, Reliable — zero-database policy and quota surveillance running strictly on GitHub Actions + GitHub Pages.*

---

## 1. Overview & Problem Statement

Cloud vendors, AI providers, payment processors, and developer platforms frequently modify Free-Tier limits, AI data-training opt-out clauses, arbitration waivers, rate limits, and subprocessor lists silently in place without issuing changelog notifications.

`drift.codin.gg` monitors **50 curated high-impact service documents** across **26 vendors** every 6 hours. Instead of polluting Git history with automated bot commits or maintaining stale `gh-pages` branches, the pipeline hydrates its previous baseline directly over HTTPS from the currently deployed `https://drift.codin.gg` static endpoints, normalizes upstream HTML, native Markdown (`llms.txt` / `.md`), or JSON/OpenAPI into canonical **sentence-per-line Markdown**, computes Myers `O(ND)` line and word diffs when SHA-256 hashes mutate, extracts numeric quota/pricing deltas and severity tiers, chains tamper-evident Merkle hashes with Wayback Machine archival, and deploys updated static artifacts strictly when real drift occurs.

---

## 2. Core Architecture (v2)

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    GitHub Actions (6h Cron / Push)                      │
│                  Node.js v26 LTS • Zero Dependencies                    │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │
          ┌─────────────────────────┴─────────────────────────┐
          ▼                                                   ▼
1. Hydrate Live Baseline + Shards                   2. Fetch 50 Upstream URLs
GET https://drift.codin.gg/api/v1/state.json        Bounded Pool (Concurrency: 8)
GET https://drift.codin.gg/api/v1/archive/*.json    ETag / 304 + 500ms host spacing
          │                                                   │
          └─────────────────────────┬─────────────────────────┘
                                    ▼
                    3. Multi-Format Canonical Normalizer
             HTML / Markdown (.md) / JSON -> 1 clause per line
                         Compute SHA-256 Digest
                                    │
                    ┌───────────────┴───────────────┐
                    ▼                               ▼
          [304 or Same SHA-256]             [SHA-256 Mutated]
       Set should_deploy = false         Myers O(ND) Line + Word Diff
       Exit cleanly in ~10s              Risk Tags + Numeric Delta Impact
       (Zero Pages rebuilds)             Merkle Hash Chain + Wayback Ping
                                         Build dist/ + Atom/JSON/OPML
                                         Deploy via actions/deploy-pages@v4
```

### Architectural Guarantees
* **Zero Database & Zero Bot Commits:** `main` contains only source code and declarative `targets/*.json` manifests. Workflows run strictly with `contents: read` and deploy directly via `actions/upload-pages-artifact@v3` + `actions/deploy-pages@v4`.
* **Anti-Flap, Failover & Conditional HTTP `304`:** Supports `If-None-Match` / `If-Modified-Since` conditional polling and automatic `fallbackUrl` failover (e.g. HTML -> `.md` or Zendesk JSON). If an upstream vendor returns `403`/`429`/`5xx` or a bot stub (`< minExpectedChars`), the pipeline records diagnostic telemetry (`lastHttpStatus`, `degradedReason`, `consecutiveFailures`) and carries forward the live baseline verbatim.
* **Cold-Start & Outage Safety:** Enters cold-start mode automatically on genuine first-boot `HTTP 404` without swallowing `5xx` CDN hiccups on live production runs. Historical event JSON payloads are retried and compacted into monthly archive shards (`/api/v1/archive/<YYYY>-<MM>.json`) beyond the 250-event rolling window.
* **Zero Runtime Dependencies:** Pure vanilla Node.js v26 ES Modules (`fetch`, `Temporal`, `node:crypto`, `node:test`). `devDependencies` contain exclusively `eslint` and `neostandard`.

---

## 3. Public Static Endpoints (GitHub Pages)

| Endpoint | Format | Description |
| :--- | :--- | :--- |
| `/` | HTML/JS/CSS | Zero-framework timeline, unified/split word-diff viewer, impact delta cards, target inspector drawer & keyboard nav. |
| `/feed.xml` | Atom 1.0 XML | **Canonical global syndication feed** with autodiscovery, severity prefixes, delta bullets, and `<pre>` unified diffs. |
| `/feed.json` | JSON Feed 1.1 | Structured JSON Feed 1.1 with `_drift` numeric deltas, Merkle hashes, and Wayback URLs for webhook bridges. |
| `/feeds/drift.opml` | OPML 2.0 XML | One-click RSS reader bundle containing global, category, risk-tag, and all 26 per-vendor feeds. |
| `/feeds/<category>.xml` | Atom 1.0 XML | Category feeds (`ai-policy`, `pricing`, `tos`, `privacy`, `subprocessors`, `acceptable-use`). |
| `/feeds/risk/<TAG>.xml` | Atom 1.0 XML | Per-risk-tag feeds (`AI_TRAINING`, `PRICING_QUOTA`, `RATE_LIMIT`, `ARBITRATION_WAIVER`, etc.). |
| `/feeds/vendors/<slug>.xml` | Atom 1.0 XML | Per-vendor feeds (`/feeds/vendors/anthropic.xml`, `/feeds/vendors/cloudflare.xml`, etc.). |
| `/api/v1/state.json` | JSON | SHA-256 map, `ETag`/`Last-Modified` validators, timestamps, and degraded diagnostics for all 50 targets. |
| `/api/v1/targets.json` | JSON | Full metadata catalog of all 50 monitored services, health status, and vendor feed paths. |
| `/api/v1/changes.json` | JSON | Rolling chronological index of the latest 250 drift events + `archiveMonths` index. |
| `/api/v1/events/<eventId>.json` | JSON | Immutable Myers `O(ND)` line + word token diff, numeric deltas, Merkle `eventSha256`, and `waybackUrl`. |
| `/api/v1/archive/<YYYY>-<MM>.json` | JSON | Partitioned monthly historical event shards beyond the 250-event active window. |
| `/snapshots/<targetId>.md` | Markdown | Latest canonical sentence-per-line normalized baseline for each target. |
| `/badge/<targetId>.svg` | SVG | Embeddable shields-style status badge (`drift | stable 42d`, `drift | changed 2d ago`, `drift | degraded`). |

---

## 4. Target Manifest Specification (`targets/*.json`)

Targets are organized across **26 declarative per-vendor manifests** (`targets/anthropic.json`, `targets/cloudflare.json`, `targets/github.json`, `targets/supabase.json`, `targets/wise.json`, etc.) totaling **50 verified targets**:

```json
{
  "vendor": "Cohere",
  "group": "ai",
  "targets": [
    {
      "id": "cohere-going-live-rate-limits",
      "vendor": "Cohere",
      "group": "ai",
      "title": "Going Live: Trial vs. Production Key Rate Limits and Safety Throttling",
      "category": "pricing",
      "url": "https://docs.cohere.com/docs/going-live.md",
      "format": "markdown",
      "fallbackUrl": "https://docs.cohere.com/docs/going-live",
      "extractRootTag": "main",
      "minExpectedChars": 1200,
      "ignorePatterns": [
        "Suggest Edits",
        "Did this page help you\\?"
      ]
    }
  ]
}
```

### Automated Risk Classification & Semantic Impact Analysis
Every mutated diff hunk is scanned for high-impact shifts (`src/classify.js`) and numeric/policy deltas (`src/impact.js`):
* `AI_TRAINING` — Model training, fine-tuning rights, opt-out flips, or Customer Content usage changes.
* `PRICING_QUOTA` — Free-tier reductions, overage billing rates, compute/egress quota shifts (`-75%`, `+$0.15/GB`).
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
│       ├── deploy.yml          # Stateless 6h cron + push CI gate + direct Pages deployment
│       └── verify-targets.yml  # PR verification workflow auditing modified targets/*.json
├── targets/                    # 50 verified service targets across 26 vendor manifests
├── public/
│   ├── CNAME                   # drift.codin.gg
│   ├── index.html              # Strict-CSP editorial UI shell + Atom/JSON Feed autodiscovery
│   ├── style.css               # Swiss typographic grid, split diff & target drawer styles
│   ├── ui-helpers.js           # Pure routing, filtering, badge snippet & split-diff pairing helpers
│   └── app.js                  # Timeline, split/unified diff viewer, target drawer & keyboard nav
├── src/
│   ├── schema.js               # Target manifest validator (html, markdown, json, openapi + fallbackUrl)
│   ├── state.js                # Live state, event & monthly archive hydrator with retry guards
│   ├── fetcher.js              # Node 26 fetch pool (ETag/304, concurrency=8, 500ms spacing, failover)
│   ├── normalize.js            # Quote-safe HTML, Markdown/MDX & JSON -> 1-sentence/line normalizer
│   ├── diff.js                 # Zero-dep Myers O(ND) line + inline word token diff engine
│   ├── classify.js             # Clause risk classifier (7 risk categories)
│   ├── impact.js               # Numeric quota/price/retention delta extractor & severity scorer
│   ├── archiver.js             # Tamper-evident Merkle event hash chain & Wayback Machine archiver
│   ├── feeds.js                # Atom 1.0, JSON Feed 1.1, OPML 2.0 & 24h Temporal SVG badge generator
│   ├── runner.js               # Stateless pipeline orchestrator + monthly archive compaction
│   ├── verify.js               # CLI target readiness & determinism auditor (--only, --files, --summary-file)
│   └── build.js                # Compiles dist/ static site, feeds, JSON API, archives, snapshots & badges
├── test/                       # 12 node:test suites (>= 95% line & function coverage across src/)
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

# Run unit & integration suite (>= 95% line and function coverage gate across src/**)
npm test

# Audit all 50 configured target URLs (or --only=<id> / --files=<manifest>) for HTTP 200 & SHA-256 determinism
npm run verify

# Execute full stateless monitor + static dist/ build locally (hydrating against https://drift.codin.gg)
npm run build
```

---

## 7. Completed Milestones

### Milestone 1 — v0.1.0 PoC
- [x] **M1.1–M1.9:** Zero-dependency Node.js v26 engine, Myers `O(ND)` word-level diffing, 7-category risk classifier, stateless live-site hydration, `/feed.xml` Atom syndication, Swiss editorial frontend, and direct `contents: read` GitHub Pages deployment.

### Milestone 2 — v0.2.0 (v2 Architecture)
- [x] **M2.1 Multi-Format Sources & 50/50 Live Determinism:** Native `markdown`, `json`, and `openapi` normalization, `fallbackUrl` failover, quote-safe Tailwind HTML tag parsing, Cloudflare email-obfuscation stripping, and 50/50 verified deterministic targets.
- [x] **M2.2 Semantic Numeric & Policy Impact Analyzer:** Automated quota/price/retention delta extraction (`-75%`, `+$0.15/GB`, opt-in/opt-out flips) and `critical | high | medium | editorial` severity scoring.
- [x] **M2.3 Wayback Machine Archiver & Merkle Event Chain:** Best-effort `web.archive.org/save/` capture and SHA-256 hash-chained event provenance.
- [x] **M2.4 OPML, JSON Feed 1.1, Per-Vendor & Per-Risk Feeds:** `/feed.json`, `/feeds/drift.opml`, `/feeds/vendors/<vendor>.xml`, and `/feeds/risk/<TAG>.xml`.
- [x] **M2.5 Partitioned Monthly Archives & Conditional HTTP `304`:** Rolling overflow compaction into `/api/v1/archive/<YYYY>-<MM>.json` shards and `ETag` / `Last-Modified` `304 Not Modified` short-circuiting.
- [x] **M2.6 Editorial UI v2 & PR Target Verification Bot:** Split side-by-side diff mode, per-target inspector drawer with inline canonical snapshot viewer, keyboard shortcuts (`/`, `j`, `k`, `Enter`, `Esc`), and `.github/workflows/verify-targets.yml`.
