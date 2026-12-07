import { mkdirSync } from 'node:fs'

export function ensureDir (path: string): string {
  mkdirSync(path, { recursive: true })
  return path
}
