import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it } from 'vitest'
import type { SelectQuery } from '../src/query.js'
import { createServer } from '../src/server.js'
import { createSupabaseSource, type DataSource } from '../src/source.js'
import { config, jwt } from './fixtures.js'

function fakeSource(rows: Record<string, unknown>[] = []) {
  const calls: { method: string; args: unknown[] }[] = []
  const source: DataSource = {
    async whoami() {
      return { role: 'authenticated', userId: 'u1', email: 'ai@shop.com' }
    },
    async select(q: SelectQuery) {
      calls.push({ method: 'select', args: [q] })
      return rows
    },
    async count(table, filters) {
      calls.push({ method: 'count', args: [table, filters] })
      return 7
    },
    async insert(table, values) {
      calls.push({ method: 'insert', args: [table, values] })
      return [{ id: 1, ...values }]
    },
    async update(table, filters, values) {
      calls.push({ method: 'update', args: [table, filters, values] })
      return []
    },
  }
  return { source, calls }
}

async function connect(source: DataSource, audit: string[] = []) {
  const server = createServer({ config, source, log: (l) => audit.push(l) })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1.0.0' })
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  return client
}

const textOf = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0].text)

describe('MCP server', () => {
  it('only offers write tools for tables that allow them', async () => {
    const client = await connect(fakeSource().source)
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(['count_rows', 'insert_row', 'list_tables', 'query_rows', 'update_rows', 'whoami'])
    const insert = tools.find((t) => t.name === 'insert_row')!
    expect((insert.inputSchema.properties as { table: { enum: string[] } }).table.enum).toEqual(['notes'])
    expect(tools.find((t) => t.name === 'query_rows')?.annotations?.readOnlyHint).toBe(true)
  })

  it('queries rows through the data source and logs the call', async () => {
    const { source, calls } = fakeSource([{ id: 'a', status: 'paid' }])
    const audit: string[] = []
    const client = await connect(source, audit)
    const result = await client.callTool({
      name: 'query_rows',
      arguments: { table: 'orders', columns: ['id', 'status'], filters: [{ column: 'status', op: 'eq', value: 'paid' }] },
    })
    expect(textOf(result)).toEqual({ rows: [{ id: 'a', status: 'paid' }], returned: 1, limit: 50 })
    expect((calls[0].args[0] as SelectQuery).columns).toEqual(['id', 'status'])
    expect(JSON.parse(audit[0])).toMatchObject({ tool: 'query_rows', ok: true, rows: 1 })
  })

  it('returns a clear tool error for hidden columns instead of querying', async () => {
    const { source, calls } = fakeSource()
    const client = await connect(source)
    const result = await client.callTool({ name: 'query_rows', arguments: { table: 'orders', columns: ['card_number'] } })
    expect(result.isError).toBe(true)
    expect((result.content as { text: string }[])[0].text).toContain('not exposed on "orders"')
    expect(calls).toHaveLength(0)
  })

  it('rejects tables that are not in the config at the schema level', async () => {
    const client = await connect(fakeSource().source)
    const result = await client.callTool({ name: 'count_rows', arguments: { table: 'auth_users' } })
    expect(result.isError).toBe(true)
  })

  it('explains empty results and updates that RLS may have blocked', async () => {
    const client = await connect(fakeSource([]).source)
    const empty = textOf(await client.callTool({ name: 'query_rows', arguments: { table: 'orders' } }))
    expect(empty.note).toContain('Row Level Security')
    const update = textOf(
      await client.callTool({
        name: 'update_rows',
        arguments: { table: 'notes', filters: [{ column: 'id', op: 'eq', value: 1 }], values: { body: 'hi' } },
      }),
    )
    expect(update.note).toContain('RLS')
  })

  it('refuses updates without filters', async () => {
    const { source, calls } = fakeSource()
    const client = await connect(source)
    const result = await client.callTool({ name: 'update_rows', arguments: { table: 'notes', filters: [], values: { body: 'x' } } })
    expect(result.isError).toBe(true)
    expect(calls).toHaveLength(0)
  })
})

describe('Supabase data source', () => {
  it('signs in as the configured user and sends that user token with every query', async () => {
    const requests: { url: string; auth: string | null; apikey: string | null }[] = []
    const userToken = jwt({ sub: 'user-1', role: 'authenticated', email: 'ai@shop.com', exp: Math.floor(Date.now() / 1000) + 3600 })
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      requests.push({ url, auth: headers.get('authorization'), apikey: headers.get('apikey') })
      if (url.includes('/auth/v1/token')) {
        return Response.json({
          access_token: userToken,
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: 'refresh',
          user: { id: 'user-1', aud: 'authenticated', role: 'authenticated', email: 'ai@shop.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
        })
      }
      return Response.json([{ id: 'a', status: 'paid' }])
    }) as typeof fetch

    const source = await createSupabaseSource({
      url: 'https://demo.supabase.co',
      key: 'sb_publishable_demo',
      email: 'ai@shop.com',
      password: 'pw',
      fetch: fakeFetch,
    })
    expect(await source.whoami()).toEqual({ role: 'authenticated', userId: 'user-1', email: 'ai@shop.com' })

    const rows = await source.select({
      table: 'orders',
      columns: ['id', 'status'],
      filters: [{ column: 'status', op: 'eq', value: 'paid' }],
      orderBy: { column: 'id', ascending: false },
      limit: 10,
    })
    expect(rows).toEqual([{ id: 'a', status: 'paid' }])

    const query = requests.find((r) => r.url.includes('/rest/v1/orders'))!
    const url = new URL(query.url)
    expect(url.searchParams.get('select')).toBe('id,status')
    expect(url.searchParams.get('status')).toBe('eq.paid')
    expect(url.searchParams.get('order')).toBe('id.desc')
    expect(url.searchParams.get('limit')).toBe('10')
    expect(query.auth).toBe(`Bearer ${userToken}`) // the user's JWT, so Postgres applies their RLS policies
    expect(query.apikey).toBe('sb_publishable_demo')
  })
})
