import {
  RISK_TAGS,
  buildBadgeMarkdown,
  filterDirectoryTargets,
  filterTimelineEvents,
  pairHunkLinesForSplit,
  parseRouteHash,
  resolveContextualFeed
} from './ui-helpers.js'

const state = {
  view: 'timeline',
  diffMode: 'unified',
  search: '',
  group: 'all',
  category: 'all',
  severity: 'all',
  riskTag: null,
  highlightEventId: null,
  highlightTargetId: null,
  kbIndex: -1,
  targets: [],
  changes: [],
  archiveMonths: [],
  loadedArchives: new Set(),
  updatedAt: null,
  eventsCache: new Map(),
  snapshotsCache: new Map()
}

const el = {
  statTargets: document.getElementById('stat-targets'),
  statChanges: document.getElementById('stat-changes'),
  statUpdated: document.getElementById('stat-updated'),
  activeFeedLink: document.getElementById('active-feed-link'),
  tabTimeline: document.getElementById('tab-timeline'),
  tabDirectory: document.getElementById('tab-directory'),
  modeUnified: document.getElementById('mode-unified'),
  modeSplit: document.getElementById('mode-split'),
  searchInput: document.getElementById('search-input'),
  groupSelect: document.getElementById('group-select'),
  categorySelect: document.getElementById('category-select'),
  severitySelect: document.getElementById('severity-select'),
  riskFilterBar: document.getElementById('risk-filter-bar'),
  archiveBar: document.getElementById('archive-bar'),
  statusBanner: document.getElementById('status-banner'),
  targetDrawer: document.getElementById('target-drawer'),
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

async function copyTextWithFeedback (button, text, doneLabel = 'Copied!') {
  const original = button.textContent
  try {
    await navigator.clipboard.writeText(text)
    button.textContent = doneLabel
  } catch {
    button.textContent = 'Unavailable'
  }
  setTimeout(() => {
    button.textContent = original
  }, 1400)
}

function applyHashRoute () {
  const route = parseRouteHash(location.hash)
  state.highlightEventId = route.eventId
  state.highlightTargetId = route.targetId
  if (route.view) {
    state.view = route.view
  }

  // Ensure conflicting filters never hide an explicit #target=<id> or #event=<id> deep link.
  if (route.targetId || route.eventId) {
    state.search = ''
    state.group = 'all'
    state.category = 'all'
    state.severity = 'all'
    state.riskTag = null
    el.searchInput.value = ''
    el.groupSelect.value = 'all'
    el.categorySelect.value = 'all'
    el.severitySelect.value = 'all'
  }
}

function updateContextualFeedLink () {
  const feed = resolveContextualFeed({
    category: state.category,
    riskTag: state.view === 'timeline' ? state.riskTag : null
  })
  el.activeFeedLink.href = feed.href
  el.activeFeedLink.textContent = feed.label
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
      state.kbIndex = -1
      renderRiskFilterBar()
      updateContextualFeedLink()
      renderCurrentView()
    })
    el.riskFilterBar.appendChild(btn)
  }
}

function renderArchiveBar () {
  el.archiveBar.replaceChildren()
  if (state.view !== 'timeline' || state.archiveMonths.length === 0) {
    el.archiveBar.hidden = true
    return
  }

  el.archiveBar.appendChild(createNode('span', 'mono', 'Monthly Archives:'))
  for (const month of state.archiveMonths) {
    const loaded = state.loadedArchives.has(month)
    const btn = createNode('button', 'risk-pill', loaded ? `${month} (loaded)` : `Load ${month}`)
    btn.type = 'button'
    if (loaded) btn.classList.add('is-active')
    btn.disabled = loaded
    btn.addEventListener('click', async () => {
      try {
        const res = await fetch(`./api/v1/archive/${encodeURIComponent(month)}.json`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const shard = await res.json()
        const incoming = Array.isArray(shard.events) ? shard.events : []
        const seen = new Set(state.changes.map((c) => c.eventId))
        for (const item of incoming) {
          if (!seen.has(item.eventId)) {
            seen.add(item.eventId)
            state.changes.push(item)
          }
        }
        state.changes.sort((a, b) => String(b.detectedAt).localeCompare(String(a.detectedAt)))
        state.loadedArchives.add(month)
        el.statChanges.textContent = String(state.changes.length)
        renderArchiveBar()
        renderTimeline()
      } catch (err) {
        el.statusBanner.textContent = `Unable to load archive ${month}: ${err.message}`
        el.statusBanner.hidden = false
      }
    })
    el.archiveBar.appendChild(btn)
  }
  el.archiveBar.hidden = false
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

function renderUnifiedHunk (box, hunk) {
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
}

function renderSplitCell (line, side) {
  if (!line) {
    return createNode('div', 'split-cell is-empty')
  }
  const typeClass = line.type === 'eq' ? 'is-eq' : `is-${line.type}`
  const cell = createNode('div', `split-cell ${typeClass}`)
  const lineNo = side === 'left' ? (line.oldLine ?? '') : (line.newLine ?? '')
  const prefix = line.type === 'del' ? '-' : line.type === 'add' ? '+' : ' '
  cell.appendChild(createNode('span', 'line-num', lineNo))
  cell.appendChild(createNode('span', 'diff-prefix', prefix))

  const content = createNode('span', 'diff-content')
  renderTokenizedLine(content, line)
  cell.appendChild(content)
  return cell
}

function renderSplitHunk (box, hunk) {
  for (const pair of pairHunkLinesForSplit(hunk.lines || [])) {
    const row = createNode('div', 'split-row')
    row.appendChild(renderSplitCell(pair.left, 'left'))
    row.appendChild(renderSplitCell(pair.right, 'right'))
    box.appendChild(row)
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

    if (state.diffMode === 'split') {
      renderSplitHunk(box, hunk)
    } else {
      renderUnifiedHunk(box, hunk)
    }

    container.appendChild(box)
  }
}

async function toggleEventDiff (eventId, diffContainer, toggleBtn, forceOpen = false) {
  const isOpen = !diffContainer.hidden
  if (isOpen && !forceOpen) {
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

function renderTargetDrawer () {
  el.targetDrawer.replaceChildren()
  if (!state.highlightTargetId) {
    el.targetDrawer.hidden = true
    return
  }

  const target = state.targets.find((t) => t.id === state.highlightTargetId)
  if (!target) {
    el.targetDrawer.hidden = true
    return
  }

  const head = createNode('div', 'drawer-head')
  const left = createNode('div')
  const meta = createNode('div', 'event-meta')
  meta.appendChild(createNode('span', '', target.vendor))
  meta.appendChild(createNode('span', '', target.group || 'general'))
  meta.appendChild(createNode('span', '', target.category))
  meta.appendChild(createNode('span', '', `format:${target.format || 'html'}`))
  left.appendChild(meta)
  left.appendChild(createNode('h2', 'drawer-title', target.title))

  const closeBtn = createNode('button', 'action-btn', 'Close [Esc]')
  closeBtn.type = 'button'
  closeBtn.addEventListener('click', () => {
    state.highlightTargetId = null
    if (location.hash.includes('target=')) {
      history.replaceState(null, '', state.view === 'directory' ? '#directory' : '#')
    }
    renderTargetDrawer()
    renderCurrentView()
  })

  head.appendChild(left)
  head.appendChild(closeBtn)
  el.targetDrawer.appendChild(head)

  const grid = createNode('div', 'drawer-grid')
  const addStat = (label, value) => {
    const box = createNode('div', 'drawer-stat')
    box.appendChild(createNode('span', 'drawer-stat-label', label))
    box.appendChild(createNode('span', '', value || '--'))
    grid.appendChild(box)
  }

  const healthDetail = target.degradedReason
    ? `${target.health} (${target.degradedReason})`
    : `${target.health || 'pending'}${target.lastHttpStatus ? ` · HTTP ${target.lastHttpStatus}` : ''}`

  addStat('Target ID', target.id)
  addStat('Health & Status', healthDetail)
  addStat('SHA-256 Baseline', target.sha256 ? target.sha256.slice(0, 16) : 'none')
  addStat('Last Checked', target.lastCheckedAt || '--')
  addStat('Last Changed', target.lastChangedAt || 'unchanged since baseline')
  el.targetDrawer.appendChild(grid)

  const snapshotBox = createNode('pre', 'snapshot-preview')
  snapshotBox.hidden = true

  const actions = createNode('div', 'event-actions')
  if (target.sha256) {
    const viewSnapBtn = createNode('button', 'action-btn', 'View Canonical Snapshot')
    viewSnapBtn.type = 'button'
    viewSnapBtn.addEventListener('click', async () => {
      if (!snapshotBox.hidden) {
        snapshotBox.hidden = true
        viewSnapBtn.textContent = 'View Canonical Snapshot'
        return
      }
      snapshotBox.hidden = false
      viewSnapBtn.textContent = 'Hide Snapshot'
      if (state.snapshotsCache.has(target.id)) {
        snapshotBox.textContent = state.snapshotsCache.get(target.id)
        return
      }
      snapshotBox.textContent = 'Loading canonical sentence-per-line Markdown...'
      try {
        const res = await fetch(`./snapshots/${encodeURIComponent(target.id)}.md`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const md = await res.text()
        state.snapshotsCache.set(target.id, md)
        snapshotBox.textContent = md
      } catch (err) {
        snapshotBox.textContent = `Unable to load snapshot (${err.message}).`
      }
    })
    actions.appendChild(viewSnapBtn)
  }

  const copyBadgeBtn = createNode('button', 'action-btn', 'Copy Badge Markdown')
  copyBadgeBtn.type = 'button'
  copyBadgeBtn.addEventListener('click', () => {
    const base = `${location.origin}${location.pathname.replace(/\/index\.html$/, '').replace(/\/$/, '')}`
    copyTextWithFeedback(copyBadgeBtn, buildBadgeMarkdown(target.id, base))
  })
  actions.appendChild(copyBadgeBtn)

  if (target.vendorFeedPath) {
    const vendorFeedLink = createNode('a', 'action-btn', `${target.vendor} Atom Feed`)
    vendorFeedLink.href = target.vendorFeedPath
    actions.appendChild(vendorFeedLink)
  }

  const upstreamLink = createNode('a', 'action-btn', 'Upstream Source')
  upstreamLink.href = target.resolvedUrl || target.url
  upstreamLink.target = '_blank'
  upstreamLink.rel = 'noopener noreferrer'
  actions.appendChild(upstreamLink)

  el.targetDrawer.appendChild(actions)

  const targetEvents = state.changes.filter((e) => e.targetId === target.id)
  if (targetEvents.length > 0) {
    const historyWrap = createNode('div', 'delta-list')
    for (const evt of targetEvents.slice(0, 8)) {
      const link = createNode(
        'a',
        'action-btn',
        `${evt.detectedAt} · [${(evt.severity || 'medium').toUpperCase()}] +${evt.stats?.additions ?? 0}/-${evt.stats?.deletions ?? 0}`
      )
      link.href = `#event=${encodeURIComponent(evt.eventId)}`
      historyWrap.appendChild(link)
    }
    el.targetDrawer.appendChild(historyWrap)
  }

  el.targetDrawer.appendChild(snapshotBox)
  el.targetDrawer.hidden = false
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

  const opmlLink = createNode('a', 'action-btn', 'Download OPML Bundle')
  opmlLink.href = './feeds/drift.opml'

  actions.appendChild(dirBtn)
  actions.appendChild(feedLink)
  actions.appendChild(opmlLink)

  el.baselinePanel.appendChild(heading)
  el.baselinePanel.appendChild(desc)
  el.baselinePanel.appendChild(actions)
  el.baselinePanel.hidden = false
}

function renderTimeline () {
  renderBaselinePanel()
  renderArchiveBar()
  el.timelineList.replaceChildren()

  const filtered = filterTimelineEvents(state.changes, {
    group: state.group,
    category: state.category,
    severity: state.severity,
    riskTag: state.riskTag,
    search: state.search
  })

  if (state.changes.length > 0 && filtered.length === 0) {
    el.timelineList.appendChild(createNode('p', 'mono', 'No drift events match the active filters.'))
    return
  }

  filtered.forEach((evt, idx) => {
    const card = createNode('article', 'event-card')
    card.id = `card-${evt.eventId}`
    card.dataset.eventId = evt.eventId
    if (state.highlightEventId === evt.eventId) card.classList.add('is-highlighted')
    if (state.kbIndex === idx) card.classList.add('is-kb-focused')

    const head = createNode('div', 'event-head')
    const left = createNode('div')
    const meta = createNode('div', 'event-meta')
    const sev = evt.severity || 'medium'
    meta.appendChild(createNode('span', `sev-badge sev-${sev}`, sev))
    meta.appendChild(createNode('span', '', evt.vendor))
    meta.appendChild(createNode('span', '', evt.category))
    meta.appendChild(createNode('span', '', evt.detectedAt))
    if (evt.eventSha256) {
      meta.appendChild(createNode('span', '', `chain:${evt.eventSha256.slice(0, 8)}`))
    }
    left.appendChild(meta)
    left.appendChild(createNode('h2', 'event-title', evt.title))

    const stats = createNode('div', 'event-stats')
    stats.appendChild(createNode('span', 'stat-add', `+${evt.stats?.additions ?? 0}`))
    stats.appendChild(createNode('span', 'stat-del', `-${evt.stats?.deletions ?? 0}`))

    head.appendChild(left)
    head.appendChild(stats)
    card.appendChild(head)

    if (Array.isArray(evt.deltas) && evt.deltas.length > 0) {
      const deltaWrap = createNode('div', 'delta-list')
      for (const delta of evt.deltas) {
        const cls = delta.direction ? `delta-card is-${delta.direction}` : 'delta-card'
        deltaWrap.appendChild(createNode('div', cls, delta.summary))
      }
      card.appendChild(deltaWrap)
    }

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
    const inspectBtn = createNode('button', 'action-btn js-toggle-diff', 'Inspect Diff')
    inspectBtn.type = 'button'
    inspectBtn.addEventListener('click', () => {
      toggleEventDiff(evt.eventId, diffContainer, inspectBtn)
    })

    const copyBtn = createNode('button', 'action-btn', 'Copy Permalink')
    copyBtn.type = 'button'
    copyBtn.addEventListener('click', () => {
      const permalink = `${location.origin}${location.pathname}#event=${encodeURIComponent(evt.eventId)}`
      copyTextWithFeedback(copyBtn, permalink)
    })

    const targetBtn = createNode('a', 'action-btn', 'Service Baseline')
    targetBtn.href = `#target=${encodeURIComponent(evt.targetId)}`

    const sourceLink = createNode('a', 'action-btn', 'Upstream Source')
    sourceLink.href = evt.sourceUrl
    sourceLink.target = '_blank'
    sourceLink.rel = 'noopener noreferrer'

    actions.appendChild(inspectBtn)
    actions.appendChild(copyBtn)
    actions.appendChild(targetBtn)
    actions.appendChild(sourceLink)

    if (evt.waybackUrl) {
      const wbLink = createNode('a', 'action-btn', 'Wayback Proof')
      wbLink.href = evt.waybackUrl
      wbLink.target = '_blank'
      wbLink.rel = 'noopener noreferrer'
      actions.appendChild(wbLink)
    }

    card.appendChild(actions)
    card.appendChild(diffContainer)
    el.timelineList.appendChild(card)

    if (state.highlightEventId === evt.eventId) {
      toggleEventDiff(evt.eventId, diffContainer, inspectBtn, true)
      card.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  })
}

function renderDirectory () {
  el.directoryBody.replaceChildren()
  el.archiveBar.hidden = true

  const filtered = filterDirectoryTargets(state.targets, {
    group: state.group,
    category: state.category,
    search: state.search
  })

  if (filtered.length === 0) {
    const tr = createNode('tr')
    const td = createNode('td', 'mono', 'No monitored targets match the current filter.')
    td.colSpan = 6
    tr.appendChild(td)
    el.directoryBody.appendChild(tr)
    return
  }

  let rowToScroll = null

  filtered.forEach((target, idx) => {
    const tr = createNode('tr')
    tr.dataset.targetId = target.id
    if (state.highlightTargetId === target.id) {
      tr.classList.add('is-highlighted')
      rowToScroll = tr
    }
    if (state.kbIndex === idx) {
      tr.classList.add('is-kb-focused')
    }

    const vendorTd = createNode('td')
    vendorTd.appendChild(createNode('div', '', target.vendor))
    vendorTd.appendChild(createNode('div', 'mono', target.group || 'general'))

    const docTd = createNode('td')
    docTd.appendChild(createNode('div', '', target.title))
    docTd.appendChild(createNode('div', 'mono', `${target.id} · ${target.format || 'html'}`))

    const catTd = createNode('td', 'mono', target.category)

    const baseTd = createNode('td')
    const health = target.health || 'pending'
    const healthLabel = target.degradedReason ? `${health}: ${target.degradedReason}` : health
    const healthPill = createNode('span', `health-dot is-${health === 'ok' ? 'ok' : 'degraded'}`, healthLabel)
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

    const actionsTd = createNode('td')
    const rowActions = createNode('div', 'row-actions')

    const inspectBtn = createNode('button', 'action-btn js-inspect-target', 'Inspect')
    inspectBtn.type = 'button'
    inspectBtn.addEventListener('click', () => {
      state.highlightTargetId = target.id
      location.hash = `target=${encodeURIComponent(target.id)}`
      renderTargetDrawer()
    })

    const copyBadgeBtn = createNode('button', 'action-btn', 'Copy Badge')
    copyBadgeBtn.type = 'button'
    copyBadgeBtn.addEventListener('click', () => {
      const base = `${location.origin}${location.pathname.replace(/\/index\.html$/, '').replace(/\/$/, '')}`
      copyTextWithFeedback(copyBadgeBtn, buildBadgeMarkdown(target.id, base))
    })

    const srcLink = createNode('a', 'action-btn', 'Source')
    srcLink.href = target.resolvedUrl || target.url
    srcLink.target = '_blank'
    srcLink.rel = 'noopener noreferrer'

    rowActions.appendChild(inspectBtn)
    rowActions.appendChild(copyBadgeBtn)
    rowActions.appendChild(srcLink)
    actionsTd.appendChild(rowActions)

    tr.appendChild(vendorTd)
    tr.appendChild(docTd)
    tr.appendChild(catTd)
    tr.appendChild(baseTd)
    tr.appendChild(badgeTd)
    tr.appendChild(actionsTd)
    el.directoryBody.appendChild(tr)
  })

  if (rowToScroll) {
    rowToScroll.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
}

function rerenderOpenDiffs () {
  for (const card of el.timelineList.querySelectorAll('.event-card')) {
    const eventId = card.dataset.eventId
    const diffContainer = card.querySelector('.diff-container')
    if (eventId && diffContainer && !diffContainer.hidden && state.eventsCache.has(eventId)) {
      renderHunks(diffContainer, state.eventsCache.get(eventId))
    }
  }
}

function renderCurrentView () {
  const isTimeline = state.view === 'timeline'
  el.timelineView.hidden = !isTimeline
  el.directoryView.hidden = isTimeline
  el.riskFilterBar.hidden = !isTimeline
  el.severitySelect.hidden = !isTimeline

  el.tabTimeline.classList.toggle('is-active', isTimeline)
  el.tabDirectory.classList.toggle('is-active', !isTimeline)
  el.tabTimeline.setAttribute('aria-selected', String(isTimeline))
  el.tabDirectory.setAttribute('aria-selected', String(!isTimeline))

  updateContextualFeedLink()
  renderTargetDrawer()

  if (isTimeline) {
    renderTimeline()
  } else {
    renderDirectory()
  }
}

function bindKeyboardShortcuts () {
  window.addEventListener('keydown', (event) => {
    const activeTag = document.activeElement?.tagName
    const inEditable = activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA'

    if (event.key === 'Escape') {
      if (inEditable) {
        document.activeElement.blur()
        return
      }
      if (state.highlightTargetId) {
        state.highlightTargetId = null
        renderTargetDrawer()
      }
      return
    }

    if (inEditable) return

    if (event.key === '/') {
      event.preventDefault()
      el.searchInput.focus()
      return
    }

    const items = state.view === 'timeline'
      ? Array.from(el.timelineList.querySelectorAll('.event-card'))
      : Array.from(el.directoryBody.querySelectorAll('tr[data-target-id]'))

    if (items.length === 0) return

    if (event.key === 'j' || event.key === 'k') {
      event.preventDefault()
      const delta = event.key === 'j' ? 1 : -1
      const next = state.kbIndex < 0
        ? 0
        : Math.max(0, Math.min(items.length - 1, state.kbIndex + delta))
      state.kbIndex = next
      items.forEach((node, idx) => node.classList.toggle('is-kb-focused', idx === next))
      items[next].scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      return
    }

    if (event.key === 'Enter' && state.kbIndex >= 0 && state.kbIndex < items.length) {
      const targetNode = items[state.kbIndex]
      const trigger = targetNode.querySelector('.js-toggle-diff, .js-inspect-target')
      if (trigger) trigger.click()
    }
  })
}

async function init () {
  applyHashRoute()
  renderRiskFilterBar()
  bindKeyboardShortcuts()

  el.tabTimeline.addEventListener('click', () => {
    state.view = 'timeline'
    state.kbIndex = -1
    if (location.hash === '#directory') history.replaceState(null, '', '#')
    renderCurrentView()
  })

  el.tabDirectory.addEventListener('click', () => {
    state.view = 'directory'
    state.kbIndex = -1
    location.hash = 'directory'
    renderCurrentView()
  })

  const setDiffMode = (mode) => {
    state.diffMode = mode
    el.modeUnified.classList.toggle('is-active', mode === 'unified')
    el.modeSplit.classList.toggle('is-active', mode === 'split')
    rerenderOpenDiffs()
  }

  el.modeUnified.addEventListener('click', () => setDiffMode('unified'))
  el.modeSplit.addEventListener('click', () => setDiffMode('split'))

  el.searchInput.addEventListener('input', () => {
    state.search = el.searchInput.value
    state.kbIndex = -1
    renderCurrentView()
  })

  el.groupSelect.addEventListener('change', () => {
    state.group = el.groupSelect.value
    state.kbIndex = -1
    renderCurrentView()
  })

  el.categorySelect.addEventListener('change', () => {
    state.category = el.categorySelect.value
    state.kbIndex = -1
    renderCurrentView()
  })

  el.severitySelect.addEventListener('change', () => {
    state.severity = el.severitySelect.value
    state.kbIndex = -1
    renderCurrentView()
  })

  window.addEventListener('hashchange', () => {
    applyHashRoute()
    renderRiskFilterBar()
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
    state.archiveMonths = Array.isArray(changesPayload.archiveMonths) ? changesPayload.archiveMonths : []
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
