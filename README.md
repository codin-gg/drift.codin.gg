[![CI](https://img.shields.io/github/actions/workflow/status/codin-gg/drift.codin.gg/deploy.yml?style=for-the-badge&colorB=44CC11)](https://github.com/codin-gg/drift.codin.gg/actions/workflows/deploy.yml) [![Dependencies](https://img.shields.io/badge/dependencies-0-blue.svg?style=for-the-badge&colorB=44CC11)](https://github.com/codin-gg/drift.codin.gg/blob/main/package.json) [![Linter](https://img.shields.io/badge/coding%20style-neostandard-brightgreen.svg?style=for-the-badge)](https://github.com/neostandard/neostandard)
[![node](https://img.shields.io/badge/node-26%2B-blue.svg?style=for-the-badge)](https://nodejs.org/docs) [![npm](https://img.shields.io/badge/npm-11%2B-blue.svg?style=for-the-badge)](https://docs.npmjs.com) [![license](https://img.shields.io/badge/license-0BSD-blue.svg?style=for-the-badge&colorB=007EC6)](https://spdx.org/licenses/0BSD)

# drift.codin.gg

**Surveillance for silent Terms of Service, AI data-training, and pricing quota edits.**

[**Live Timeline & Directory**](https://drift.codin.gg) · [**Atom Feed (`/feed.xml`)**](https://drift.codin.gg/feed.xml) · [**JSON Feed (`/feed.json`)**](https://drift.codin.gg/feed.json) · [**OPML Bundle (`/feeds/drift.opml`)**](https://drift.codin.gg/feeds/drift.opml)

---

Cloud platforms, AI labs, and payment processors rarely send a press release when they halve a free-tier quota, flip customer data training from opt-in to opt-out, add a new subprocessor, or slip a class-action waiver into their Terms of Service. They edit the web page in place.

**`drift.codin.gg`** polls 50 high-impact legal, AI-policy, and pricing documents across 26 developer platforms every 6 hours, normalizes them into **one sentence per line**, computes word-level Myers `O(ND)` diffs when a SHA-256 baseline mutates, extracts the actual numeric or policy shift (`100,000 -> 25,000 requests (-75%)`), and publishes static feeds and diffs on GitHub Pages.

Zero database. Zero runtime npm dependencies. Zero automated bot commits polluting Git history.

---

## Why isn't the Git history full of `[bot] updated snapshot` commits?

Most "Git-scraping" monitors commit snapshots back into the repository every few hours. Within a year, `.git` balloons with tens of thousands of noisy commits, `git log` becomes unreadable, and repository permissions require `contents: write`.

`drift.codin.gg` treats **its own live GitHub Pages deployment as immutable state**:

1. **Self-Hydration over HTTP:** Every 6 hours, a read-only GitHub Actions runner (`contents: read`) fetches the current `state.json`, historical events, and `.md` baselines directly from `https://drift.codin.gg` (with cache-busting headers and `ETag` / `If-None-Match` conditional requests upstream).
2. **One Clause Per Line:** Raw HTML, native Markdown (`.md` / `llms.txt`), or JSON/OpenAPI specs are stripped of navigation, cookie banners, tracking query parameters, and Cloudflare email-obfuscation nonces, then split into canonical **sentence-per-line Markdown**—explicitly protecting legal and technical abbreviations (`17 U.S.C. Sec. 512`, `e.g.`, `Acme Inc.`, `Jan. 1`) so clauses never fracture mid-sentence.
3. **Word-Level Diffs & Semantic Deltas:** When a document's SHA-256 changes, a zero-dependency Myers `O(ND)` differ pinpoints the exact mutated words or numbers inside the changed clause, tags high-risk shifts (`AI_TRAINING`, `PRICING_QUOTA`, `RATE_LIMIT`, `ARBITRATION_WAIVER`, `DATA_RETENTION`, `SUBPROCESSOR_ADDED`, `INDEMNITY_LIABILITY`), chains the event into a SHA-256 Merkle log, and triggers a Wayback Machine snapshot.
4. **No Drift, No Deploy:** If all 50 hashes match (or upstream vendors return `HTTP 304`), the job exits in ~10 seconds without rebuilding or redeploying GitHub Pages. If an upstream vendor is temporarily down or serves a bot interstitial, its previous verified baseline is carried forward untouched (`FETCH_DEGRADED`) so transient outages never cause false alarms.

The entire engine runs on vanilla **Node.js 26** built-ins (`fetch`, `Temporal`, `node:crypto`, `node:test`). `package.json` has no `"dependencies"` block at all—only `eslint` and `neostandard` for linting.

---

## Subscribing & Embedding

You don't need to check the website manually—every slice of the catalog has a static syndication feed:

- **Everything:** [`https://drift.codin.gg/feed.xml`](https://drift.codin.gg/feed.xml) (Atom 1.0) or [`/feed.json`](https://drift.codin.gg/feed.json) (JSON Feed 1.1 for Slack/Discord/webhook bridges)
- **One-Click RSS Reader Import:** [`https://drift.codin.gg/feeds/drift.opml`](https://drift.codin.gg/feeds/drift.opml) (NetNewsWire, Feedbin, Miniflux, Readwise, etc.)
- **By Risk Tag:** `/feeds/risk/AI_TRAINING.xml`, `/feeds/risk/PRICING_QUOTA.xml`, `/feeds/risk/RATE_LIMIT.xml`, `/feeds/risk/ARBITRATION_WAIVER.xml`, `/feeds/risk/DATA_RETENTION.xml`, `/feeds/risk/SUBPROCESSOR_ADDED.xml`, `/feeds/risk/INDEMNITY_LIABILITY.xml`
- **By Document Type:** `/feeds/pricing.xml`, `/feeds/ai-policy.xml`, `/feeds/tos.xml`, `/feeds/acceptable-use.xml`, `/feeds/privacy.xml`, `/feeds/subprocessors.xml`
- **By Vendor:** `/feeds/vendors/<vendor-slug>.xml` (e.g. `/feeds/vendors/anthropic.xml`, `/feeds/vendors/cloudflare.xml`, `/feeds/vendors/github.xml`, `/feeds/vendors/supabase.xml`)

### Status Badges & Static JSON API

Every monitored target gets an SVG status badge computed at build time and a normalized Markdown baseline you can link to or curl directly:

```markdown
[![drift](https://drift.codin.gg/badge/cloudflare-workers-kv-limits.svg)](https://drift.codin.gg/#target=cloudflare-workers-kv-limits)
```

All underlying data is plain static JSON and Markdown:
- `/api/v1/targets.json` — full catalog of monitored services, SHA-256 digests, and upstream health
- `/api/v1/changes.json` — rolling 250-event chronological index (older events roll into `/api/v1/archive/<YYYY>-<MM>.json`)
- `/api/v1/events/<eventId>.json` — immutable Myers line + word-token diff, numeric deltas, Merkle hash, and Wayback link
- `/snapshots/<targetId>.md` — latest canonical sentence-per-line baseline

---

## Adding a Service (1-File Pull Request)

Want to watch a vendor's free-tier limits, AI training policy, or Terms of Service? Adding a target takes a single JSON entry in `targets/<vendor>.json` (or [open a target request issue](https://github.com/codin-gg/drift.codin.gg/issues/new?template=new-target.yml)).

### 1. Add or edit `targets/<vendor>.json`

```json
{
  "vendor": "Cohere",
  "group": "ai",
  "targets": [
    {
      "id": "cohere-going-live-rate-limits",
      "vendor": "Cohere",
      "group": "ai",
      "title": "Going Live: Trial vs. Production Key Rate Limits",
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

**Tips for rock-solid targets:**
- **Prefer `.md` twins when available:** Many modern doc platforms (Mintlify, Fumadocs, Docusaurus, Google AI Studio, PayPal, Cohere, xAI) serve clean Markdown when you append `.md` to the URL. Set `"format": "markdown"` (or `"json"` / `"openapi"` for JSON pricing specs) to skip HTML chrome completely, and optionally set `"fallbackUrl"` as a backup.
- **Scrub volatile UI noise:** If a page injects dynamic widgets or per-render strings, add regexes to `"ignorePatterns"` (applied with `gmi` flags).
- **Allowed categories:** `pricing`, `ai-policy`, `tos`, `acceptable-use`, `privacy`, `subprocessors`.
- **Allowed groups:** `ai`, `cloud`, `fintech`, `devtools`, `saas`.

### 2. Verify determinism locally

Run the readiness auditor against your file (requires **Node.js v26+**):

```bash
node src/verify.js --files=targets/<vendor>.json
```

This fetches your target **twice** separated by 1 second, normalizes both responses, and checks three things:
1. Both requests return `HTTP 200` without bot-challenge interstitials.
2. Normalized output length meets `minExpectedChars` (`>= 200`).
3. **`sha256_run1 === sha256_run2`** — if any unstripped nonce or timestamp mutates between requests, `verify.js` prints the exact offending line diff immediately so you can add an `ignorePatterns` rule.

### 3. Open a Pull Request

When you open a PR touching `targets/*.json`, GitHub Actions automatically runs `verify.js` against your modified targets and posts the pass/fail determinism table right on the PR summary. Once merged, the next pipeline run silently establishes the new target's baseline without flooding `/feed.xml` with synthetic creation diffs.

---

## Running Locally

Requires **Node.js 26+** (`fnm use` or `nvm use` will pick up `.node-version`).

```bash
npm ci           # Installs eslint + neostandard (zero runtime dependencies)
npm run lint     # Lint source, tests, and frontend JS
npm test         # Run unit & integration suite (>= 95% line & function coverage)
npm run verify   # Audit all 50 live targets for HTTP 200 & SHA-256 stability
npm run build    # Hydrate against live drift.codin.gg and compile dist/
```

---

## License

Released under the [BSD Zero Clause License (`0BSD`)](./LICENSE).

