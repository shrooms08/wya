/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Wya server base URL, e.g. https://wya.example.com (no trailing slash). */
  readonly VITE_API_BASE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
