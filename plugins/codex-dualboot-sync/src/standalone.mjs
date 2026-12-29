import http from 'node:http'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { problem } from './common.mjs'
import { run, safeReason } from './sync.mjs'
import { panelHTML, panelStatus, summary } from './panel.mjs'

// Only launched by the local CLI. Never start a listener when loading the plugin.
export async function servePanel({
  status = panelStatus,
  execute = run,
  idleMs = 15 * 60_000,
} = {}) {
  const html = panelHTML(true)
  const token = randomBytes(32).toString('hex')
  let timer,
    busy = false,
    origin
  const expire = () => {
    clearTimeout(timer)
    timer = setTimeout(() => server.close(), idleMs)
  }
  const server = http.createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    const reply = (code, body, type = 'application/json') => {
      res.writeHead(code, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy':
          "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:",
      })
      res.end(type === 'text/html' ? body : JSON.stringify(body))
    }
    if ('http://' + req.headers.host !== origin) return reply(403, { error: 'forbidden' })
    if (req.method === 'GET' && req.url === '/') return reply(200, html, 'text/html')
    if (
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers.authorization !== 'Bearer ' + token ||
      req.headers['transfer-encoding'] ||
      Number(req.headers['content-length'] ?? 0) !== 0
    )
      return reply(403, { error: 'forbidden' })
    if (!['/sync_panel', '/sync_preview', '/sync_now'].includes(req.url))
      return reply(404, { error: 'unknown-action' })
    if (req.url === '/sync_now' && req.headers['x-confirm-sync'] !== 'yes')
      return reply(403, { error: 'confirmation-required' })
    if (busy) return reply(409, { error: 'busy' })
    busy = true
    clearTimeout(timer)
    try {
      const value =
        req.url === '/sync_panel'
          ? status()
          : summary(await execute({ preview: req.url === '/sync_preview' }))
      reply(200, value)
    } catch (err) {
      reply(500, { error: safeReason(err) })
    } finally {
      busy = false
      if (server.listening) expire()
    }
  })
  server.once('close', () => clearTimeout(timer))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  expire()
  return { server, url: origin + '/#' + token }
}

export async function openPanel() {
  const { server, url } = await servePanel()
  const opener =
    process.platform === 'win32'
      ? path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
      : process.platform === 'darwin'
        ? '/usr/bin/open'
        : 'xdg-open'
  try {
    const app = spawn(opener, [url], { stdio: 'ignore', windowsHide: true })
    await once(app, 'spawn')
    app.unref()
    if (process.stdout.isTTY)
      console.log('已请求打开本机面板。空闲 15 分钟后退出，按 Ctrl+C 可提前关闭。')
  } catch {
    server.close()
    throw problem('browser-unavailable')
  }
}
