import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { appendFileSync } from 'node:fs'
import { z } from 'zod'
import type { ServerConfig } from './config.js'
import { buildSelect, checkFilters, checkValues, filterSchema, QueryError, tableFor } from './query.js'
import type { DataSource } from './source.js'

const MAX_OUTPUT = 60_000

export interface ServerOptions {
  config: ServerConfig
  source: DataSource
  auditLog?: string
  log?: (line: string) => void
}

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean }

const ok = (value: unknown): Result => {
  let text = JSON.stringify(value, null, 2)
  if (text.length > MAX_OUTPUT) text = `${text.slice(0, MAX_OUTPUT)}\n… output truncated. Ask for fewer columns or rows.`
  return { content: [{ type: 'text', text }] }
}
const err = (message: string): Result => ({ content: [{ type: 'text', text: message }], isError: true })

export function createServer(opts: ServerOptions): McpServer {
  const { config, source } = opts
  const server = new McpServer({ name: 'supabase-rls-mcp', version: '0.1.0' })
  const tables = Object.keys(config.tables)
  const writable = (op: 'insert' | 'update') => tables.filter((t) => config.tables[t].allow.includes(op))

  /** Runs a tool, turns expected errors into tool errors and writes one audit line per call. */
  const run = async (tool: string, args: Record<string, unknown>, fn: () => Promise<{ value: unknown; rows?: number }>): Promise<Result> => {
    const started = Date.now()
    let outcome: Record<string, unknown>
    try {
      const { value, rows } = await fn()
      outcome = { ok: true, rows }
      return ok(value)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      outcome = { ok: false, error: message }
      return err(e instanceof QueryError || e instanceof z.ZodError ? message : `Database error: ${message}`)
    } finally {
      const line = JSON.stringify({ at: new Date().toISOString(), tool, args, ...outcome!, ms: Date.now() - started })
      opts.log?.(line)
      if (opts.auditLog) appendFileSync(opts.auditLog, `${line}\n`)
    }
  }

  const tableArg = z.enum(tables as [string, ...string[]]).describe('Table name, as listed by list_tables')
  const filtersArg = z
    .array(filterSchema)
    .max(20)
    .optional()
    .describe('Conditions combined with AND, e.g. [{"column":"status","op":"eq","value":"paid"}]. Use "in" with a list, "is" with null/true/false, "ilike" with % wildcards.')

  server.registerTool(
    'whoami',
    {
      title: 'Who am I',
      description:
        'Shows which Supabase user this server acts as. Every query runs as that user, so Row Level Security decides which rows are visible.',
      annotations: { readOnlyHint: true },
    },
    () => run('whoami', {}, async () => ({ value: await source.whoami() })),
  )

  server.registerTool(
    'list_tables',
    {
      title: 'List tables',
      description: 'Lists the tables you can use, with their columns, descriptions and allowed operations. Call this first.',
      annotations: { readOnlyHint: true },
    },
    () =>
      run('list_tables', {}, async () => ({
        value: {
          maxRows: config.maxRows,
          tables: Object.entries(config.tables).map(([name, t]) => ({ name, ...t })),
        },
      })),
  )

  server.registerTool(
    'query_rows',
    {
      title: 'Query rows',
      description: `Reads rows from one table. Results are limited to ${config.maxRows} rows. Rows hidden by Row Level Security are simply not returned.`,
      inputSchema: {
        table: tableArg,
        columns: z.array(z.string()).max(50).optional().describe('Columns to return. Omit for all exposed columns.'),
        filters: filtersArg,
        order_by: z.string().optional().describe('Column to sort by'),
        ascending: z.boolean().optional().describe('Sort direction, default true'),
        limit: z.number().int().min(1).optional().describe(`Maximum rows, up to ${config.maxRows}`),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run('query_rows', args, async () => {
        const q = buildSelect(config, args)
        const rows = await source.select(q)
        return {
          value: rows.length === 0 ? { rows, note: 'No rows. Either none match, or Row Level Security hides them from this user.' } : { rows, returned: rows.length, limit: q.limit },
          rows: rows.length,
        }
      }),
  )

  server.registerTool(
    'count_rows',
    {
      title: 'Count rows',
      description: 'Counts the rows of a table that match the filters and that this user is allowed to see.',
      inputSchema: { table: tableArg, filters: filtersArg },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      run('count_rows', args, async () => {
        const t = tableFor(config, args.table, 'read')
        checkFilters(t, args.table, args.filters ?? [])
        const count = await source.count(args.table, args.filters ?? [])
        return { value: { table: args.table, count } }
      }),
  )

  const insertable = writable('insert')
  if (insertable.length) {
    server.registerTool(
      'insert_row',
      {
        title: 'Insert row',
        description: `Inserts one row. Only these tables accept inserts: ${insertable.join(', ')}. RLS insert policies still apply.`,
        inputSchema: {
          table: z.enum(insertable as [string, ...string[]]),
          values: z.record(z.string(), z.unknown()).describe('Column values for the new row'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      (args) =>
        run('insert_row', args, async () => {
          const t = tableFor(config, args.table, 'insert')
          checkValues(t, args.table, args.values)
          const rows = await source.insert(args.table, args.values)
          return { value: { inserted: rows }, rows: rows.length }
        }),
    )
  }

  const updatable = writable('update')
  if (updatable.length) {
    server.registerTool(
      'update_rows',
      {
        title: 'Update rows',
        description: `Updates the rows that match the filters. At least one filter is required. Only these tables accept updates: ${updatable.join(', ')}. RLS update policies still apply.`,
        inputSchema: {
          table: z.enum(updatable as [string, ...string[]]),
          filters: z.array(filterSchema).min(1).max(20),
          values: z.record(z.string(), z.unknown()).describe('Columns to change and their new values'),
        },
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
      (args) =>
        run('update_rows', args, async () => {
          const t = tableFor(config, args.table, 'update')
          checkFilters(t, args.table, args.filters)
          checkValues(t, args.table, args.values)
          const rows = await source.update(args.table, args.filters, args.values)
          return {
            value: rows.length ? { updated: rows } : { updated: [], note: 'No rows changed. None match, or RLS does not let this user update them.' },
            rows: rows.length,
          }
        }),
    )
  }

  return server
}
