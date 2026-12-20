import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, createCipheriv, createDecipheriv, createHmac, hkdfSync } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { check, atomic, dir, fileOK, problem } from './common.mjs'

const magic = Buffer.from('CDS1')
export const indexName = 'sessions.cds'
export const keygen = () => randomBytes(32).toString('base64url')
export class Vault {
  constructor(root, key, owner) {
    check(/^[a-f0-9]{64}$/.test(owner), 'invalid-account')
    check(
      /^[a-zA-Z0-9_-]{43}$/.test(key) &&
        Buffer.from(key, 'base64url').toString('base64url') === key,
      'invalid-pairing-key',
    )
    this.root = root
    this.owner = owner
    this.file = path.join(root, indexName)
    this.objects = path.join(root, 'objects')
    const derive = (label) =>
      hkdfSync('sha256', Buffer.from(key, 'base64url'), owner, 'codex-dualboot/' + label, 32)
    this.secret = derive('aes-gcm/v1')
    this.mac = derive('addresses/v1')
  }
  seal(body, context) {
    const nonce = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', this.secret, nonce)
    c.setAAD(Buffer.from(context))
    return Buffer.concat([magic, nonce, c.update(body), c.final(), c.getAuthTag()])
  }
  open(body, context) {
    check(body.length >= 32 && body.subarray(0, 4).equals(magic), 'vault-format')
    const d = createDecipheriv('aes-256-gcm', this.secret, body.subarray(4, 16))
    d.setAAD(Buffer.from(context))
    d.setAuthTag(body.subarray(-16))
    try {
      return Buffer.concat([d.update(body.subarray(16, -16)), d.final()])
    } catch {
      throw problem(
        'authentication-failed',
        'Wrong pairing code, different Codex account or damaged vault. No data imported.',
      )
    }
  }
  create() {
    check(!fs.existsSync(this.file), 'vault-exists')
    dir(this.objects)
    this.data = { schema: 1, owner: this.owner, revision: 0, families: {} }
    this.save()
  }
  load() {
    check(
      fs.existsSync(this.file),
      'vault-offline',
      'Shared directory or sessions.cds unavailable. Reconnect the original disk.',
    )
    fileOK(this.file)
    check(fs.lstatSync(this.objects).isDirectory(), 'unsafe-directory')
    this.data = JSON.parse(this.open(fs.readFileSync(this.file), 'index'))
    check(this.data.schema === 1 && this.data.owner === this.owner, 'vault-format')
    return this.data
  }
  save() {
    this.data.revision++
    atomic(this.file, this.seal(Buffer.from(JSON.stringify(this.data)), 'index'))
  }
  address(buf) {
    return createHmac('sha256', this.mac).update(buf).digest('hex')
  }
  objectPath(key) {
    check(/^[0-9a-f]{64}$/.test(key), 'invalid-address')
    return path.join(this.objects, key + '.bin')
  }
  put(buf) {
    const id = this.address(buf),
      p = this.objectPath(id)
    if (!fs.existsSync(p)) {
      const sealed = this.seal(gzipSync(buf, { level: 3 }), id)
      atomic(p, sealed)
    } else fileOK(p)
    return id
  }
  get(id) {
    const p = this.objectPath(id)
    check(fs.existsSync(p), 'missing-block')
    check(fileOK(p).size <= 5 * 1024 * 1024, 'block-size')
    const buf = gunzipSync(this.open(fs.readFileSync(p), id), { maxOutputLength: 4 * 1024 * 1024 })
    check(this.address(buf) === id, 'bad-block')
    return buf
  }
}
