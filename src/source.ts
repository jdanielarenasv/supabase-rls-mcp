import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { applyFilters, type Filter, type FilterBuilder, type SelectQuery } from './query.js'

type PgError = { message: string; code?: string; hint?: string | null }
/** A loose view of the PostgREST builder: its full generic types are too deep for dynamic table names. */
type Builder = FilterBuilder<Builder> &
  PromiseLike<{ data: unknown; error: PgError | null; count: number | null }> & {
    select(columns?: string, opts?: { count?: 'exact'; head?: boolean }): Builder
    order(column: string, opts: { ascending: boolean }): Builder
    limit(n: number): Builder
  }
type Table = { select(columns: string, opts?: { count?: 'exact'; head?: boolean }): Builder; insert(v: object): Builder; update(v: object): Builder }

export interface Identity {
  role: 'anon' | 'authenticated'
  userId?: string
  email?: string
}

/** Everything the MCP tools need from the database. */
export interface DataSource {
  whoami(): Promise<Identity>
  select(q: SelectQuery): Promise<Record<string, unknown>[]>
  count(table: string, filters: Filter[]): Promise<number>
  insert(table: string, values: Record<string, unknown>): Promise<Record<string, unknown>[]>
  update(table: string, filters: Filter[], values: Record<string, unknown>): Promise<Record<string, unknown>[]>
}

export interface SupabaseSourceOptions {
  url: string
  key: string
  email?: string
  password?: string
  fetch?: typeof fetch
}

const fail = (error: PgError | null) => {
  if (!error) return
  const hint = error.code === '42501' ? ' Row Level Security blocked this for the current user.' : error.hint ? ` ${error.hint}` : ''
  throw new Error(`${error.message}${hint}`)
}

/**
 * Talks to Supabase through the Data API with the publishable key and, optionally, a signed-in user.
 * Every request carries that user's JWT, so Postgres applies the same RLS policies as in your app.
 */
export async function createSupabaseSource(opts: SupabaseSourceOptions): Promise<DataSource> {
  const db: SupabaseClient = createClient(opts.url, opts.key, {
    auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false },
    global: opts.fetch ? { fetch: opts.fetch } : undefined,
  })

  if (opts.email && opts.password) {
    const { error } = await db.auth.signInWithPassword({ email: opts.email, password: opts.password })
    if (error) throw new Error(`Could not sign in as ${opts.email}: ${error.message}`)
  }

  const from = (table: string) => db.from(table) as unknown as Table

  return {
    async whoami() {
      const { data } = await db.auth.getSession()
      const user = data.session?.user
      return user ? { role: 'authenticated', userId: user.id, email: user.email } : { role: 'anon' }
    },

    async select(q) {
      let query = applyFilters(from(q.table).select(q.columns.length ? q.columns.join(',') : '*'), q.filters)
      if (q.orderBy) query = query.order(q.orderBy.column, { ascending: q.orderBy.ascending })
      const { data, error } = await query.limit(q.limit)
      fail(error)
      return (data ?? []) as Record<string, unknown>[]
    },

    async count(table, filters) {
      const { count, error } = await applyFilters(from(table).select('*', { count: 'exact', head: true }), filters)
      fail(error)
      return count ?? 0
    },

    async insert(table, values) {
      const { data, error } = await from(table).insert(values).select()
      fail(error)
      return (data ?? []) as Record<string, unknown>[]
    },

    async update(table, filters, values) {
      const { data, error } = await applyFilters(from(table).update(values), filters).select()
      fail(error)
      return (data ?? []) as Record<string, unknown>[]
    },
  }
}
