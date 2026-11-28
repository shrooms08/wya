import type { EvenAppBridge } from '@evenrealities/even_hub_sdk'
import { createSession, deleteSession, rotateLink, unpairFriend, type CreatedSession } from './api'

/*
 * The wearer's session: { code, link, wearerKey }. The wearer key is the only secret; it is
 * kept on this phone only, in the Even app's storage (SDK setLocalStorage/getLocalStorage)
 * when available, otherwise the WebView's localStorage.
 */

export type StoredSession = CreatedSession

/** Storage key before sessions were kept per server (Phase 5A, always the local server). */
export const LEGACY_SESSION_KEY = 'wya.session'

/**
 * One stored session per server, so a local session and a live session never overwrite
 * each other or get sent to the wrong server.
 */
export function sessionKey(apiBase: string): string {
  let origin = apiBase
  try {
    origin = new URL(apiBase).origin
  } catch {
    // keep as given
  }
  return `wya.session@${origin}`
}

/** "local" for localhost / LAN development servers, otherwise "live". */
export function serverKind(apiBase: string): 'local' | 'live' {
  try {
    const { hostname } = new URL(apiBase)
    return /^(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(hostname) ? 'local' : 'live'
  } catch {
    return 'live'
  }
}

/** Minimal async key-value storage. */
export interface KeyValueStore {
  readonly kind: 'sdk' | 'localStorage' | 'memory'
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

/** The Even app's storage via the SDK bridge (sandboxed per app). */
export function sdkStore(bridge: EvenAppBridge): KeyValueStore {
  return {
    kind: 'sdk',
    get: async (k) => (await bridge.getLocalStorage(k)) || null,
    set: async (k, v) => {
      if (!(await bridge.setLocalStorage(k, v))) throw new Error('storage write failed')
    },
    remove: async (k) => {
      await bridge.setLocalStorage(k, '')
    },
  }
}

/** The WebView's localStorage, with every access guarded. */
export function webStore(): KeyValueStore {
  return {
    kind: 'localStorage',
    get: async (k) => {
      try {
        return localStorage.getItem(k)
      } catch {
        return null
      }
    },
    set: async (k, v) => {
      localStorage.setItem(k, v) // throws if storage is unavailable: the caller reports it
    },
    remove: async (k) => {
      try {
        localStorage.removeItem(k)
      } catch {
        // ignore
      }
    },
  }
}

export function memoryStore(): KeyValueStore {
  const m = new Map<string, string>()
  return {
    kind: 'memory',
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => void m.set(k, v),
    remove: async (k) => void m.delete(k),
  }
}

function isSession(v: unknown): v is StoredSession {
  const s = v as Partial<StoredSession> | null
  return !!s && typeof s.code === 'string' && typeof s.link === 'string' && typeof s.wearerKey === 'string' && s.wearerKey.length >= 32
}

/** Name rule shared with the server: 1-20 characters after trimming. */
export function validName(input: string): string | null {
  const name = input.replace(/\s+/g, ' ').trim()
  return name.length >= 1 && [...name].length <= 20 ? name : null
}

export interface SessionApi {
  create: (name: string) => Promise<CreatedSession>
  unpair: (key: string) => Promise<void>
  rotate: (key: string) => Promise<{ code: string; link: string }>
  remove: (key: string) => Promise<void>
}

export const serverApi = (apiBase?: string): SessionApi => ({
  create: (name) => createSession(name, apiBase),
  unpair: (key) => unpairFriend(key, apiBase),
  rotate: (key) => rotateLink(key, apiBase),
  remove: (key) => deleteSession(key, apiBase),
})

export type Result = { ok: true } | { ok: false; message: string }
const failure = (err: unknown, fallback: string): Result => ({
  ok: false,
  message: err instanceof Error && err.message && err.name === 'ApiError' ? err.message : fallback,
})

/**
 * Onboarding and link management. `session` is null until the wearer creates a link
 * (onboarding), and becomes null again on "Start over" or when the server answers 401.
 */
export interface SessionOptions {
  /** Storage key for this server's session (see sessionKey). */
  key?: string
  /** Adopt a session saved under the old shared key (only for the server it belonged to). */
  adoptLegacy?: boolean
}

export class SessionController {
  session: StoredSession | null = null
  private readonly store: KeyValueStore
  private readonly api: SessionApi
  private readonly onChange: () => void
  private readonly key: string
  private readonly adoptLegacy: boolean

  constructor(store: KeyValueStore, api: SessionApi, onChange: () => void = () => {}, options: SessionOptions = {}) {
    this.store = store
    this.api = api
    this.onChange = onChange
    this.key = options.key ?? LEGACY_SESSION_KEY
    this.adoptLegacy = options.adoptLegacy ?? false
  }

  get storageKind(): KeyValueStore['kind'] {
    return this.store.kind
  }

  /** Load the stored session (if any). Corrupt data counts as none. */
  async init(): Promise<void> {
    try {
      let raw = await this.store.get(this.key)
      if (!raw && this.adoptLegacy && this.key !== LEGACY_SESSION_KEY) {
        // One-time move of a Phase 5A session (always made against the local server).
        raw = await this.store.get(LEGACY_SESSION_KEY)
        if (raw) {
          await this.store.set(this.key, raw)
          await this.store.remove(LEGACY_SESSION_KEY)
        }
      }
      const parsed: unknown = JSON.parse(raw ?? 'null')
      this.session = isSession(parsed) ? parsed : null
    } catch {
      this.session = null
    }
    this.onChange()
  }

  private async save(s: StoredSession | null): Promise<void> {
    this.session = s
    if (s) await this.store.set(this.key, JSON.stringify(s))
    else await this.store.remove(this.key)
    this.onChange()
  }

  /** "Create my link". */
  async create(nameInput: string): Promise<Result> {
    const name = validName(nameInput)
    if (!name) return { ok: false, message: 'Enter your name (1 to 20 characters).' }
    try {
      await this.save(await this.api.create(name))
      return { ok: true }
    } catch (err) {
      return failure(err, 'Could not reach the Wya server. Try again.')
    }
  }

  /** The server says this key is unknown: forget the session and return to onboarding. */
  async unauthorized(): Promise<void> {
    await this.save(null)
  }

  /** Keep the stored link in step with the server (e.g. after "New link" on another device). */
  async sync(code: string | undefined, link: string | undefined): Promise<void> {
    const s = this.session
    if (s && code && link && (code !== s.code || link !== s.link)) await this.save({ ...s, code, link })
  }

  async unpair(): Promise<Result> {
    return this.withKey(async (key) => {
      await this.api.unpair(key)
    })
  }

  async newLink(): Promise<Result> {
    return this.withKey(async (key) => {
      const { code, link } = await this.api.rotate(key)
      if (this.session) await this.save({ ...this.session, code, link })
    })
  }

  /** "Start over": delete on the server (if it still exists) and forget locally. */
  async startOver(): Promise<Result> {
    const s = this.session
    if (s) {
      try {
        await this.api.remove(s.wearerKey)
      } catch (err) {
        if ((err as Error)?.name !== 'UnauthorizedError') return failure(err, 'Could not reach the Wya server. Try again.')
      }
    }
    await this.save(null)
    return { ok: true }
  }

  private async withKey(fn: (key: string) => Promise<void>): Promise<Result> {
    const s = this.session
    if (!s) return { ok: false, message: 'No link yet.' }
    try {
      await fn(s.wearerKey)
      return { ok: true }
    } catch (err) {
      if ((err as Error)?.name === 'UnauthorizedError') {
        await this.unauthorized()
        return { ok: false, message: 'This link no longer exists. Create a new one.' }
      }
      return failure(err, 'Could not reach the Wya server. Try again.')
    }
  }
}
