import { launch, url, envFile, secret } from './setup/runner.mjs'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
const python =
  ['python3', 'python3.14', 'python3.13', 'python3.12'].find(
    (bin) =>
      spawnSync(bin, ['-c', 'import sys;sys.exit(sys.version_info < (3,12))'], { stdio: 'ignore' })
        .status === 0,
  ) ?? 'python3.12'

launch({
  id: 'marketing',
  marker: '.installation-required',
  guard: ['outputs/gathered-type-source', 'outputs/gathered-type-source.zip'],
  ports: { web: 2368, mail: 8025 },
  options: ['name'],
  compose: ['-f', 'compose.yaml'],
  up: ['--build'],
  configure({ web, mail }, { name = 'Sample Press' }) {
    envFile(
      '.env',
      {
        BRAND_NAME: name,
        LOCAL_PORT: web,
        PUBLIC_ORIGIN: url(web),
        MAIL_PORT: mail,
        GHOST_DB_PASSWORD: secret(),
        GHOST_DB_ROOT_PASSWORD: secret(),
        GHOST_CONNECTOR_KEY: secret(),
      },
      '.env.example',
    )
  },
  async prepare({ run, compose }) {
    const output = '.gt-local/source.tar'
    await run(
      'Reading Source from the running Ghost image',
      [
        ...compose,
        'exec',
        '-T',
        'ghost',
        'tar',
        '-C',
        '/var/lib/ghost/current/content/themes/source',
        '-cf',
        '-',
        '.',
      ],
      { output },
    )
    await run('Building the landing theme', [python, 'page-studio/build-theme.py'], {
      extra: { SOURCE_THEME_ARCHIVE: resolve(output) },
    })
    if (!existsSync('outputs/gathered-type-source.zip')) throw Error('No theme archive')
  },
  tools: [python],
  checks: ({ web, mail }) => [
    ['Contacts', web, '/_gathered-type/healthz'],
    ['Website', web, '/'],
    ['Admin', web, '/admin/'],
    ['Mail health', mail, '/api/v1/messages'],
    ['Local mail', mail, '/'],
  ],
  next: 'Create the Ghost owner in Admin. Upload outputs/gathered-type-source.zip in Design & branding and activate it. Mail stays in Mailpit.',
})
