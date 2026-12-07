// 现场安装的两个服务：Redpanda（Kafka API）与 Elasticsearch 7.x。
// 连不上时不让应用崩溃：启动流程停在这里，页面显示安装提示，后台每 5 秒重试一次。
import { connect } from 'node:net'
import { status, progress, type ExternalState } from './state'
import type { ServiceConfig } from './config'
import { sleep } from './process'

function tcpProbe (host: string, port: number, timeoutMs = 2500): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error('连接超时'))
    }, timeoutMs)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve()
    })
    socket.once('error', (err) => {
      clearTimeout(timer)
      socket.destroy()
      reject(err)
    })
  })
}

export async function probeRedpanda (brokers: string): Promise<ExternalState> {
  const first = brokers.split(',')[0].trim()
  const at = first.lastIndexOf(':')
  const host = first.slice(0, at)
  const port = Number(first.slice(at + 1))
  try {
    await tcpProbe(host, port)
    return { ok: true, detail: `Kafka API ${first} 可连接` }
  } catch (error) {
    return {
      ok: false,
      detail: `连不上 Redpanda ${first}：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

export async function probeElastic (url: string): Promise<ExternalState> {
  const base = url.replace(/\/+$/, '')
  try {
    const res = await fetch(`${base}/`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(4000)
    })
    if (!res.ok) return { ok: false, detail: `Elasticsearch 返回 HTTP ${res.status}` }
    const body = (await res.json()) as { version?: { number?: string } }
    const version = body.version?.number ?? '未知'
    if (!version.startsWith('7.')) {
      return {
        ok: false,
        version,
        detail: `检测到 Elasticsearch ${version}；本应用需要 7.x（推荐 7.14.2）`
      }
    }
    return { ok: true, version, detail: `Elasticsearch ${version} 可连接` }
  } catch (error) {
    return {
      ok: false,
      detail: `连不上 Elasticsearch ${base}：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

/**
 * 等现场服务就绪。token 用来让"保存并重启"能立刻打断等待。
 * 返回 true 表示两个都连上了；false 表示被取消。
 */
export async function waitForExternals (
  config: Pick<ServiceConfig, 'redpanda' | 'elastic'>,
  cancelled: () => boolean
): Promise<boolean> {
  let lastKey = ''
  while (!cancelled()) {
    const [redpanda, elastic] = await Promise.all([probeRedpanda(config.redpanda), probeElastic(config.elastic)])
    status.externals.redpanda = redpanda
    status.externals.elastic = elastic
    const key = `${redpanda.ok}/${elastic.ok}/${redpanda.detail}/${elastic.detail}`
    progress(
      redpanda.ok && elastic.ok ? '现场服务就绪' : '等待现场安装的服务',
      key !== lastKey ? `Redpanda：${redpanda.detail}；Elasticsearch：${elastic.detail}` : undefined
    )
    lastKey = key
    if (redpanda.ok && elastic.ok) return true
    await sleep(5000)
  }
  return false
}

export function missingExternals (): string[] {
  const missing: string[] = []
  if (!status.externals.redpanda.ok) missing.push('Redpanda')
  if (!status.externals.elastic.ok) missing.push('Elasticsearch')
  return missing
}
