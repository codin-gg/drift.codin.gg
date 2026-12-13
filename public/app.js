const RISK_TAGS = [
  'AI_TRAINING',
  'PRICING_QUOTA',
  'RATE_LIMIT',
  'ARBITRATION_WAIVER',
  'DATA_RETENTION',
  'SUBPROCESSOR_ADDED',
  'INDEMNITY_LIABILITY'
]

const state = {
  view: 'timeline',
  search: '',
  category: 'all',
  riskTag: null,
  highlightEventId: null,
  highlightTargetId: null,
  targets: [],
  changes: [],
  updatedAt: null,
  eventsCache: new Map()
}

const el = {
  statTargets: document.getElementById('stat-targets'),
  statChanges: document.getElementById('stat-changes'),
  statUpdated: document.getElementById('stat-updated'),
  tabTimeline: document.getElementById('tab-timeline'),
  tabDirectory: document.getElementById('tab-directory'),
  searchInput: document.getElementById('search-input'),
  categorySelect: document.getElementById('category-select'),
  riskFilterBar: document.getElementById('risk-filter-bar'),
  statusBanner: document.getElementById('status-banner'),
  timelineView: document.getElementById('timeline-view'),
  directoryView: document.getElementById('directory-view'),
  baselinePanel: document.getElementById('baseline-panel'),
  timelineList: document.getElementById('timeline-list'),
  directoryBody: document.getElementById('directory-body')
}

function createNode (tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function parseHash () {
  const raw = location.hash.replace(/^#/, '')
  state.highlightEventId = null
  state.highlightTargetId = null

  if (!raw) return

  if (raw === 'directory') {
    state.view = 'directory'
    return
  }

  const params = new URLSearchParams(raw)
  const eventId = params.get('event')
  const targetId = params.get('target')

  if (eventId) {
    state.view = 'timeline'
    state.highlightEventId = eventId
  } else if (targetId) {
    state.view = 'directory'
    state.highlightTargetId = targetId
  }
}

function renderRiskFilterBar () {
  el.riskFilterBar.replaceChildren()
  for (const tag of RISK_TAGS) {
    const btn = createNode('button', 'risk-pill', tag)
    btn.type = 'button'
    if (state.riskTag === tag) {
      btn.classList.add('is-active')
    }
    btn.addEventListener('click', () => {
      state.riskTag = state.riskTag === tag ? null : tag
      renderRiskFilterBar()
      renderCurrentView()
    })
    el.riskFilterBar.appendChild(btn)
  }
}

function matchesSearch (haystackParts) {
  const q = state.search.trim().toLowerCase()
  if (!q) return true
  return haystackParts.some((part) => String(part || '').toLowerCase().includes(q))
}

function renderTokenizedLine (contentNode, line) {
  if (!Array.isArray(line.tokens) || line.tokens.length === 0) {
    contentNode.textContent = line.value
    return
  }

  for (const tok of line.tokens) {
    if (line.type === 'del' && tok.type === 'add') continue
    if (line.type === 'add' && tok.type === 'del') continue

    if (tok.type === 'del' && line.type === 'del') {
      contentNode.appendChild(createNode('del', '', tok.value))
    } else if (tok.type === 'add' && line.type === 'add') {
      contentNode.appendChild(createNode('ins', '', tok.value))
    } else {
      contentNode.appendChild(document.createTextNode(tok.value))
    }
  }
}

function renderHunks (container, eventPayload) {
  container.replaceChildren()
  const hunks = Array.isArray(eventPayload.hunks) ? eventPayload.hunks : []
  if (hunks.length === 0) {
    container.appendChild(createNode('p', 'mono', 'No line hunks recorded for this event.'))
    return
  }

  for (const hunk of hunks) {
    const box = createNode('div', 'hunk-box')
    const headerText = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`
    box.appendChild(createNode('div', 'hunk-header', headerText))

    for (const line of hunk.lines || []) {
      const row = createNode('div', `diff-line is-${line.type}`)
      row.appendChild(createNode('span', 'line-num', line.oldLine ?? ''))
      row.appendChild(createNode('span', 'line-num', line.newLine ?? ''))
      const prefix = line.type === 'del' ? '-' : line.type === 'add' ? '+' : ' '
      row.appendChild(createNode('span', 'diff-prefix', prefix))

      const content = createNode('span', 'diff-content')
      renderTokenizedLine(content, line)
      row.appendChild(content)
      box.appendChild(row)
    }

    container.appendChild(box)
  }
}

async function toggleEventDiff (eventId, diffContainer, toggleBtn) {
  const isOpen = !diffContainer.hidden
  if (isOpen) {
    diffContainer.hidden = true
    toggleBtn.textContent = 'Inspect Diff'
    return
  }

  diffContainer.hidden = false
  toggleBtn.textContent = 'Hide Diff'

  if (state.eventsCache.has(eventId)) {
    renderHunks(diffContainer, state.eventsCache.get(eventId))
    return
  }

  diffContainer.replaceChildren(createNode('p', 'mono', 'Loading Myers diff...'))
  try {
    const res = await fetch(`./api/v1/events/${encodeURIComponent(eventId)}.json`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = await res.json()
    state.eventsCache.set(eventId, payload)
    renderHunks(diffContainer, payload)
  } catch (err) {
    diffContainer.replaceChildren(createNode('p', 'mono', `Unable to load event diff (${err.message}).`))
  }
}

function renderBaselinePanel () {
  el.baselinePanel.replaceChildren()
  if (state.changes.length > 0) {
    el.baselinePanel.hidden = true
    return
  }

  const okCount = state.targets.filter((t) => t.health === 'ok').length
  const degradedCount = state.targets.filter((t) => t.health === 'degraded').length

  const heading = createNode('h2', '', 'Zero-Drift Armed Baseline')
  const desc = createNode(
    'p',
    '',
    `${okCount} of ${state.targets.length} service canaries verified and armed` +
      (degradedCount > 0 ? ` (${degradedCount} upstream fetch degraded).` : '.') +
      ' No silent policy or quota mutations have been detected since baseline capture.'
  )

  const actions = createNode('div', 'baseline-actions')
  const dirBtn = createNode('button', 'action-btn', `Browse ${state.targets.length} Monitored Services`)
  dirBtn.type = 'button'
  dirBtn.addEventListener('click', () => {
    state.view = 'directory'
    location.hash = 'directory'
    renderCurrentView()
  })

  const feedLink = createNode('a', 'action-btn', 'Subscribe via /feed.xml')
  feedLink.href = './feed.xml'

  actions.appendChild(dirBtn)
  actions.appendChild(feedLink)

  el.baselinePanel.appendChild(heading)
  el.baselinePanel.appendChild(desc)
  el.baselinePanel.appendChild(actions)
  el.baselinePanel.hidden = false
}

function renderTimeline () {
  renderBaselinePanel()
  el.timelineList.replaceChildren()

  const filtered = state.changes.filter((evt) => {
    if (state.category !== 'all' && evt.category !== state.category) return false
    if (state.riskTag && !(evt.riskTags || []).includes(state.riskTag)) return false
    return matchesSearch([evt.vendor, evt.title, evt.targetId, evt.eventId, ...(evt.riskTags || [])])
  })

  if (state.changes.length > 0 && filtered.length === 0) {
    el.timelineList.appendChild(createNode('p', 'mono', 'No drift events match the active filters.'))
    return
  }

  for (const evt of filtered) {
    const card = createNode('article', 'event-card')
    card.id = `card-${evt.eventId}`
    if (state.highlightEventId === evt.eventId) {
      card.classList.add('is-highlighted')
    }

    const head = createNode('div', 'event-head')
    const left = createNode('div')
    const meta = createNode('div', 'event-meta')
    meta.appendChild(createNode('span', '', evt.vendor))
    meta.appendChild(createNode('span', '', evt.category))
    meta.appendChild(createNode('span', '', evt.detectedAt))
    left.appendChild(meta)
    left.appendChild(createNode('h2', 'event-title', evt.title))

    const stats = createNode('div', 'event-stats')
    stats.appendChild(createNode('span', 'stat-add', `+${evt.stats?.additions ?? 0}`))
    stats.appendChild(createNode('span', 'stat-del', `-${evt.stats?.deletions ?? 0}`))

    head.appendChild(left)
    head.appendChild(stats)
    card.appendChild(head)

    if (Array.isArray(evt.riskTags) && evt.riskTags.length > 0) {
      const tagRow = createNode('div', 'tag-row')
      for (const tag of evt.riskTags) {
        tagRow.appendChild(createNode('span', 'tag-chip', tag))
      }
      card.appendChild(tagRow)
    }

    const diffContainer = createNode('div', 'diff-container')
    diffContainer.hidden = true

    const actions = createNode('div', 'event-actions')
    const inspectBtn = createNode('button', 'action-btn', 'Inspect Diff')
    inspectBtn.type = 'button'
    inspectBtn.addEventListener('click', () => {
      toggleEventDiff(evt.eventId, diffContainer, inspectBtn)
    })

    const copyBtn = createNode('button', 'action-btn', 'Copy Permalink')
    copyBtn.type = 'button'
    copyBtn.addEventListener('click', async () => {
      const permalink = `${location.origin}${location.pathname}#event=${encodeURIComponent(evt.eventId)}`
      try {
        await navigator.clipboard.writeText(permalink)
        copyBtn.textContent = 'Copied!'
      } catch {
        location.hash = `event=${encodeURIComponent(evt.eventId)}`
        copyBtn.textContent = 'Hash Updated'
      }
      setTimeout(() => {
        copyBtn.textContent = 'Copy Permalink'
      }, 1500)
    })

    const sourceLink = createNode('a', 'action-btn', 'Upstream Source')
    sourceLink.href = evt.sourceUrl
    sourceLink.target = '_blank'
    sourceLink.rel = 'noopener noreferrer'

    actions.appendChild(inspectBtn)
    actions.appendChild(copyBtn)
    actions.appendChild(sourceLink)

    card.appendChild(actions)
    card.appendChild(diffContainer)
    el.timelineList.appendChild(card)

    if (state.highlightEventId === evt.eventId) {
      toggleEventDiff(evt.eventId, diffContainer, inspectBtn)
      card.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }
}

function renderDirectory () {
  el.directoryBody.replaceChildren()

  const filtered = state.targets.filter((target) => {
    if (state.category !== 'all' && target.category !== state.category) return false
    return matchesSearch([target.vendor, target.title, target.id, target.group, target.category])
  })

  if (filtered.length === 0) {
    const tr = createNode('tr')
    const td = createNode('td', 'mono', 'No monitored targets match the current filter.')
    td.colSpan = 6
    tr.appendChild(td)
    el.directoryBody.appendChild(tr)
    return
  }

  for (const target of filtered) {
    const tr = createNode('tr')
    if (state.highlightTargetId === target.id) {
      tr.classList.add('is-highlighted')
    }

    const vendorTd = createNode('td', '', target.vendor)
    const docTd = createNode('td')
    docTd.appendChild(createNode('div', '', target.title))
    docTd.appendChild(createNode('div', 'mono', target.id))

    const catTd = createNode('td', 'mono', target.category)

    const baseTd = createNode('td')
    const health = target.health || 'pending'
    const healthPill = createNode('span', `health-dot is-${health === 'ok' ? 'ok' : 'degraded'}`, health)
    baseTd.appendChild(healthPill)
    if (target.sha256) {
      baseTd.appendChild(document.createTextNode(' '))
      const snapLink = createNode('a', 'mono', `${target.sha256.slice(0, 10)}.md`)
      snapLink.href = `./snapshots/${encodeURIComponent(target.id)}.md`
      baseTd.appendChild(snapLink)
    }

    const badgeTd = createNode('td')
    const badgeImg = document.createElement('img')
    badgeImg.src = `./badge/${encodeURIComponent(target.id)}.svg`
    badgeImg.alt = `${target.id} drift status`
    badgeTd.appendChild(badgeImg)

    const srcTd = createNode('td')
    const srcLink = createNode('a', 'action-btn', 'Source')
    srcLink.href = target.url
    srcLink.target = '_blank'
    srcLink.rel = 'noopener noreferrer'
    srcTd.appendChild(srcLink)

    tr.appendChild(vendorTd)
    tr.appendChild(docTd)
    tr.appendChild(catTd)
    tr.appendChild(baseTd)
    tr.appendChild(badgeTd)
    tr.appendChild(srcTd)
    el.directoryBody.appendChild(tr)
  }
}

function renderCurrentView () {
  const isTimeline = state.view === 'timeline'
  el.timelineView.hidden = !isTimeline
  el.directoryView.hidden = isTimeline

  el.tabTimeline.classList.toggle('is-active', isTimeline)
  el.tabDirectory.classList.toggle('is-active', !isTimeline)
  el.tabTimeline.setAttribute('aria-selected', String(isTimeline))
  el.tabDirectory.setAttribute('aria-selected', String(!isTimeline))

  if (isTimeline) {
    renderTimeline()
  } else {
    renderDirectory()
  }
}

async function init () {
  parseHash()
  renderRiskFilterBar()

  el.tabTimeline.addEventListener('click', () => {
    state.view = 'timeline'
    if (location.hash === '#directory') history.replaceState(null, '', '#')
    renderCurrentView()
  })

  el.tabDirectory.addEventListener('click', () => {
    state.view = 'directory'
    location.hash = 'directory'
    renderCurrentView()
  })

  el.searchInput.addEventListener('input', () => {
    state.search = el.searchInput.value
    renderCurrentView()
  })

  el.categorySelect.addEventListener('change', () => {
    state.category = el.categorySelect.value
    renderCurrentView()
  })

  window.addEventListener('hashchange', () => {
    parseHash()
    renderCurrentView()
  })

  try {
    const [targetsRes, changesRes] = await Promise.all([
      fetch('./api/v1/targets.json'),
      fetch('./api/v1/changes.json')
    ])

    if (!targetsRes.ok || !changesRes.ok) {
      throw new Error(`HTTP ${targetsRes.status}/${changesRes.status}`)
    }

    const targetsPayload = await targetsRes.json()
    const changesPayload = await changesRes.json()

    state.targets = Array.isArray(targetsPayload.targets) ? targetsPayload.targets : []
    state.changes = Array.isArray(changesPayload.changes) ? changesPayload.changes : []
    state.updatedAt = targetsPayload.updatedAt || changesPayload.updatedAt || '--'

    el.statTargets.textContent = String(state.targets.length)
    el.statChanges.textContent = String(state.changes.length)
    el.statUpdated.textContent = state.updatedAt

    renderCurrentView()
  } catch (err) {
    el.statusBanner.textContent = `Failed to load static API data (${err.message}). Run npm run build to generate dist/.`
    el.statusBanner.hidden = false
  }
}

init()
