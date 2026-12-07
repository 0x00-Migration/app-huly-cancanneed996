// 打包后后端在 <包>/backend/src/server.js，随包运行时在 <包>/backend/runtime/。
// 所以路径一律相对后端文件本身，不用 process.cwd()：后端的工作目录是应用数据目录。
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

// 打包后是 <包>/backend/src/server.js + <包>/backend/runtime；
// 用源码直接跑时是 <项目>/src/lib + <项目>/runtime。按 node 可执行文件是否存在挑一个。
const runtimeCandidates = [
  join(HERE, '..', 'runtime'),
  join(HERE, '..', '..', 'runtime'),
  join(process.cwd(), 'runtime')
]
export const RUNTIME = runtimeCandidates.find((dir) => existsSync(join(dir, 'node', 'bin', 'node'))) ?? runtimeCandidates[0]
export const DATA = process.env.ACDE_APP_DATA || join(process.cwd(), 'app-data')
export const LOGS = join(DATA, 'logs')
export const RUN = join(DATA, 'run')

export const runtime = (...parts: string[]) => join(RUNTIME, ...parts)
export const data = (...parts: string[]) => join(DATA, ...parts)
export const logs = (...parts: string[]) => join(LOGS, ...parts)
export const run = (...parts: string[]) => join(RUN, ...parts)

export const NODE_BIN = runtime('node', 'bin', 'node')
export const PG_BIN = runtime('pg', 'bin')
export const PG_LIB = runtime('pg', 'lib')
