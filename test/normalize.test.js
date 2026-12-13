import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  cleanLinkUrl,
  decodeEntities,
  normalizeContent,
  normalizeHtml,
  normalizeJsonSource,
  normalizeMarkdownSource,
  splitSentences
} from '../src/normalize.js'

describe('multi-format content normalizer (HTML, Markdown, JSON/OpenAPI)', () => {
  it('scopes extraction to target.extractRootTag (selecting largest top-level match) and falls back cleanly', () => {
    const multiArticle = '<html><body><article>Tiny card</article><article><h1>Main Article</h1><p>Full legal policy body text here.</p></article></body></html>'
    const resMulti = normalizeHtml(multiArticle, { extractRootTag: 'article', url: 'https://example.com' })
    assert.equal(resMulti.markdown, '# Main Article\n\nFull legal policy body text here.\n')

    const unclosedMain = '<main><p>Unclosed main clause.</p>'
    assert.equal(normalizeHtml(unclosedMain, { extractRootTag: 'main' }).markdown, 'Unclosed main clause.\n')

    const withArticle = '<html><body><nav>Menu</nav><article><h1>Title</h1><p>Policy body text.</p></article></body></html>'
    const resArticle = normalizeHtml(withArticle, { extractRootTag: 'main', url: 'https://example.com' })
    assert.equal(resArticle.markdown, '# Title\n\nPolicy body text.\n')

    const withBodyOnly = '<html><body><p>Fallback body clause.</p></body></html>'
    const resBody = normalizeHtml(withBodyOnly, { extractRootTag: 'main', url: 'https://example.com' })
    assert.equal(resBody.markdown, 'Fallback body clause.\n')

    const plainFragment = '<p>No root wrapper here.</p>'
    const resPlain = normalizeHtml(plainFragment, { extractRootTag: 'main' })
    assert.equal(resPlain.markdown, 'No root wrapper here.\n')
  })

  it('handles Tailwind [&_strong]: and [&>div]: quoted ">" attributes without leaking markup', () => {
    const html = `
      <main class="[&>section]:tw-pt-4">
        <div class="[&>strong]:tw-font-normal tw-text-gray-600">
          <span>Introducing Eleven v4</span><span>Meet Eleven v4, our newest model.</span>
        </div>
        <a href="/terms">Terms</a><a href="/privacy">Privacy</a>
        <a href="/empty"><span></span></a>
        <a href="/rates"><h3>REST API Rate Limits</h3></a>
      </main>
    `
    const { markdown } = normalizeHtml(html, { url: 'https://elevenlabs.example/terms' })
    assert.ok(!markdown.includes('tw-font-normal'))
    assert.ok(markdown.includes('Introducing Eleven v4 Meet Eleven v4, our newest model.'))
    assert.ok(markdown.includes('[Terms](https://elevenlabs.example/terms) [Privacy](https://elevenlabs.example/privacy)'))
    assert.ok(markdown.includes('### [REST API Rate Limits](https://elevenlabs.example/rates)'))
  })

  it('strips comments, doctype, scripts, styles, nav, header, footer, aside, forms, buttons, aria-hidden, and cookie banners', () => {
    const html = `<!DOCTYPE html>
      <html>
        <body>
          <header><div>Site Header</div></header>
          <nav><a href="/home">Home</a></nav>
          <main>
            <!-- secret build timestamp -->
            <script>const s = "</main><p>Injected</p>";</script>
            <style>.x { color: red; }</style>
            <svg><path d="M0 0"/></svg>
            <noscript>Enable JS</noscript>
            <iframe src="https://ads.example"></iframe>
            <div aria-hidden="true">Screenreader noise</div>
            <div role="dialog">Modal noise</div>
            <div id="onetrust-banner-sdk"><div>Accept all cookies</div></div>
            <aside>Related links</aside>
            <form><button type="button">Subscribe</button></form>
            <h1>Terms of Service</h1>
            <p>You agree to these terms. Violation may result in suspension.</p>
          </main>
          <footer>Copyright 2026</footer>
        </body>
      </html>`

    const { markdown } = normalizeHtml(html, { extractRootTag: 'main', url: 'https://example.com/tos' })
    assert.equal(
      markdown,
      '# Terms of Service\n\nYou agree to these terms.\nViolation may result in suspension.\n'
    )
  })

  it('converts headings, lists, GFM tables with separators, pre/code blocks, and cleans tracking URLs', () => {
    const html = `
      <main>
        <h2>Pricing &amp; Quotas</h2>
        <ul>
          <li>Free tier includes 100,000 requests/day.</li>
          <li>See <a href="/docs/limits?utm_source=nav&ref=top&tier=pro#section">full limits</a> and <a href="#top">Back to top</a>.</li>
        </ul>
        <table>
          <tr><th>Plan</th><th>Quota</th></tr>
          <tr><td>Free</td><td>10 GB</td></tr>
        </table>
        <p>Use <code>HTTP 429</code> backoff.</p>
        <pre>curl -s https://api.example.com/v1 &amp;&amp; echo ok</pre>
      </main>
    `

    const { markdown } = normalizeHtml(html, { url: 'https://vendor.example/legal/pricing' })
    assert.equal(
      markdown,
      [
        '## Pricing & Quotas',
        '',
        '- Free tier includes 100,000 requests/day.',
        '- See [full limits](https://vendor.example/docs/limits?tier=pro#section) and Back to top.',
        '',
        '| Plan | Quota |',
        '| --- | --- |',
        '| Free | 10 GB |',
        '',
        'Use `HTTP 429` backoff.',
        '',
        '```',
        'curl -s https://api.example.com/v1 && echo ok',
        '```',
        ''
      ].join('\n')
    )

    const secondPass = normalizeHtml(markdown, { url: 'https://vendor.example/legal/pricing' })
    assert.equal(secondPass.markdown, markdown)
  })

  it('normalizes native Markdown / MDX sources (frontmatter, imports, relative links, sentences)', () => {
    const mdx = [
      '---',
      'title: Rate Limits',
      'updated: 2026-12-13',
      '---',
      '',
      'import { Callout } from "@/components/callout"',
      'export const revalidate = 60',
      '',
      '# Rate Limits',
      '',
      '<Callout type="warning">',
      'Trial keys allow 20 requests per minute. Production keys allow 500 requests per minute.',
      '</Callout>',
      '',
      'Read [billing details](/docs/billing?utm_source=mdx) or [jump](#top) with `API_KEY`.',
      '[](https://empty.example)',
      '![Diagram](/img/arch.png)',
      '',
      '```bash',
      'import something_kept_in_code_fence',
      '```'
    ].join('\n')

    const res = normalizeContent(mdx, {
      format: 'markdown',
      url: 'https://docs.cohere.example/docs/going-live'
    })

    assert.equal(
      res.markdown,
      [
        '# Rate Limits',
        '',
        'Trial keys allow 20 requests per minute.',
        'Production keys allow 500 requests per minute.',
        '',
        'Read [billing details](https://docs.cohere.example/docs/billing) or jump with `API_KEY`.',
        '',
        '```bash',
        'import something_kept_in_code_fence',
        '```',
        ''
      ].join('\n')
    )

    assert.deepEqual(normalizeMarkdownSource(null), {
      markdown: '',
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    })
  })

  it('normalizes JSON and OpenAPI sources into sorted canonical path-per-line records', () => {
    const rawJson = JSON.stringify({
      tiers: {
        pro: { rpm: 1000, 'overage-usd': 0.05 },
        free: { rpm: 60, features: ['rest', 'ws'], meta: {}, emptyList: [] }
      },
      version: '1.0'
    })

    const res = normalizeContent(rawJson, { format: 'openapi' })
    assert.equal(
      res.markdown,
      [
        '$.tiers.free.emptyList = []',
        '$.tiers.free.features[0] = "rest"',
        '$.tiers.free.features[1] = "ws"',
        '$.tiers.free.meta = {}',
        '$.tiers.free.rpm = 60',
        '$.tiers.pro["overage-usd"] = 0.05',
        '$.tiers.pro.rpm = 1000',
        '$.version = "1.0"',
        ''
      ].join('\n')
    )

    assert.equal(normalizeJsonSource('').markdown, '')
  })

  it('decodes named, decimal, and hex HTML entities cleanly', () => {
    assert.equal(
      decodeEntities('&lt;tag&gt; &amp; &quot;quoted&quot; &apos;s&apos; &#39;x&#39; &nbsp; &mdash; &ndash; &copy; &sect; &#160; &#xA0; &#x20AC; &#9999999; &#xFFFFFF; &unknown;'),
      '<tag> & "quoted" \'s\' \'x\'   — – © §     € &#9999999; &#xFFFFFF; &unknown;'
    )
    assert.equal(decodeEntities(''), '')
  })

  it('cleans URLs and rejects fragment-only or unsafe schemes', () => {
    assert.equal(cleanLinkUrl(null), null)
    assert.equal(cleanLinkUrl('#jump'), null)
    assert.equal(cleanLinkUrl('javascript:alert(1)'), null)
    assert.equal(cleanLinkUrl('mailto:legal@example.com'), null)
    assert.equal(cleanLinkUrl('/pricing?utm_medium=cpc&nonce=123&plan=team', 'https://acme.test/docs'), 'https://acme.test/pricing?plan=team')
    assert.equal(cleanLinkUrl('http://[invalid', 'https://acme.test'), null)
    assert.equal(cleanLinkUrl('ftp://files.acme.test/a'), null)
    assert.equal(cleanLinkUrl('/cdn-cgi/l/email-protection#f083919c9583b088de9199', 'https://docs.grok.com'), null)
  })

  it('protects legal and technical abbreviations when splitting sentences', () => {
    const paragraph = 'Services under U.S.C. Sec. 230, e.g. hosting by Acme Inc. or Example Corp. (see U.S. law), apply starting Jan. 1, 2027. Refunds are issued within 30 days! Is notice required? Yes.'
    const sentences = splitSentences(paragraph)
    assert.deepEqual(sentences, [
      'Services under U.S.C. Sec. 230, e.g. hosting by Acme Inc. or Example Corp. (see U.S. law), apply starting Jan. 1, 2027.',
      'Refunds are issued within 30 days!',
      'Is notice required?',
      'Yes.'
    ])
    assert.deepEqual(splitSentences('   '), [])
  })

  it('applies target ignorePatterns and is deterministic and idempotent', () => {
    const html = `
      <main>
        <p>On this page</p>
        <p>Updated: Dec 13, 2026.</p>
        <p>Rate limit is 60 requests per minute. Exceeding this returns HTTP 429.</p>
        <p>Was this page helpful?</p>
      </main>
    `
    const target = {
      url: 'https://api.example/limits',
      extractRootTag: 'main',
      ignorePatterns: ['On this page', 'Updated:\\s+[^\\n]+', 'Was this page helpful\\?']
    }

    const first = normalizeContent(html, target)
    const second = normalizeContent(html, target)
    const reNormalized = normalizeContent(first.markdown, target)

    assert.equal(first.markdown, 'Rate limit is 60 requests per minute.\nExceeding this returns HTTP 429.\n')
    assert.equal(first.sha256, second.sha256)
    assert.equal(first.markdown, reNormalized.markdown)
    assert.equal(first.sha256, reNormalized.sha256)
  })

  it('handles empty input and self-closing noisy elements gracefully', () => {
    assert.deepEqual(normalizeHtml(null), {
      markdown: '',
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    })

    const nestedMain = '<main><main>Inner block.</main><img aria-hidden="true" src="x.png"/><a href="/x"></a><script src="a.js" /></main>'
    const res = normalizeHtml(nestedMain, { extractRootTag: 'main' })
    assert.equal(res.markdown, 'Inner block.\n')
  })
})
