export type Cache = { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h'; recacheTokens?: number }

/**
 * What the row draws from: the engine's figures (`$.session.usage()`) and the
 * clock reading they were taken at. Self-contained: a contract may not import.
 */
export type Snap = {
  now: number
  /** Null before the conversation's first response. */
  cache: Cache | null
  context: { tokens?: number; percent?: number }
  limits: { kind: string; percentUsed: number; resetsAt?: string }[]
  /** The cache is from the last time this session was open. */
  isRecalled: boolean
  /** The engine's causes of the latest miss, as last read: they stay after the miss. */
  causes?: string[]
  /** A miss the row did not foretell, until the next turn starts. */
  miss?: { causes: string[]; tokens: number }
}

declare module 'claude-code' {
  interface PluginState {
    'cache-timer': { snap: Snap | null; armed: boolean; compacting: boolean }
  }
}
