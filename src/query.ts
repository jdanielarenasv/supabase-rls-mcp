import { z } from 'zod'
import { identifier, type ServerConfig, type TableConfig } from './config.js'

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])

export const filterSchema = z.object({
  column: identifier,
  op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'in', 'is']),
  value: z.union([scalar, z.array(scalar)]),
})

export type Filter = z.infer<typeof filterSchema>
export type Operation = 'read' | 'insert' | 'update'

export interface SelectQuery {
  table: string
  columns: string[] // empty = all allowed columns
  filters: Filter[]
  orderBy?: { column: string; ascending: boolean }
  limit: number
}

export class QueryError extends Error {}

/** Checks that a table exists in the config and allows the operation. */
export function tableFor(config: ServerConfig, table: string, op: Operation): TableConfig {
  const t = config.tables[table]
  if (!t) throw new QueryError(`Table "${table}" is not exposed. Available: ${Object.keys(config.tables).join(', ')}.`)
  if (!t.allow.includes(op)) throw new QueryError(`Table "${table}" does not allow ${op}. Allowed: ${t.allow.join(', ')}.`)
  return t
}

function checkColumn(t: TableConfig, table: string, column: string) {
  if (t.columns && !(column in t.columns)) {
    throw new QueryError(`Column "${column}" is not exposed on "${table}". Available: ${Object.keys(t.columns).join(', ')}.`)
  }
}

export function checkFilters(t: TableConfig, table: string, filters: Filter[]) {
  for (const f of filters) {
    checkColumn(t, table, f.column)
    if (f.op === 'in' && !Array.isArray(f.value)) throw new QueryError(`Filter "in" on ${f.column} needs a list of values.`)
    if (f.op !== 'in' && Array.isArray(f.value)) throw new QueryError(`Filter "${f.op}" on ${f.column} needs a single value.`)
    if (f.op === 'is' && ![null, true, false].includes(f.value as never)) {
      throw new QueryError(`Filter "is" on ${f.column} only accepts null, true or false.`)
    }
  }
}

export function checkValues(t: TableConfig, table: string, values: Record<string, unknown>) {
  const keys = Object.keys(values)
  if (keys.length === 0) throw new QueryError('Provide at least one column value.')
  for (const k of keys) {
    identifier.parse(k)
    checkColumn(t, table, k)
  }
}

export function buildSelect(
  config: ServerConfig,
  input: { table: string; columns?: string[]; filters?: Filter[]; order_by?: string; ascending?: boolean; limit?: number },
): SelectQuery {
  const t = tableFor(config, input.table, 'read')
  const columns = input.columns ?? []
  for (const c of columns) checkColumn(t, input.table, c)
  const filters = input.filters ?? []
  checkFilters(t, input.table, filters)
  if (input.order_by) checkColumn(t, input.table, input.order_by)
  return {
    table: input.table,
    columns: columns.length ? columns : t.columns ? Object.keys(t.columns) : [],
    filters,
    orderBy: input.order_by ? { column: input.order_by, ascending: input.ascending ?? true } : undefined,
    limit: Math.min(Math.max(1, input.limit ?? config.maxRows), config.maxRows),
  }
}

/** The subset of the PostgREST query builder used for filtering, so tests can record calls. */
export interface FilterBuilder<B> {
  eq(column: string, value: unknown): B
  neq(column: string, value: unknown): B
  gt(column: string, value: unknown): B
  gte(column: string, value: unknown): B
  lt(column: string, value: unknown): B
  lte(column: string, value: unknown): B
  like(column: string, pattern: string): B
  ilike(column: string, pattern: string): B
  in(column: string, values: readonly unknown[]): B
  is(column: string, value: boolean | null): B
}

export function applyFilters<B extends FilterBuilder<B>>(builder: B, filters: Filter[]): B {
  let b = builder
  for (const f of filters) {
    switch (f.op) {
      case 'in':
        b = b.in(f.column, f.value as unknown[])
        break
      case 'is':
        b = b.is(f.column, f.value as boolean | null)
        break
      case 'like':
      case 'ilike':
        b = b[f.op](f.column, String(f.value))
        break
      default:
        b = b[f.op](f.column, f.value)
    }
  }
  return b
}
