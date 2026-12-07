// 应用自己的配置（数据目录里的 config.json）：
//   - 首次启动生成的密钥（Huly 的 SERVER_SECRET、MinIO 账号、hulykvs 的 token 密钥）；
//   - 现场服务的地址（Redpanda / Elasticsearch），可以在 /__settings 里改；
// 环境变量可以覆盖地址，方便迁移或测试。
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { data, DATA } from './paths'
import { ensureDir } from '../util'

export type ServiceConfig = {
  serverSecret: string
  minioUser: string
  minioPassword: string
  redpanda: string
  elastic: string
  pulse: boolean
}

function defaults (): ServiceConfig {
  return {
    serverSecret: randomBytes(32).toString('hex'),
    minioUser: 'huly',
    minioPassword: randomBytes(18).toString('hex'),
    redpanda: '127.0.0.1:9092',
    elastic: 'http://127.0.0.1:9200',
    pulse: true
  }
}

function applyEnv (config: ServiceConfig): ServiceConfig {
  const out = { ...config }
  if (process.env.HULY_REDPANDA_BROKERS) out.redpanda = process.env.HULY_REDPANDA_BROKERS.trim()
  if (process.env.HULY_ELASTIC_URL) out.elastic = process.env.HULY_ELASTIC_URL.trim()
  if (process.env.HULY_PULSE !== undefined) out.pulse = !['0', 'false', 'no'].includes(process.env.HULY_PULSE)
  return out
}

const file = () => data('config.json')

export function loadConfig (): ServiceConfig {
  let stored: Partial<ServiceConfig> = {}
  if (existsSync(file())) {
    try {
      stored = JSON.parse(readFileSync(file(), 'utf8'))
    } catch {
      stored = {}
    }
  }
  const config = applyEnv({ ...defaults(), ...stored })
  writeConfig(config)
  return config
}

export function writeConfig (config: ServiceConfig): void {
  ensureDir(DATA)
  writeFileSync(file(), JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
  try {
    chmodSync(file(), 0o600)
  } catch {
    /* Windows 上忽略 */
  }
}

export function updateSettings (patch: { redpanda?: string; elastic?: string; pulse?: string }): ServiceConfig {
  const current = loadConfig()
  const next: ServiceConfig = { ...current }
  if (patch.redpanda !== undefined && patch.redpanda !== '') next.redpanda = patch.redpanda.trim()
  if (patch.elastic !== undefined && patch.elastic !== '') next.elastic = patch.elastic.trim()
  if (patch.pulse !== undefined) next.pulse = ['1', 'true', 'on', 'yes'].includes(patch.pulse)
  if (!validBrokers(next.redpanda)) throw new Error('Redpanda 地址要写成 host:port[,host:port]')
  if (!validElasticUrl(next.elastic)) throw new Error('Elasticsearch 地址要写成 http(s)://host:port')
  writeConfig(next)
  return next
}

export function validBrokers (value: string): boolean {
  return /^[A-Za-z0-9_.-]+:\d{2,5}(,[A-Za-z0-9_.-]+:\d{2,5})*$/.test(value.trim())
}

export function validElasticUrl (value: string): boolean {
  try {
    const url = new URL(value.trim())
    return ['http:', 'https:'].includes(url.protocol)
  } catch {
    return false
  }
}

/** 页面上使用的对外 origin（acde.local 是 Dopame 页面的固定 origin）。 */
export function publicOrigin (): string {
  const raw = process.env.HULY_PUBLIC_ORIGIN ?? 'http://acde.local'
  return raw.replace(/\/+$/, '')
}
