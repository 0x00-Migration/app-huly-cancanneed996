// 拉起 Huly 的 JS 服务。顺序：
//   account / transactor（并行）→ fulltext → workspace → collaborator / stats → front。
// 全部用随包的 Node 22 运行（Huly 的 bundle 与原生模块是给 Node 编的，Bun 只跑应用后端）。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { freePort, logDir, start, waitHttp, waitPort, type Child } from './process'
import { DATA, LOGS, NODE_BIN, runtime } from './paths'
import { say } from './state'
import type { ServiceConfig } from './config'
import { publicOrigin } from './config'
import { startHulyPulse } from './services'

const VERSION = '0.7.437'

export type HulyServices = {
  account: Child
  transactor: Child
  fulltext: Child
  workspace: Child
  collaborator: Child
  front: Child
  stats?: Child
  pulse?: Child
  ports: Record<string, number>
}

export function criticalServices (services: HulyServices): Child[] {
  return [services.account, services.transactor, services.fulltext, services.workspace, services.collaborator, services.front]
}

export async function startHulyServices (
  config: ServiceConfig,
  infra: { pgPort: number; minioPort: number },
  selfPort: number,
  cancelled?: () => boolean
): Promise<HulyServices> {
  const check = (): void => {
    if (cancelled?.() === true) throw new Error('启动已被取消')
  }
  const publicUrl = publicOrigin()
  const wsPublic = publicUrl.replace(/^http/, 'ws')
  const dbUrl = `postgres://postgres@127.0.0.1:${infra.pgPort}/postgres`
  // endpoint 必须是裸主机名：MinIO SDK 会自己按 useSSL/port 拼 URL。
  const storage = `minio|127.0.0.1:${infra.minioPort}?accessKey=${config.minioUser}&secretKey=${config.minioPassword}&useSSL=false`
  const queue = config.redpanda

  const [accountPort, transactorPort, fulltextPort, collaboratorPort, statsPort, frontPort] = await Promise.all([
    freePort(),
    freePort(),
    freePort(),
    freePort(),
    freePort(),
    freePort()
  ])
  const accountsInternal = `http://127.0.0.1:${accountPort}`
  const fulltextUrl = `http://127.0.0.1:${fulltextPort}`
  const statsUrl = `http://127.0.0.1:${statsPort}`
  const transactorUrl = `ws://127.0.0.1:${transactorPort};${wsPublic}/_transactor`
  const rekoniUrl = `http://127.0.0.1:${selfPort}/__rekoni`
  const ports: Record<string, number> = {
    account: accountPort,
    transactor: transactorPort,
    fulltext: fulltextPort,
    collaborator: collaboratorPort,
    stats: statsPort,
    front: frontPort
  }

  const logs = logDir(LOGS)
  const logFile = (name: string) => join(logs, `${name}.log`)
  const dir = (name: string) => runtime('services', name)

  // hulypulse 可关：HULY_PULSE=0 或设置里关掉时，前端不接 PULSE_URL。
  let pulse: Child | undefined
  if (config.pulse) {
    try {
      const started = await startHulyPulse(config)
      pulse = started.child
      ports.pulse = started.port
    } catch (error) {
      say(`hulypulse 没起来（不影响核心功能）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const pulseUrl = pulse !== undefined ? `${wsPublic}/_pulse` : ''

  const common = {
    SERVER_SECRET: config.serverSecret,
    DB_URL: dbUrl,
    STORAGE_CONFIG: storage,
    QUEUE_CONFIG: queue
  }

  check()
  const account = start('account', NODE_BIN, ['bundle.js'], {
    cwd: dir('account'),
    logFile: logFile('account'),
    env: {
      ...common,
      ACCOUNT_PORT: String(accountPort),
      TRANSACTOR_URL: transactorUrl,
      FRONT_URL: publicUrl,
      ACCOUNTS_URL: `${publicUrl}/_accounts`,
      STATS_URL: statsUrl,
      MODEL_ENABLED: '*',
      MAIL_URL: '',
      LAST_NAME_FIRST: 'true',
      PRODUCT_NAME: 'Huly',
      LANGUAGE: 'en'
    },
    onLine: (line) => say(line)
  })
  await waitServicePort('account', account, accountPort, 300_000)

  check()
  const transactor = start('transactor', NODE_BIN, ['bundle.js'], {
    cwd: dir('transactor'),
    logFile: logFile('transactor'),
    env: {
      ...common,
      SERVER_PORT: String(transactorPort),
      FRONT_URL: publicUrl,
      ACCOUNTS_URL: accountsInternal,
      FULLTEXT_URL: fulltextUrl,
      STATS_URL: statsUrl,
      FILES_URL: `${publicUrl}/files/:workspace/:filename?file=:blobId&workspace=:workspace`,
      LAST_NAME_FIRST: 'true',
      COMMUNICATION_API_ENABLED: 'false',
      MAIL_URL: ''
    },
    onLine: (line) => say(line)
  })
  await waitServicePort('transactor', transactor, transactorPort, 300_000)

  check()
  const fulltext = start('fulltext', NODE_BIN, ['--expose-gc', 'bundle.js'], {
    cwd: dir('fulltext'),
    logFile: logFile('fulltext'),
    env: {
      ...common,
      PORT: String(fulltextPort),
      FULLTEXT_DB_URL: config.elastic,
      ELASTIC_INDEX_NAME: 'huly_storage_index',
      REKONI_URL: rekoniUrl,
      ACCOUNTS_URL: accountsInternal,
      STATS_URL: statsUrl
    },
    onLine: (line) => say(line)
  })
  await waitServicePort('fulltext', fulltext, fulltextPort, 300_000)

  const initRepoDir = existsSync(join(dir('workspace'), 'init-scripts'))
    ? join(dir('workspace'), 'init-scripts')
    : join(DATA, 'no-init-scripts')
  check()
  const workspace = start('workspace', NODE_BIN, ['bundle.js'], {
    cwd: dir('workspace'),
    logFile: logFile('workspace'),
    env: {
      ...common,
      TRANSACTOR_URL: transactorUrl,
      ACCOUNTS_URL: accountsInternal,
      ACCOUNTS_DB_URL: dbUrl,
      FULLTEXT_URL: fulltextUrl,
      STATS_URL: statsUrl,
      MODEL_ENABLED: '*',
      INIT_REPO_DIR: initRepoDir
    },
    onLine: (line) => say(line)
  })
  await ensureAlive('workspace', workspace)

  check()
  const collaborator = start('collaborator', NODE_BIN, ['bundle.js'], {
    cwd: dir('collaborator'),
    logFile: logFile('collaborator'),
    env: {
      COLLABORATOR_PORT: String(collaboratorPort),
      SERVER_SECRET: config.serverSecret,
      SECRET: config.serverSecret,
      ACCOUNTS_URL: accountsInternal,
      STATS_URL: statsUrl,
      STORAGE_CONFIG: storage
    },
    onLine: (line) => say(line)
  })
  await waitServicePort('collaborator', collaborator, collaboratorPort, 180_000)

  let stats: Child | undefined
  try {
    check()
    stats = start('stats', NODE_BIN, ['bundle.js'], {
      cwd: dir('stats'),
      logFile: logFile('stats'),
      env: { PORT: String(statsPort), SERVER_SECRET: config.serverSecret },
      onLine: (line) => say(line)
    })
    await waitPort(statsPort, 60_000)
  } catch (error) {
    say(`stats 没起来（不影响核心功能）：${error instanceof Error ? error.message : String(error)}`)
    stats = undefined
  }

  check()
  const front = start('front', NODE_BIN, ['bundle.js'], {
    cwd: dir('front'),
    logFile: logFile('front'),
    env: {
      SERVER_PORT: String(frontPort),
      SERVER_SECRET: config.serverSecret,
      ACCOUNTS_URL: `${publicUrl}/_accounts`,
      ACCOUNTS_URL_INTERNAL: accountsInternal,
      REKONI_URL: rekoniUrl,
      GMAIL_URL: `${publicUrl}/__unavailable`,
      CALENDAR_URL: `${publicUrl}/__unavailable`,
      TELEGRAM_URL: `${publicUrl}/__unavailable`,
      STATS_URL: `${publicUrl}/_stats`,
      UPLOAD_URL: '/files',
      ELASTIC_URL: config.elastic,
      COLLABORATOR_URL: `${wsPublic}/_collaborator`,
      STORAGE_CONFIG: storage,
      TITLE: 'Huly',
      DEFAULT_LANGUAGE: 'en',
      LAST_NAME_FIRST: 'true',
      DISABLED_FEATURES: 'auto-translate,mailboxes',
      MAIL_URL: '',
      MODEL_VERSION: VERSION,
      VERSION,
      PULSE_URL: pulseUrl,
      COMMUNICATION_API_ENABLED: 'false',
      TRANSACTOR_OVERRIDE: `${wsPublic}/_transactor`
    },
    onLine: (line) => say(line)
  })
  await waitHttp(`http://127.0.0.1:${frontPort}/config.json`, {
    timeoutMs: 180_000,
    accept: async (res) => {
      if (!res.ok) return false
      try {
        const config = (await res.json()) as Record<string, unknown>
        return typeof config.ACCOUNTS_URL === 'string'
      } catch {
        return false
      }
    }
  })
  say('front 已启动')

  return { account, transactor, fulltext, workspace, collaborator, front, stats, pulse, ports }
}

async function waitServicePort (name: string, child: Child, port: number, timeoutMs: number): Promise<void> {
  await Promise.race([
    waitPort(port, timeoutMs),
    child.exited.then((code) => {
      throw new Error(`${name} 启动后退出（${code}），见日志 ${child.logFile}`)
    })
  ])
  say(`${name} 已启动（127.0.0.1:${port}）`)
}

async function ensureAlive (name: string, child: Child): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 2500))
  if (child.proc.exitCode !== null) {
    throw new Error(`${name} 启动后退出（${child.proc.exitCode}），见日志 ${child.logFile}`)
  }
  say(`${name} 已启动`)
}
