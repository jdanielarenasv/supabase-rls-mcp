import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { bypassesRls, classifyKey } from './keys.js'

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
export const identifier = z.string().regex(NAME, 'must be a plain table or column name')

const tableSchema = z.object({
  description: z.string().optional(),
  /** Column name to a short description or type. When present, only these columns can be read or filtered. */
  columns: z.record(z.string(), z.string()).optional(),
  allow: z.array(z.enum(['read', 'insert', 'update'])).default(['read']),
})

export const fileSchema = z.object({
  maxRows: z.number().int().min(1).max(1000).default(100),
  tables: z
    .record(z.string(), tableSchema)
    .refine((t) => Object.keys(t).length > 0, 'list at least one table')
    .superRefine((tables, ctx) => {
      const bad = (name: string) => !NAME.test(name)
      for (const [table, t] of Object.entries(tables)) {
        if (bad(table)) ctx.addIssue({ code: 'custom', path: [table], message: `"${table}" must be a plain table name (letters, digits, _)` })
        for (const col of Object.keys(t.columns ?? {})) {
          if (bad(col)) ctx.addIssue({ code: 'custom', path: [table, 'columns', col], message: `"${col}" must be a plain column name (letters, digits, _)` })
        }
      }
    }),
})

export type TableConfig = z.infer<typeof tableSchema>
export type ServerConfig = z.infer<typeof fileSchema>

export function parseConfigFile(json: string, source = 'config'): ServerConfig {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch (e) {
    throw new Error(`${source} is not valid JSON: ${(e as Error).message}`)
  }
  const result = fileSchema.safeParse(raw)
  if (!result.success) throw new Error(`${source} is invalid:\n${z.prettifyError(result.error)}`)
  return result.data
}

export function loadConfigFile(path: string): ServerConfig {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    throw new Error(`Config file not found: ${path}. Create one with "npx github:jdanielarenasv/supabase-rls-mcp init".`)
  }
  return parseConfigFile(text, path)
}

const envSchema = z
  .object({
    SUPABASE_URL: z.url({ error: 'must be your project URL, like https://abc.supabase.co' }),
    SUPABASE_KEY: z.string({ error: 'is required (publishable or anon key)' }).min(1, 'is required (publishable or anon key)'),
    SUPABASE_EMAIL: z.string().optional(),
    SUPABASE_PASSWORD: z.string().optional(),
    MCP_CONFIG: z.string().default('supabase-mcp.json'),
    AUDIT_LOG: z.string().optional(),
  })
  .refine((e) => Boolean(e.SUPABASE_EMAIL) === Boolean(e.SUPABASE_PASSWORD), {
    message: 'Set both SUPABASE_EMAIL and SUPABASE_PASSWORD to act as a user, or neither to act as anon',
    path: ['SUPABASE_PASSWORD'],
  })
  .refine((e) => !bypassesRls(classifyKey(e.SUPABASE_KEY)), {
    message:
      'this is a secret or service_role key, which bypasses Row Level Security. Use the publishable (or anon) key: this server exists so RLS decides what the AI can see.',
    path: ['SUPABASE_KEY'],
  })

export type Env = z.infer<typeof envSchema>

export function loadEnv(env: Record<string, string | undefined> = process.env): Env {
  const clean = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v?.trim() || undefined]))
  const result = envSchema.safeParse(clean)
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.') || 'env'}: ${i.message}`)
    throw new Error(`Invalid environment:\n${lines.join('\n')}`)
  }
  return result.data
}
