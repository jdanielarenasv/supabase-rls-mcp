import { describe, expect, it } from 'vitest'
import { loadEnv, parseConfigFile } from '../src/config.js'
import { configFromOpenApi } from '../src/init.js'
import { classifyKey } from '../src/keys.js'
import { applyFilters, buildSelect, QueryError, type FilterBuilder } from '../src/query.js'

import { config, jwt, secretKey } from './fixtures.js'

describe('keys', () => {
  it('recognizes new and legacy Supabase keys', () => {
    expect(classifyKey('sb_publishable_abc')).toBe('publishable')
    expect(classifyKey(secretKey)).toBe('secret')
    expect(classifyKey(jwt({ role: 'anon' }))).toBe('anon')
    expect(classifyKey(jwt({ role: 'service_role' }))).toBe('service_role')
    expect(classifyKey('hello')).toBe('unknown')
  })
})

describe('environment', () => {
  const base = { SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_KEY: 'sb_publishable_abc' }

  it('refuses keys that bypass RLS', () => {
    expect(() => loadEnv({ ...base, SUPABASE_KEY: secretKey })).toThrow(/bypasses Row Level Security/)
    expect(() => loadEnv({ ...base, SUPABASE_KEY: jwt({ role: 'service_role' }) })).toThrow(/bypasses Row Level Security/)
  })

  it('needs email and password together', () => {
    expect(() => loadEnv({ ...base, SUPABASE_EMAIL: 'ai@shop.com' })).toThrow(/both SUPABASE_EMAIL and SUPABASE_PASSWORD/)
    expect(loadEnv({ ...base, SUPABASE_EMAIL: 'ai@shop.com', SUPABASE_PASSWORD: 'x' }).MCP_CONFIG).toBe('supabase-mcp.json')
  })
})

describe('config file', () => {
  it('defaults tables to read-only', () => {
    expect(config.tables.orders.allow).toEqual(['read'])
  })

  it('rejects names that could be used to inject PostgREST syntax', () => {
    expect(() => parseConfigFile('{"tables":{"orders(*)":{}}}')).toThrow(/must be a plain table name/)
    expect(() => parseConfigFile('{"tables":{}}')).toThrow(/at least one table/)
    expect(() => parseConfigFile('{nope')).toThrow(/not valid JSON/)
  })
})

describe('query validation', () => {
  it('builds a select limited to exposed columns and maxRows', () => {
    const q = buildSelect(config, { table: 'orders', filters: [{ column: 'status', op: 'eq', value: 'paid' }], limit: 500 })
    expect(q).toEqual({
      table: 'orders',
      columns: ['id', 'status', 'total', 'customer_id'],
      filters: [{ column: 'status', op: 'eq', value: 'paid' }],
      orderBy: undefined,
      limit: 50,
    })
  })

  it('blocks unknown tables, hidden columns and wrong operations', () => {
    expect(() => buildSelect(config, { table: 'users' })).toThrow(QueryError)
    expect(() => buildSelect(config, { table: 'orders', columns: ['password_hash'] })).toThrow(/not exposed on "orders"/)
    expect(() => buildSelect(config, { table: 'orders', order_by: 'secret' })).toThrow(/not exposed/)
    expect(() => buildSelect(config, { table: 'orders', filters: [{ column: 'status', op: 'in', value: 'paid' }] })).toThrow(/needs a list/)
    expect(() => buildSelect(config, { table: 'orders', filters: [{ column: 'status', op: 'is', value: 'x' }] })).toThrow(/null, true or false/)
  })

  it('maps filters onto the query builder', () => {
    const calls: unknown[][] = []
    const builder = new Proxy({} as FilterBuilder<never>, {
      get: (_t, op) => (...args: unknown[]) => (calls.push([op, ...args]), builder),
    })
    applyFilters(builder, [
      { column: 'status', op: 'in', value: ['paid', 'sent'] },
      { column: 'total', op: 'gte', value: 100 },
      { column: 'note', op: 'ilike', value: '%gift%' },
      { column: 'deleted_at', op: 'is', value: null },
    ])
    expect(calls).toEqual([
      ['in', 'status', ['paid', 'sent']],
      ['gte', 'total', 100],
      ['ilike', 'note', '%gift%'],
      ['is', 'deleted_at', null],
    ])
  })
})

describe('init', () => {
  it('turns the OpenAPI spec into a read-only config', () => {
    const c = configFromOpenApi(
      {
        definitions: {
          orders: {
            description: 'Customer orders',
            properties: {
              id: { type: 'string', format: 'uuid', description: 'Note:\nThis is a Primary Key.<pk/>' },
              total: { type: 'number', format: 'numeric', description: 'Total in soles' },
            },
          },
          logs: { properties: { id: { type: 'integer', format: 'bigint' } } },
        },
      },
      ['orders'],
    )
    expect(c).toEqual({
      maxRows: 100,
      tables: { orders: { description: 'Customer orders', columns: { id: 'uuid, primary key', total: 'numeric: Total in soles' }, allow: ['read'] } },
    })
  })
})
