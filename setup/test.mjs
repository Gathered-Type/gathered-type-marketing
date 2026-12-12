import { fileURLToPath } from 'node:url'
// Run with node --test setup/test.mjs. No network, provider or Docker engine needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gt-setup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'setup'))
  const run = (file, ...args) => {
    const result = spawnSync(process.execPath, [file, ...args, '--json'], {
      cwd: dir,
      env: { HOME: dir, PATH: process.env.PATH },
      encoding: 'utf8',
    })
    assert.equal(result.stderr, '')
    const event = JSON.parse(result.stdout)
    assert.equal(result.status, event.event === 'error' ? 1 : 0)
    return event
  }
  return { dir, run }
}

test('trial refuses existing settings without printing or modifying them', (t) => {
  const { dir, run } = sandbox(t)
  copyFileSync(new URL('./runner.mjs', import.meta.url), join(dir, 'setup/runner.mjs'))
  writeFileSync(
    join(dir, 'setup.mjs'),
    "import {launch} from './setup/runner.mjs'; launch({id:'test',ports:{},checks:()=>[]})",
  )
  writeFileSync(join(dir, '.env'), 'KEEP=owner-value')
  const event = run('setup.mjs', 'init')
  assert.equal(event.event, 'error')
  assert.match(event.message, /Existing settings/)
  assert.equal(JSON.stringify(event).includes('owner-value'), false)
  assert.equal(readFileSync(join(dir, '.env'), 'utf8'), 'KEEP=owner-value')
  assert.equal(run('setup.mjs', 'verify').event, 'error')
})

test('hosting settings are private, unique, never overwritten and validated offline', (t) => {
  const { dir, run } = sandbox(t)
  const host = fileURLToPath(new URL('./host.mjs', import.meta.url))
  assert.equal(run(host, 'https://invalid/path').event, 'error')
  const domain = 'press.example.org'
  const init = run(host, domain)
  assert.equal(init.event, 'prepared')
  assert.ok(init.file.startsWith(dir + '/'))
  assert.equal(statSync(init.file).mode & 0o777, 0o600)
  const env = readFileSync(init.file, 'utf8')
  const secrets = env.match(/[a-f0-9]{64}/g)
  assert.ok(secrets.length >= 3)
  assert.equal(new Set(secrets).size, secrets.length)
  for (const secret of secrets) assert.ok(!JSON.stringify(init).includes(secret))
  assert.equal(run(host, domain).event, 'error')
  assert.ok(readFileSync(init.file, 'utf8') === env)
  if (init.inputs.length) assert.equal(run(host, domain, '--check').event, 'error')
  const filled = env.replace(/^([A-Z0-9_]+)=$/gm, '$1=owner@example.org')
  writeFileSync(init.file, filled)
  assert.equal(run(host, domain, '--check').event, 'checked')
  const stack = readFileSync(new URL('../' + init.compose, import.meta.url), 'utf8')
  assert.doesNotMatch(stack, /^\s*ports:/m)
  for (const route of init.routes) {
    assert.ok(stack.includes('  ' + route.service + ':'))
    assert.ok(stack.includes(String(route.port)))
  }
})
