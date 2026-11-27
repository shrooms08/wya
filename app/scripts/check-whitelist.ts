/*
 * Keeps app.json's network whitelist in step with the API base the build uses.
 * Reads VITE_API_BASE from the environment or app/.env.production (like a production
 * Vite build) and fails if its origin is not whitelisted. Run by `npm run pack`.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT = 'http://localhost:8787'

function fromEnvFile(file: string): string | undefined {
  try {
    const line = readFileSync(join(root, file), 'utf8')
      .split('\n')
      .find((l) => /^\s*VITE_API_BASE\s*=/.test(l))
    return line?.split('=').slice(1).join('=').trim().replace(/^["']|["']$/g, '') || undefined
  } catch {
    return undefined
  }
}

const base = process.env.VITE_API_BASE?.trim() || fromEnvFile('.env.production.local') || fromEnvFile('.env.production') || DEFAULT
let origin: string
try {
  origin = new URL(base).origin
} catch {
  console.error(`check-whitelist: VITE_API_BASE is not a valid URL: ${base}`)
  process.exit(1)
}
const manifest = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')) as {
  permissions: { name: string; whitelist?: string[] }[]
}
const whitelist = manifest.permissions.find((p) => p.name === 'network')?.whitelist ?? []
if (!whitelist.includes(origin)) {
  console.error(`check-whitelist: ${origin} (API base) is missing from app.json network whitelist: ${JSON.stringify(whitelist)}`)
  process.exit(1)
}
if (origin === new URL(DEFAULT).origin) {
  console.warn('check-whitelist: WARNING the package talks to http://localhost:8787 (development). Set VITE_API_BASE in app/.env.production for a real build (Phase 5B).')
} else {
  console.log(`check-whitelist: ok, ${origin} is whitelisted`)
}
