import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { cleanLinkUrl, decodeEntities, normalizeHtml, splitSentences } from '../src/normalize.js'

describe('HTML-to-sentence-per-line normalizer', () => {
  it('scopes extraction to target.extractRootTag and falls back to main -> article -> body', () => {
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

  it('converts headings, lists, tables, pre/code blocks, and cleans relative & tracking URLs', () => {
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

    // Re-normalizing already-normalized Markdown with code/pre/links must be strictly idempotent.
    const secondPass = normalizeHtml(markdown, { url: 'https://vendor.example/legal/pricing' })
    assert.equal(secondPass.markdown, markdown)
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

    const first = normalizeHtml(html, target)
    const second = normalizeHtml(html, target)
    const reNormalized = normalizeHtml(first.markdown, target)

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
