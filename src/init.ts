import type { ServerConfig } from './config.js'
import { classifyKey } from './keys.js'

interface OpenApiSpec {
  definitions?: Record<string, { description?: string; properties?: Record<string, { type?: string; format?: string; description?: string }> }>
}

/** Turns the PostgREST OpenAPI spec into a read-only config: every table listed, nothing writable. */
export function configFromOpenApi(spec: OpenApiSpec, only?: string[], maxRows = 100): ServerConfig {
  const tables: ServerConfig['tables'] = {}
  for (const [name, def] of Object.entries(spec.definitions ?? {})) {
    if (only && !only.includes(name)) continue
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue
    const columns: Record<string, string> = {}
    for (const [col, p] of Object.entries(def.properties ?? {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(col)) continue
      // PostgREST puts notes like "<pk/>" and foreign keys in descriptions; keep the type and any human comment.
      const note = (p.description ?? '').replace(/Note:\nThis is a (Primary Key|Foreign Key)[^\n]*\n?/g, '').replace(/<[^>]+>/g, '').trim()
      const pk = p.description?.includes('<pk/>') ? ', primary key' : ''
      columns[col] = `${p.format ?? p.type ?? 'unknown'}${pk}${note ? `: ${note}` : ''}`
    }
    tables[name] = { ...(def.description ? { description: def.description } : {}), columns, allow: ['read'] }
  }
  return { maxRows, tables }
}

/** Fetches the spec once with a secret key. The key is used only here and never stored. */
export async function fetchOpenApi(url: string, secretKey: string, f: typeof fetch = fetch): Promise<OpenApiSpec> {
  const headers: Record<string, string> = { apikey: secretKey, Accept: 'application/openapi+json' }
  if (classifyKey(secretKey) === 'service_role') headers.Authorization = `Bearer ${secretKey}` // legacy JWT keys
  const res = await f(`${url.replace(/\/$/, '')}/rest/v1/`, { headers })
  if (!res.ok) throw new Error(`Could not read the schema (${res.status}): ${(await res.text()).slice(0, 200)}`)
  return (await res.json()) as OpenApiSpec
}
