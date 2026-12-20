export type KeyKind = 'publishable' | 'anon' | 'secret' | 'service_role' | 'unknown'

/** Tells Supabase API keys apart, including legacy JWT keys, without verifying them. */
export function classifyKey(key: string): KeyKind {
  const k = key.trim()
  if (k.startsWith('sb_publishable_')) return 'publishable'
  if (k.startsWith('sb_secret_')) return 'secret'
  const parts = k.split('.')
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { role?: string }
      if (payload.role === 'anon') return 'anon'
      if (payload.role === 'service_role') return 'service_role'
    } catch {
      // not a JWT
    }
  }
  return 'unknown'
}

/** Keys that bypass Row Level Security. This server refuses to run with them. */
export const bypassesRls = (kind: KeyKind) => kind === 'secret' || kind === 'service_role'
