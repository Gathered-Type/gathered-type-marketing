// This command prepares an owner's private settings. It never contacts a provider.
import { randomBytes } from 'node:crypto'
import { readFileSync, chmodSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { homedir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const secret = () => randomBytes(32).toString('hex')
const app = 'gathered-type-marketing'
const targets = { proxy: [8080, 'PRODUCTION_ORIGIN'] }
const inputs = ['BRAND_NAME', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM']
const compose = 'compose.coolify.yaml'
function prepare() {
  const check = process.argv.includes('--check')
  const args = process.argv.slice(2).filter((v) => v !== '--json' && v !== '--check')
  const domain = args[0]?.toLowerCase()
  if (
    args.length !== 1 ||
    domain.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)
  )
    throw Error('Use node setup/host.mjs press.example.org with a hostname only.')
  if (process.platform === 'win32') throw Error('Run in a private Linux home or on macOS.')
  const origin = 'https://' + domain
  const settings = {
    PRODUCTION_ORIGIN: origin,
    GHOST_DB_PASSWORD: secret(),
    GHOST_DB_ROOT_PASSWORD: secret(),
    GHOST_CONNECTOR_KEY: secret(),
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
  }
  const directory = join(homedir(), '.config', 'gathered-type', app, domain)
  const root = fileURLToPath(new URL('../', import.meta.url))
  const location = relative(root, directory)
  if (!isAbsolute(location) && !location.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')))
    throw Error('Use a home directory outside this checkout.')
  const file = join(directory, 'production.env')
  if (check) {
    const info = lstatSync(file)
    if (!info.isFile() || info.mode & 0o077) throw Error('Use a private regular file with mode 600.')
    let current
    try {
      current = parseEnv(readFileSync(file, 'utf8'))
    } catch {
      throw Error('Check the format of production.env privately.')
    }
    const missing = [...inputs, ...Object.keys(settings)].filter((k) => !current[k]?.trim())
    if (missing.length) throw Error('Complete first-use settings: ' + missing.join(', '))
    for (const [, key] of Object.values(targets)) {
      let u
      try {
        u = new URL(current[key])
      } catch {
        throw Error('Check ' + key)
      }
      if (u.protocol !== 'https:' || u.origin !== current[key])
        throw Error('Use an HTTPS origin with no path or credentials for ' + key)
    }
    if (current[Object.values(targets)[0][1]] !== origin)
      throw Error('The primary URL must match the hostname.')
    if (current.POSTGRES_PASSWORD && !/^[A-Za-z0-9_-]{24,}$/.test(current.POSTGRES_PASSWORD))
      throw Error('Use a URL-safe database password of at least 24 characters.')
    return {
      event: 'checked',
      message:
        'Required first-use fields are present. Provider accounts and DNS still need verification.',
    }
  }
  process.umask(0o077)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (!lstatSync(directory).isDirectory()) throw Error('Expected a private configuration directory.')
  chmodSync(directory, 0o700)
  const lines = Object.entries(settings).map(([k, v]) => k + '=' + v)
  const body = [...lines, ...inputs.map((name) => name + '='), ''].join('\n')
  writeFileSync(file, body, { mode: 0o600, flag: 'wx' })
  const routes = Object.entries(targets).map(([service, [port, key]]) => ({
    service,
    port,
    origin: settings[key],
  }))
  const message = [
    'Created ' + file,
    'Keep it private. Enter these fields before launch: ' + (inputs.join(', ') || 'none'),
    'Coolify Docker Compose file: /' + compose,
    ...routes.map((r) => r.service + ' → ' + r.origin + ' (internal port ' + r.port + ')'),
    'Follow setup/README.md before enabling public access.',
  ].join('\n')
  return { event: 'prepared', file, inputs, compose, routes, message }
}
let result
try {
  result = prepare()
} catch (e) {
  process.exitCode = 1
  result = {
    event: 'error',
    message:
      e.code === 'EEXIST'
        ? 'Settings already exist. Reuse the original private file. No changes made.'
        : e.code
          ? 'Could not access private settings. Check your home directory.'
          : e.message,
  }
}
console.log(process.argv.includes('--json') ? JSON.stringify(result) : result.message)
