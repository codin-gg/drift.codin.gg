## What does this PR change?

<!-- Briefly describe the vendor/document you are adding or the engine change you are making. -->

## Adding or updating a monitored service (`targets/*.json`)

If this PR adds or edits a file in `targets/`, CI will automatically fetch your target twice (1 second apart), normalize it into sentence-per-line Markdown, and verify that both runs return `HTTP 200`, meet `minExpectedChars`, and produce an identical SHA-256 hash.

You can run the exact same check locally:

```bash
node src/verify.js --files=targets/<your-vendor>.json
```

### Checklist
- [ ] Target `url` (and optional `fallbackUrl`) uses `https://` and loads without JavaScript-only rendering or CAPTCHA/Turnstile walls (tip: many Mintlify/Docusaurus/Fumadocs sites serve `<url>.md`, which you can track with `"format": "markdown"`).
- [ ] Dynamic page noise ("Was this helpful?", per-request timestamps, feedback widgets) is covered in `ignorePatterns` so two back-to-back runs hash identically.
- [ ] `npm run lint` and `npm test` pass locally (Node.js v26+).
