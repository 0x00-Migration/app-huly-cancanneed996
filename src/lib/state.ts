// 运行状态：页面、/__health、actions 都读这一份。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RUNTIME } from './paths'

export type Phase = 'starting' | 'waiting' | 'ready' | 'error'

export type ExternalState = {
  ok: boolean
  detail: string
  version?: string
}

export type Status = {
  phase: Phase
  stage: string
  error: string
  startedAt: string
  readyAt?: string
  ports: Record<string, number>
  externals: {
    redpanda: ExternalState
    elastic: ExternalState
  }
  log: string[]
}

export const status: Status = {
  phase: 'starting',
  stage: '准备中',
  error: '',
  startedAt: new Date().toISOString(),
  ports: {},
  externals: {
    redpanda: { ok: false, detail: '还没检查' },
    elastic: { ok: false, detail: '还没检查' }
  },
  log: []
}

export function say (line: string): void {
  status.log.push(line.trimEnd())
  if (status.log.length > 500) status.log.shift()
  console.log(line)
}

export function progress (stage: string, line?: string): void {
  if (status.phase !== 'ready') status.stage = stage
  if (line) say(line)
}

export function fail (error: unknown, stage?: string): void {
  status.phase = 'error'
  status.error = error instanceof Error ? error.message : String(error)
  if (stage) status.stage = stage
  say(`启动失败：${status.error}`)
}

export function ready (): void {
  status.phase = 'ready'
  status.stage = '运行中'
  status.error = ''
  status.readyAt = new Date().toISOString()
  say('Huly 已就绪')
}

function runtimeManifest (): unknown {
  const file = join(RUNTIME, 'manifest.json')
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function health (): Record<string, unknown> {
  return {
    ok: status.phase === 'ready',
    phase: status.phase,
    state: status.phase,
    stage: status.stage,
    error: status.error,
    startedAt: status.startedAt,
    readyAt: status.readyAt ?? null,
    uptimeSec: Math.round((Date.now() - Date.parse(status.startedAt)) / 1000),
    ports: status.ports,
    externals: status.externals,
    runtime: runtimeManifest(),
    log: status.log.slice(-80)
  }
}
