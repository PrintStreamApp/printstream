import assert from 'node:assert/strict'
import { createServer, type AddressInfo } from 'node:net'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { encryptSecret } from '../../lib/secret-encryption.js'
import type { PluginSettingStore } from '../../plugin/types.js'
import { createSmtpTransport, readSmtpConfig, type SmtpConfig } from './transport.js'

function memoryStore(initial: Record<string, string> = {}): PluginSettingStore {
  const map = new Map(Object.entries(initial))
  const store: PluginSettingStore = {
    async get(key) { return map.get(key) ?? null },
    async set(key, value) { map.set(key, value) },
    async delete(key) { map.delete(key) },
    forWorkspace: () => store
  }
  return store
}

test('isConfigured requires host and fromEmail', async () => {
  assert.equal(await createSmtpTransport(memoryStore({})).isConfigured(), false)
  assert.equal(await createSmtpTransport(memoryStore({ host: 'smtp.x' })).isConfigured(), false)
  assert.equal(await createSmtpTransport(memoryStore({ host: 'smtp.x', fromEmail: 'a@x.co' })).isConfigured(), true)
})

test('readSmtpConfig decrypts the stored password and defaults the port', async () => {
  const config = await readSmtpConfig(memoryStore({
    host: 'smtp.example.com',
    fromEmail: 'printstream@example.com',
    username: 'user',
    password: encryptSecret('s3cret')
  }))
  assert.ok(config)
  assert.equal(config?.password, 's3cret')
  assert.equal(config?.port, 587) // non-secure default
  assert.equal((await readSmtpConfig(memoryStore({ host: 'h', fromEmail: 'a@x.co', secure: 'true' })))?.port, 465)
})

test('send formats the From header and forwards the message', async () => {
  const sent: Array<{ config: SmtpConfig; message: Record<string, unknown> }> = []
  const transport = createSmtpTransport(
    memoryStore({ host: 'smtp.example.com', fromEmail: 'printstream@example.com', fromName: 'PrintStream', password: encryptSecret('p') }),
    {
      createTransporter: (config) => ({
        sendMail: async (message) => { sent.push({ config, message }); return undefined }
      })
    }
  )

  await transport.send({ to: 'member@example.com', subject: 'Done', text: 'Job finished', html: '<p>Job finished</p>' })

  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.config.password, 'p')
  assert.deepEqual(sent[0]?.message, {
    from: { name: 'PrintStream', address: 'printstream@example.com' },
    to: 'member@example.com',
    subject: 'Done',
    text: 'Job finished',
    html: '<p>Job finished</p>'
  })
})

test('a sender name with a quote or comma keeps the address valid', async () => {
  const lines: string[] = []
  const server = createServer((socket) => {
    socket.write('220 test\r\n')
    let inData = false
    createInterface({ input: socket }).on('line', (line) => {
      lines.push(line)
      if (inData) {
        if (line !== '.') return
        inData = false
        socket.write('250 ok\r\n')
      } else if (line === 'DATA') {
        inData = true
        socket.write('354 go\r\n')
      } else socket.write('250 ok\r\n')
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  try {
    const transport = createSmtpTransport(memoryStore({
      host: '127.0.0.1',
      port: String((server.address() as AddressInfo).port),
      fromEmail: 'farm@example.com',
      fromName: 'Print "Farm", Inc'
    }))
    await transport.send({ to: 'member@example.com', subject: 'Done', text: 'Job finished' })
  } finally {
    await new Promise((resolve) => { server.close(resolve) })
  }
  assert.ok(lines.includes('MAIL FROM:<farm@example.com>'))
  assert.ok(lines.includes('From: "Print \\"Farm\\", Inc" <farm@example.com>'))
})

test('a refused connection says why when the host has several addresses', async () => {
  const refused = new AggregateError([new Error('connect ECONNREFUSED ::1:25'), new Error('connect ECONNREFUSED 127.0.0.1:25')], '')
  const transport = createSmtpTransport(memoryStore({ host: 'localhost', fromEmail: 'a@example.com' }), {
    createTransporter: () => ({ sendMail: async () => { throw refused } })
  })
  await assert.rejects(transport.send({ to: 'b@example.com', subject: 'x', text: 'x' }), /^Error: connect ECONNREFUSED 127\.0\.0\.1:25$/)
})
