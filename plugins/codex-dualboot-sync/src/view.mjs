// Opt-in local snapshot. Persist only allowlisted metadata and use textContent throughout.
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { local, atomic, check, fileOK, version } from './common.mjs'

const mark = '<!doctype html><!-- dualboot-sync:library:1 -->'
const output = path.join(local, 'library.html')
const text = (v) => String(v ?? '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
function view() {
  const $ = (id) => document.getElementById(id)
  const { items, recovery, generated } = JSON.parse($('payload').textContent)
  let en = false,
    filter = 'all',
    folder = ''
  const tr = (zh, other) => (en ? other : zh)
  const el = (tag, content, cls) => {
    const e = document.createElement(tag)
    if (content !== undefined) e.textContent = content
    if (cls) e.className = cls
    return e
  }
  const norm = (s) =>
    String(s)
      .normalize('NFC')
      .toLowerCase()
      .replaceAll('\\', '/')
      .replace(/^\/volumes\/(?:data)?([a-z])(?=\/|$)/, '$1:')
  const groups = new Map()
  for (const r of items) {
    r.key = norm(r.path) || '—'
    r.search = norm([r.title, r.label, r.project, r.id, r.url, r.key, r.source].join(' '))
    const g = groups.get(r.key) || {
      name: r.project || r.path.split(/[\\/]/).filter(Boolean).at(-1) || '—',
      path: r.path,
      count: 0,
    }
    g.count++
    groups.set(r.key, g)
  }
  const folders = [...groups].sort(
    (a, b) => b[1].count - a[1].count || a[1].name.localeCompare(b[1].name),
  )
  const controls = () => [
    ['all', tr('全部会话', 'All sessions'), () => true],
    ['active', tr('未归档', 'Active'), (r) => !r.archived],
    ['fork', tr('分支', 'Forks'), (r) => r.fork],
    ['archived', tr('已归档', 'Archived'), (r) => r.archived],
    ['unmapped', tr('待匹配目录', 'Unmapped'), (r) => r.unmapped],
  ]
  const when = (value) => {
    const d = new Date(value)
    return Number.isNaN(+d)
      ? '—'
      : d.toLocaleDateString(en ? 'en-CA' : 'zh-CN', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })
  }
  function render() {
    const query = norm($('q').value.trim()).split(/\s+/).filter(Boolean)
    const rule = controls().find(([key]) => key === filter)
    const subset = items.filter(
      (r) => (!folder || folder === r.key) && query.every((k) => r.search.includes(k)),
    )
    $('filters').replaceChildren()
    for (const [key, name, include] of controls()) {
      const btn = el('button', name)
      btn.append(el('span', subset.filter(include).length))
      btn.setAttribute('aria-pressed', String(key === filter))
      btn.onclick = () => {
        filter = key
        render()
      }
      $('filters').append(btn)
    }
    const rows = subset.filter(rule[2])
    if ($('order').value === 'name') rows.sort((a, b) => a.title.localeCompare(b.title))
    else if ($('order').value === 'turns') rows.sort((a, b) => b.turns - a.turns)
    else rows.sort((a, b) => (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0))
    $('list').replaceChildren()
    $('heading').textContent = folder ? groups.get(folder).name : tr('会话库', 'Session library')
    $('sub').textContent = folder
      ? groups.get(folder).path
      : tr(
          groups.size +
            ' 个文件夹  ·  ' +
            items.length +
            ' 条会话  ·  ' +
            recovery +
            ' 条仅供恢复的记录',
          groups.size +
            ' folders  ·  ' +
            items.length +
            ' sessions  ·  ' +
            recovery +
            ' recovery records',
        )
    $('count').textContent = tr('显示 ' + rows.length + ' 条', 'Showing ' + rows.length)
    for (const r of rows) {
      const node = el('article'),
        body = el('div', undefined, 'body')
      const title = el(r.url ? 'a' : 'strong', r.title || r.id, 'name')
      if (r.url) title.href = r.url
      title.title = r.id
      title.setAttribute('aria-label', r.title || r.id)
      const head = el('div', undefined, 'rowTitle')
      head.append(title)
      if (r.label) head.append(el('span', r.label, 'badge'))
      if (r.archived) head.append(el('span', tr('已归档', 'Archived'), 'badge muted'))
      if (r.unmapped) head.append(el('span', tr('待匹配', 'Unmapped'), 'badge warn'))
      if (!r.url) head.append(el('span', tr('库中保留', 'Vault only'), 'badge muted'))
      body.append(head)
      const directory = el('button', r.path || '—', 'directory')
      directory.title = r.source && r.source !== r.path ? r.path + '  ←  ' + r.source : r.path
      directory.onclick = () => choose(r.key)
      body.append(directory)
      const meta = el('div', undefined, 'meta')
      meta.append(el('b', tr(r.turns + ' 轮', r.turns + ' turns')), el('time', when(r.created)))
      node.append(body, meta)
      const inspect = el('details')
      inspect.append(el('summary', tr('详情', 'Details')), el('code', 'ID  ' + r.id))
      if (r.project) inspect.append(el('p', tr('项目  ', 'Project  ') + r.project))
      if (r.source && r.source !== r.path)
        inspect.append(el('p', tr('源路径  ', 'Source  ') + r.source))
      if (r.url) inspect.append(el('code', r.url))
      node.append(inspect)
      $('list').append(node)
    }
    if (!rows.length) {
      const empty = el('section', undefined, 'empty')
      const btn = el('button', tr('清空筛选', 'Clear filters'))
      btn.onclick = reset
      empty.append(el('h2', tr('没有匹配的会话', 'No matching sessions')), btn)
      $('list').append(empty)
    }
  }
  function choose(key) {
    folder = key
    filter = 'all'
    $('q').value = ''
    $('folders').value = key
    render()
    window.scrollTo(0, 0)
  }
  function reset() {
    choose('')
  }
  function translate() {
    document.documentElement.lang = en ? 'en' : 'zh-CN'
    document.title = tr('本地会话库', 'Local session library') + ' · DualBoot Sync'
    $('language').textContent = tr('EN', '中')
    $('snapshot').textContent =
      tr('本地快照  ·  ', 'Local snapshot  ·  ') +
      new Date(generated).toLocaleString(en ? 'en-GB' : 'zh-CN', { hour12: false })
    $('q').placeholder = tr(
      '搜索会话名、文件夹、标签或 ID',
      'Search titles, folders, labels or IDs',
    )
    $('q').setAttribute('aria-label', $('q').placeholder)
    $('folders').setAttribute('aria-label', tr('选择文件夹', 'Choose a folder'))
    $('order').setAttribute('aria-label', tr('排序', 'Sort by'))
    const old = $('order').value
    $('order').replaceChildren(
      new Option(tr('最新创建', 'Newest first'), 'new'),
      new Option(tr('轮数最多', 'Most turns'), 'turns'),
      new Option(tr('按标题', 'Title'), 'name'),
    )
    $('order').value = old || 'new'
    $('folders').replaceChildren(new Option(tr('全部文件夹', 'All folders'), ''))
    for (const [k, g] of folders)
      $('folders').add(new Option(g.name + '  ·  ' + g.count + '   —   ' + g.path, k))
    $('folders').value = folder
    $('reset').textContent = tr('重置', 'Reset')
    $('note').textContent = tr(
      '点击标题在 Codex 打开，点击路径筛选文件夹。此文件只含本地索引，重新生成可刷新。请勿分享。',
      'Select a title to open Codex or a path to filter folders. Regenerate this private index to refresh. Keep it on this device.',
    )
    render()
  }
  $('folders').onchange = (e) => choose(e.target.value)
  $('order').onchange = render
  $('q').oninput = render
  $('reset').onclick = reset
  $('language').onclick = () => {
    en = !en
    translate()
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== $('q') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      $('q').focus()
    }
    if (e.key === 'Escape') {
      if ($('q').value) {
        $('q').value = ''
        render()
      } else reset()
    }
  })
  translate()
}
const css = `
:root{color-scheme:light dark;--bg:#f5f6f8;--paper:#fff;--ink:#192537;--muted:#596879;--line:#dfe5ed;--accent:#126257;--soft:#e1f3eb;--hot:#a65a0e}
@media(prefers-color-scheme:dark){:root{--bg:#12161c;--paper:#1c222b;--ink:#e8eff8;--muted:#a4b3c3;--line:#343f4d;--accent:#83e5c4;--soft:#1b3935;--hot:#ffbf87}}
*{box-sizing:border-box}body{margin:0;font:14px/1.6 system-ui,"Microsoft YaHei",sans-serif;background:var(--bg);color:var(--ink)}
header{background:var(--paper);border-bottom:1px solid var(--line)}
header>div,main{width:min(100% - 44px,1060px);margin:auto}
header>div,.rowTitle,#filters,.actions,.toolbar,.footer{display:flex;align-items:center;gap:12px}
header>div{height:66px}header strong{font-size:17px;letter-spacing:-.35px}
svg{width:32px;color:var(--accent)}#snapshot{margin-left:auto;color:var(--muted);font-size:13px}
h1{margin:33px 0 2px;font-size:clamp(25px,4vw,34px);letter-spacing:-.8px;line-height:1.35;overflow-wrap:anywhere}
#sub,#note,#count{color:var(--muted);overflow-wrap:anywhere}#note{margin:14px 0 24px;font-size:13px}
button,select,input,a{font:inherit;color:inherit}button,a,select,summary{cursor:pointer}
button,select,input{border:1px solid var(--line);background:var(--paper);border-radius:10px;padding:7px 13px;min-height:38px}
button:hover,select:hover,a:hover,summary:hover{color:var(--accent)}
button:focus-visible,select:focus-visible,input:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.toolbar{margin:23px 0 18px}.toolbar input{flex:1;min-width:0;height:46px;padding-left:16px;font-size:15px}.toolbar select{width:29%;height:46px}.toolbar button{height:46px}
#filters{gap:6px;flex-wrap:wrap}#filters button{background:transparent;border-color:transparent;padding:5px 10px}
#filters span{margin-left:6px;opacity:.75;font:12px ui-monospace,monospace}
#filters [aria-pressed=true]{color:var(--accent);background:var(--soft);font-weight:650}
.actions{margin-left:auto}.actions select{font-size:13px}#count{font-size:12px;white-space:nowrap}
#list{margin-top:14px;background:var(--paper);border-radius:17px;border:1px solid var(--line);overflow:hidden}
article{display:grid;grid-template-columns:minmax(0,1fr) 110px;align-items:center;padding:18px 24px 12px;column-gap:22px}
article+article{border-top:1px solid var(--line)}
.rowTitle{flex-wrap:wrap;gap:7px}.name{font-weight:620;letter-spacing:.05px;line-height:1.5;font-size:16px;overflow-wrap:anywhere;text-decoration:none}
a.name:hover{text-decoration:underline;text-underline-offset:4px}.badge{color:var(--accent);background:var(--soft);border-radius:6px;padding:2px 7px;font-size:12px;overflow-wrap:anywhere}
.badge.muted{background:var(--bg);color:var(--muted)}.badge.warn{color:var(--hot);background:var(--bg)}
.directory{border:none;color:var(--muted);background:none;max-width:100%;padding:0;min-height:22px;margin-top:4px;font-size:13px;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
.directory:hover{text-decoration:underline}.meta{text-align:right}.meta b{font-weight:550;display:block}time{font-size:12px;color:var(--muted)}
details{grid-column:1/-1;color:var(--muted);font-size:12px;overflow-wrap:anywhere}details[open]{margin-top:5px}summary{width:fit-content}code,details p{display:block;margin:6px 0 2px}
.empty{text-align:center;padding:45px 12px}.empty h2{font-size:18px}.footer{flex-wrap:wrap}
@media(max-width:710px){header>div,main{width:calc(100% - 28px)}header>div{height:59px}header strong{font-size:15px}#snapshot{font-size:11px;max-width:130px;text-align:right}#language{padding:4px 8px}
h1{margin-top:24px}.toolbar{flex-wrap:wrap;gap:9px}.toolbar input{flex-basis:100%}.toolbar select{flex:1;width:0;min-width:0}.footer{align-items:start}.actions{width:100%;justify-content:space-between}
article{padding:14px 14px 10px;grid-template-columns:minmax(0,1fr) 82px;column-gap:8px}.name{font-size:15px}.directory{font-size:12px}.meta{font-size:13px}.meta time{font-size:11px}}
`
export function libraryHTML(entries, generated = new Date().toISOString()) {
  const items = []
  let recovery = 0
  for (const r of entries) {
    if (r.recovery) {
      recovery++
      continue
    }
    const url = /^codex:\/\/threads\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(r.link)
      ? r.link
      : ''
    items.push({
      id: text(r.id),
      title: text(r.title),
      project: text(r.project),
      path: text(r.cwd),
      source: text(r.sourcePath),
      label: text(r.label),
      url,
      archived: !!r.archived,
      fork: r.slot > 0 || /^\(fork\d*\) /i.test(r.title),
      unmapped: !!r.unmapped,
      created: text(r.created),
      turns: Number(r.turns) || 0,
    })
  }
  const packed = JSON.stringify({ items, recovery, generated })
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
  const nonce = randomBytes(18).toString('base64')
  return (
    mark +
    `
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-` +
    nonce +
    `'; script-src 'nonce-` +
    nonce +
    `'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>DualBoot Sync</title><style nonce="` +
    nonce +
    `">` +
    css +
    `</style></head>
<body><header><div><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15A11 11 0 0 1 24 8L27 11M27 5V11H21M27 17A11 11 0 0 1 8 24L5 21M5 27V21H11"/></svg>
<strong>DualBoot Sync</strong><span id="snapshot"></span><button id="language">EN</button></div></header>
<main><h1 id="heading"></h1><div id="sub"></div>
<div class="toolbar"><input type="search" autocomplete="off" id="q"><select id="folders"></select><button id="reset"></button></div>
<div class="footer"><nav id="filters"></nav><div class="actions"><span id="count" role="status"></span><select id="order"></select></div></div>
<div id="list"></div><p id="note"></p><noscript>JavaScript is required for this offline view.</noscript></main>
<script nonce="` +
    nonce +
    `" type="application/json" id="payload">` +
    packed +
    `</script>
<script nonce="` +
    nonce +
    `">(` +
    view.toString() +
    `)()</script></body></html>`
  )
}
export function writeView(entries) {
  if (fs.existsSync(output)) {
    fileOK(output)
    check(fs.readFileSync(output, 'utf8').startsWith(mark), 'foreign-view-file')
  }
  atomic(output, libraryHTML(entries))
  return {
    file: output,
    version,
    sessions: entries.filter((t) => !t.recovery).length,
    privateMetadata: true,
  }
}
