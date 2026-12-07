// 随包的服务：PostgreSQL、MinIO、hulykvs、hulypulse。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  freePort,
  logDir,
  runCapture,
  start,
  waitHttp,
  waitPort,
  type Child
} from './process'
import { DATA, LOGS, PG_BIN, PG_LIB, RUN, runtime } from './paths'
import { ensureDir } from '../util'
import { say } from './state'
import type { ServiceConfig } from './config'

export type Started<T> = T & { child: Child }

export function startPostgres (): Promise<Started<{ port: number }>> {
  return startPostgresInner()
}

async function startPostgresInner (): Promise<Started<{ port: number }>> {
  const pgData = join(DATA, 'pgdata')
  const sockDir = join(RUN, 'pg')
  ensureDir(pgData)
  ensureDir(sockDir)
  ensureDir(LOG_DIR())
  const env = {
    LD_LIBRARY_PATH: PG_LIB,
    LC_ALL: 'C',
    LANG: 'C',
    PGDATA: pgData
  }

  if (!existsSync(join(pgData, 'PG_VERSION'))) {
    say('首次启动：初始化 PostgreSQL 数据目录（initdb）…')
    const init = await runCapture(join(PG_BIN, 'initdb'), [
      '-D',
      pgData,
      '-U',
      'postgres',
      '-A',
      'trust',
      '--encoding=UTF8',
      '--locale=C'
    ], { env })
    if (init.code !== 0) {
      throw new Error(`initdb 失败：\n${init.out.slice(-2000)}`)
    }
    say('PostgreSQL 数据目录初始化完成')
  }

  const port = await freePort()
  const child = start('postgres', join(PG_BIN, 'postgres'), [
    '-D',
    pgData,
    '-h',
    '127.0.0.1',
    '-p',
    String(port),
    '-k',
    sockDir,
    '-c',
    'max_connections=300',
    '-c',
    'shared_buffers=256MB'
  ], {
    cwd: pgData,
    env,
    logFile: LOG_FILE('postgres')
  })
  const ready = child.waitFor(/database system is ready to accept connections/, 120_000)
  const exited = child.exited.then((code) => {
    throw new Error(`PostgreSQL 提前退出（${code}），见日志 ${child.logFile}`)
  })
  await Promise.race([ready, exited])
  say(`PostgreSQL 已启动（127.0.0.1:${port}）`)
  return { port, child }
}

export async function startMinio (config: ServiceConfig): Promise<Started<{ port: number }>> {
  const dir = join(DATA, 'minio')
  ensureDir(dir)
  ensureDir(LOG_DIR())
  const port = await freePort()
  const consolePort = await freePort()
  const child = start('minio', runtime('minio', 'minio'), [
    'server',
    dir,
    '--address',
    `127.0.0.1:${port}`,
    '--console-address',
    `127.0.0.1:${consolePort}`
  ], {
    cwd: dir,
    env: {
      MINIO_ROOT_USER: config.minioUser,
      MINIO_ROOT_PASSWORD: config.minioPassword,
      MINIO_BROWSER: 'off'
    },
    logFile: LOG_FILE('minio')
  })
  await Promise.race([
    waitHttp(`http://127.0.0.1:${port}/minio/health/live`, { timeoutMs: 60_000, accept: (r) => r.ok }),
    child.exited.then((code) => {
      throw new Error(`MinIO 提前退出（${code}），见日志 ${child.logFile}`)
    })
  ])
  say(`MinIO 已启动（127.0.0.1:${port}）`)
  return { port, child }
}

export function startHulyKvs (config: ServiceConfig, pgPort: number): Promise<Started<{ port: number }>> {
  return startHulyKvsInner(config, pgPort)
}

async function startHulyKvsInner (config: ServiceConfig, pgPort: number): Promise<Started<{ port: number }>> {
  ensureDir(LOG_DIR())
  ensureDir(join(DATA, 'hulykvs'))
  const port = await freePort()
  const child = start('hulykvs', runtime('rust', 'hulykvs', 'hulykvs'), [], {
    cwd: join(DATA, 'hulykvs'),
    env: {
      HULY_DB_CONNECTION: `postgres://postgres@127.0.0.1:${pgPort}/postgres?sslmode=disable`,
      HULY_DB_SCHEME: 'hulykvs',
      HULY_TOKEN_SECRET: config.serverSecret,
      HULY_BIND_HOST: '127.0.0.1',
      HULY_BIND_PORT: String(port),
      HULY_LOG: 'info'
    },
    logFile: LOG_FILE('hulykvs')
  })
  await Promise.race([
    waitHttp(`http://127.0.0.1:${port}/status`, { timeoutMs: 60_000, accept: (r) => r.ok }),
    child.exited.then((code) => {
      throw new Error(`hulykvs 提前退出（${code}），见日志 ${child.logFile}`)
    })
  ])
  say(`hulykvs 已启动（127.0.0.1:${port}）`)
  return { port, child }
}

export async function startHulyPulse (config: ServiceConfig): Promise<Started<{ port: number }>> {
  ensureDir(LOG_DIR())
  ensureDir(join(DATA, 'hulypulse'))
  const port = await freePort()
  const child = start('hulypulse', runtime('rust', 'hulypulse', 'hulypulse'), [], {
    cwd: join(DATA, 'hulypulse'),
    env: {
      HULY_BIND_HOST: '127.0.0.1',
      HULY_BIND_PORT: String(port),
      HULY_LOG: 'info',
      HULY_TOKEN_SECRET: config.serverSecret,
      HULY_HEARTBEAT_TIMEOUT: '60',
      HULY_BACKEND: 'memory'
    },
    logFile: LOG_FILE('hulypulse')
  })
  await Promise.race([
    waitPort(port, 30_000),
    child.exited.then((code) => {
      throw new Error(`hulypulse 提前退出（${code}）`)
    })
  ])
  say(`hulypulse 已启动（127.0.0.1:${port}）`)
  return { port, child }
}

// ---------------------------------------------------------------- 打印

function LOG_DIR (): string {
  return logDir(LOGS)
}
function LOG_FILE (name: string): string {
  return join(LOG_DIR(), `${name}.log`)
}
