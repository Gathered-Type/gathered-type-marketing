// Standalone local trial runner. Uses only Node built-ins before the lockfile install.
import fs from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dir = '.gt-local'
const stateFile = dir + '/state.json'
const lock = dir + '/running'
const stop = dir + '/stop'
const read = (path) => fs.readFileSync(path, 'utf8')
const exists = (path) => !!fs.lstatSync(path, { throwIfNoEntry: false })
const digest = (path) => createHash('sha256').update(read(path)).digest('hex')
const fresh = (path, data) => fs.writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
const fail = (message) => {
  throw new TrialError(message)
}
class TrialError extends Error {}
const json = process.argv.includes('--json')
const report = (event, message, data = {}) => {
  console.log(json ? JSON.stringify({ event, message, ...data }) : message)
}

export const secret = () => randomBytes(32).toString('hex')
export const url = (port) => 'http://127.0.0.1:' + port
export function envFile(path, settings, template) {
  let text = template ? read(template).trimEnd() + '\n' : ''
  for (const [name, value] of Object.entries(settings)) {
    if (/[\r\n\0$#"'\\]/.test(String(value))) fail('Unsupported character in ' + name)
    const line = new RegExp('^' + name + '=.*$', 'm')
    const entry = name + '=' + value
    text = line.test(text) ? text.replace(line, () => entry) : text + entry + '\n'
  }
  fresh(path, text)
}

// Compose and application variables from an unrelated shell must not select
// a remote database, payment processor, mail provider or public bind address.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(PATH|HOME|USER|SHELL|TMPDIR|TEMP|TMP|LANG|LC_ALL|XDG_CACHE_HOME|XDG_DATA_HOME|PNPM_HOME|COREPACK_HOME|DOCKER_CONFIG|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/.test(
      key,
    ),
  ),
)
Object.assign(env, { NEXT_TELEMETRY_DISABLED: '1', STRAPI_TELEMETRY_DISABLED: 'true', CI: 'true' })

function probe(bin, args) {
  const result = spawnSync(bin, args, { env, encoding: 'utf8', timeout: 15000 })
  return result.status === 0 ? result.stdout.trim() : ''
}

async function choose(port, used) {
  for (let n = port; n < port + 100; n++) {
    if (used.has(n)) continue
    const free = await new Promise((resolve) => {
      const socket = createServer()
      socket.once('error', () => resolve(false))
      socket.listen(n, '127.0.0.1', () => socket.close(() => resolve(true)))
    })
    if (free) return n
  }
  fail('No available local port near ' + port)
}

function running() {
  if (!exists(lock)) return false
  const pid = Number(read(lock))
  if (!Number.isSafeInteger(pid) || pid < 2)
    fail('Check the interrupted launcher in .gt-local before restarting.')
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

async function checkURL([label, port, path, expected = 200, redirect]) {
  const origin = url(port)
  let target = new URL(path, origin)
  for (let i = 0; i < 6; i++) {
    const response = await fetch(target, { redirect: 'manual', signal: AbortSignal.timeout(12000) })
    const status = response.status
    const location = response.headers.get('location')
    if (expected === 'healthy') {
      if (status !== 200 || (await response.json()).ok !== true) throw Error()
      return
    }
    await response.body?.cancel()
    if (location && status >= 300 && status < 400) {
      target = new URL(location, target)
      if (
        !['localhost', '127.0.0.1'].includes(target.hostname) ||
        target.protocol !== 'http:' ||
        target.port !== String(port)
      )
        throw Error()
      if (redirect && target.pathname.replace(/\/$/, '') === redirect) return
      target.hostname = '127.0.0.1'
      continue
    }
    if (!redirect && status === expected) return
    break
  }
  throw Error(label)
}

async function trial(app) {
  process.chdir(root)
  process.umask(0o077)
  const [action = 'check', ...flags] = process.argv.slice(2).filter((v) => v !== '--json')
  const options = {}
  for (const flag of flags) {
    const [, key, value] = /^--([a-z]+)=(.+)$/.exec(flag) ?? []
    if (
      !app.options?.includes(key) ||
      !['start', 'init'].includes(action) ||
      Object.hasOwn(options, key)
    )
      fail('Check setup/README.md for supported first-run options.')
    if (!/^[\p{L}\p{M}\p{N} ._+@:/-]{1,100}$/u.test(value) || value !== value.trim())
      fail('Use plain text for --' + key)
    if (key === 'email' && !/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value))
      fail('Enter a valid email address.')
    if (key === 'timezone') {
      try {
        new Intl.DateTimeFormat('en', { timeZone: value })
      } catch {
        fail('Use a time zone such as Europe/Paris.')
      }
    }
    if (key === 'locale' && !app.locales.includes(value))
      fail('Choose a language from ' + app.locales.join(', '))
    options[key] = value
  }
  if (!['check', 'init', 'start', 'verify', 'stop', 'finish'].includes(action))
    fail('Use check, init, start, verify, stop or finish. See setup/README.md.')
  if (process.platform === 'win32')
    fail('Use a supported Mac or Linux environment. See setup/README.md.')
  const [major, minor, patch] = process.versions.node.split('.').map(Number)
  const version = major * 10000 + minor * 100 + patch
  if (version < (app.node ?? 242203)) fail('Install a compatible Node.js version. See setup/README.md.')
  if (app.marker && exists(app.marker))
    fail('Installation-specific checkout. Use a fresh public clone for a local trial.')
  if (exists(dir) && !fs.lstatSync(dir).isDirectory()) fail('Expected a local setup directory.')
  let state = exists(stateFile) ? JSON.parse(read(stateFile)) : null
  const files = app.files ?? ['.env']
  if (
    state &&
    (state.app !== app.id ||
      state.root !== process.cwd() ||
      !new RegExp('^gt-' + app.id + '-[a-f0-9]{12}$').test(state.project))
  )
    fail('This trial belongs to another folder. Use its original checkout.')
  if (action === 'verify' && (!state || !running() || exists(stop)))
    fail('Start the managed trial before verification.')
  if (action === 'finish' && (!app.clear || !state?.prepared || exists(lock)))
    fail('Finish is for a stopped trial after first sign-in. See setup/README.md.')
  if (action === 'stop' && !state) fail('No managed trial in this folder.')
  if (action === 'stop' && running()) {
    if (!exists(stop)) fresh(stop, 'stop')
    for (let i = 0; i < 120 && running(); i++) await delay(500)
    if (running() || exists(lock)) fail('Stop is still pending. Check the launcher terminal.')
    return report('stopped', 'Stopped. Local data retained.')
  }
  if (state && action !== 'stop' && flags.length)
    fail('First-run options cannot change an existing trial. Start without flags.')
  const reserved = [
    ...new Set([
      ...files.flatMap((file) =>
        [
          '.env',
          '.env.local',
          '.env.development',
          '.env.development.local',
          '.env.production',
          '.env.production.local',
        ].map((name) => resolve(dirname(file), name)),
      ),
      ...(app.guard ?? []).map((path) => resolve(path)),
    ]),
  ]
  if (!state) {
    if (app.uploads && exists(app.uploads) && fs.readdirSync(app.uploads).some((n) => n !== '.gitkeep'))
      fail('Existing uploads detected. Use a fresh clone.')
    if (exists(dir) || reserved.some(exists))
      fail(
        'Existing settings or data detected. Nothing changed. Use a separate fresh clone or the manual guide.',
      )
  } else if (action !== 'stop') {
    if (
      reserved.some(
        (path) =>
          !files.some((file) => resolve(file) === path) &&
          exists(path) &&
          !app.guard?.some((v) => resolve(v) === path),
      )
    )
      fail('Extra environment file detected. Review it before using this checkout.')
    for (const file of files)
      if (
        !exists(file) ||
        !fs.lstatSync(file).isFile() ||
        (!app.editable && digest(file) !== state.hashes[file])
      )
        fail(
          'Settings changed outside setup. Preserve them and follow the manual guide in setup/README.md.',
        )
  }
  if (action === 'start' && (running() || exists(lock)))
    fail('A launcher is active or interrupted. Run node setup.mjs verify or node setup.mjs stop.')
  if (!['verify', 'finish'].includes(action)) {
    if (app.compose) {
      const endpoint = probe('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])
      if (!endpoint.startsWith('unix://') || process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT)
        fail('Select a local Docker context without shell overrides first.')
      if (!probe('docker', ['info', '--format', '{{.ServerVersion}}']))
        fail('Start the local Docker engine, then rerun check.')
      if (!probe('docker', ['compose', 'version', '--short']))
        fail('Install Docker Compose v2 or later.')
    }
    if (action !== 'stop')
      for (const bin of app.tools ?? []) {
        const found = probe(bin, ['--version'])
        if (!found || (bin === 'pnpm' && !found.startsWith('10.')))
          fail(
            'Install ' + bin + (bin === 'pnpm' ? ' 10' : '') + ' and rerun check. See setup/README.md.',
          )
      }
  }
  const ports = state?.ports ?? {}
  if (!state || action === 'start') {
    const used = new Set()
    for (const [key, preferred] of Object.entries(app.ports)) {
      const port = await choose(ports[key] ?? preferred, used)
      if (state && port !== ports[key])
        fail(
          'Saved port ' +
            ports[key] +
            ' is busy. Stop the conflicting service or use another fresh clone.',
        )
      ports[key] = port
      used.add(port)
    }
  }
  const checks = app.checks(ports)
  const links = Object.fromEntries(checks.map(([name, port, path]) => [name, url(port) + path]))
  const summary = { app: app.id, ports, links, project: state?.project }
  if (action === 'check')
    return report(
      'check',
      app.id +
        ' prerequisites found. ' +
        (state ? 'Managed trial found.' : 'Fresh checkout.') +
        ' Ports ' +
        JSON.stringify(ports),
      { app: app.id, ports, configured: !!state },
    )
  if (!state) {
    fs.mkdirSync(dir, { mode: 0o700 })
    const project = 'gt-' + app.id + '-' + secret().slice(0, 12)
    await app.configure(ports, options)
    state = { app: app.id, project, root: process.cwd(), ports }
    report('initialized', 'Created private local settings. Keep this folder for restarts.')
  }
  const save = () => {
    state.hashes = Object.fromEntries(files.map((file) => [file, digest(file)]))
    const tmp = stateFile + '.' + secret()
    fresh(tmp, JSON.stringify(state))
    fs.renameSync(tmp, stateFile)
  }
  if (action === 'finish') {
    fresh(lock, String(process.pid))
    try {
      const file = files[0]
      let updated = read(file)
      for (const [key, value] of Object.entries(app.clear))
        updated = updated.replace(new RegExp('^' + key + '=.*$', 'm'), key + '=' + value)
      const tmp = file + '.' + secret()
      fresh(tmp, updated)
      fs.renameSync(tmp, file)
      state.finished = true
      save()
      return report('finished', 'First-use settings removed. Existing accounts are unchanged.')
    } finally {
      fs.rmSync(lock, { force: true })
    }
  }
  if (!exists(stateFile)) save()
  if (action === 'init')
    return report('configured', 'Settings ready. Run node setup.mjs start.', {
      ...summary,
      project: state.project,
    })
  const children = new Set()
  let stopping = false
  let fault = ''
  let signal
  const interrupted = new Promise((resolve) => {
    signal = resolve
  })
  const cancel = () => {
    stopping = true
    signal()
  }
  const logFile = dir + '/run.log'
  const run = async (
    label,
    command,
    { cwd = '.', extra = {}, service = false, output, cleanup = false } = {},
  ) => {
    if (stopping && !cleanup) throw new TrialError(fault)
    report('step', label)
    const log = fs.openSync(logFile, 'a', 0o600)
    const out = output ? fs.openSync(output, 'w', 0o600) : log
    const child = spawn(command[0], command.slice(1), {
      cwd,
      env: { ...env, ...extra },
      detached: true,
      stdio: ['ignore', out, log],
    })
    fs.closeSync(log)
    if (output) fs.closeSync(out)
    children.add(child)
    const result = new Promise((resolve) => {
      child.once('error', () => resolve(1))
      child.once('close', (code) => resolve(code))
    }).then((code) => {
      children.delete(child)
      if (service && !stopping) {
        fault = label + ' exited unexpectedly.'
        cancel()
      }
      return code
    })
    if (!service) {
      const code = await (cleanup ? result : Promise.race([result, interrupted]))
      if (
        code !== 0 &&
        !stopping &&
        command[0] === 'docker' &&
        read(logFile).slice(-1400).includes('all predefined address pools')
      )
        fail(
          'Docker has no free networks. Stop another managed trial, then retry. Leave unrelated networks alone.',
        )
      if (code !== 0)
        throw new TrialError(
          stopping && !cleanup
            ? fault
            : label + ' failed. Review .gt-local/run.log locally, correct the cause and retry.',
        )
    }
  }
  const compose = [
    'docker',
    'compose',
    '-p',
    state.project,
    '--env-file',
    files[0],
    ...(app.compose ?? []),
  ]
  const down = async () => {
    if (app.compose)
      await run('Stopping this trial’s containers', [...compose, 'down'], { cleanup: true })
  }
  if (action === 'stop') {
    await down()
    fs.rmSync(lock, { force: true })
    fs.rmSync(stop, { force: true })
    return report('stopped', 'Stopped. Local data retained.')
  }
  const verify = async (wait) => {
    const until = Date.now() + (wait ? 240000 : 0)
    let remaining = checks
    do {
      const results = await Promise.allSettled(remaining.map(checkURL))
      remaining = remaining.filter((_, i) => results[i].status === 'rejected')
      if (!remaining.length) return
      if (Date.now() >= until)
        fail(
          'Could not verify ' + remaining.map((c) => c[0]).join(', ') + '. Check local logs and retry.',
        )
      await delay(1300)
    } while (!stopping)
    throw new TrialError(fault)
  }
  const ready = () =>
    report(
      'ready',
      Object.entries(links)
        .map(([k, v]) => k + ' ' + v)
        .join('\n') +
        '\n' +
        (state.finished ? 'Use your existing administrator account.' : app.next) +
        '\nStop with Ctrl+C or node setup.mjs stop. Restart with node setup.mjs start.',
      { ...summary, project: state.project },
    )
  if (action === 'verify') {
    await verify(false)
    return ready()
  }
  fresh(lock, String(process.pid))
  process.on('SIGINT', cancel)
  process.on('SIGTERM', cancel)
  const timer = setInterval(() => {
    if (exists(stop)) cancel()
  }, 400)
  let attempted = false
  try {
    if (!state.installed) {
      await app.install?.(run)
      state.installed = true
      save()
    }
    if (app.compose) {
      attempted = true
      await run('Starting isolated services', [
        ...compose,
        'up',
        '-d',
        '--wait',
        '--wait-timeout',
        '360',
        ...(app.up ?? []),
      ])
    }
    const ctx = { run, ports, compose, first: !state.prepared }
    if (!state.prepared) {
      await app.prepare?.(ctx)
      state.prepared = true
      save()
    }
    await app.start?.(ctx)
    report('waiting', 'Waiting for the app to respond.')
    await verify(true)
    ready()
    await interrupted
    if (fault) fail(fault)
  } catch (e) {
    if (!(stopping && !fault && e instanceof TrialError && !e.message)) throw e
  } finally {
    stopping = true
    clearInterval(timer)
    const terminate = (sig) => {
      for (const child of children)
        if (child.pid)
          try {
            process.kill(-child.pid, sig)
          } catch {}
    }
    terminate('SIGTERM')
    for (let i = 0; i < 40 && children.size; i++) await delay(150)
    terminate('SIGKILL')
    if (attempted) await down()
    fs.rmSync(stop, { force: true })
    fs.rmSync(lock, { force: true })
    report('stopped', 'Trial stopped. Settings and data retained.')
  }
}

export function launch(app) {
  trial(app).catch((error) => {
    report(
      'error',
      error instanceof TrialError
        ? error.message
        : 'Setup interrupted (' +
            (error.code ?? 'check local files') +
            '). See setup/README.md. Keep existing data.',
    )
    process.exitCode = 1
  })
}
