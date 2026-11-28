/*
 * Prepares `npm run pack`:
 *  1. Reads the production API base (VITE_API_BASE from the environment or .env.production,
 *     exactly what `vite build` used) and refuses localhost or a non-https URL.
 *  2. Checks that its origin is in app.json's network whitelist (app.json also lists the
 *     local development server, http://localhost:8787, for `npm run dev`).
 *  3. Writes build/app.json: the same manifest, but whitelisting ONLY the production
 *     origin, so the packaged app can talk to the live server only.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function fail(message: string): never {
  console.error(`prepare-pack: ${message}`)
  process.exit(1)
}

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

const base = process.env.VITE_API_BASE?.trim() || fromEnvFile('.env.production.local') || fromEnvFile('.env.production')
if (!base) fail('VITE_API_BASE is not set in app/.env.production.')
let url: URL
try {
  url = new URL(base)
} catch {
  fail(`VITE_API_BASE is not a valid URL: ${base}`)
}
if (url.protocol !== 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname)) {
  fail(`the packaged app must use an https production server, not ${url.origin}.`)
}

type Manifest = { permissions: { name: string; whitelist?: string[] }[] } & Record<string, unknown>
const manifest = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')) as Manifest
const network = manifest.permissions.find((p) => p.name === 'network')
if (!network?.whitelist?.includes(url.origin)) {
  fail(`${url.origin} is missing from app.json network whitelist: ${JSON.stringify(network?.whitelist ?? [])}`)
}

const release: Manifest = {
  ...manifest,
  permissions: manifest.permissions.map((p) => (p.name === 'network' ? { ...p, whitelist: [url.origin] } : p)),
}
mkdirSync(join(root, 'build'), { recursive: true })
writeFileSync(join(root, 'build/app.json'), JSON.stringify(release, null, 2) + '\n')
console.log(`prepare-pack: ok. Packaged app talks to ${url.origin} only (build/app.json).`)
