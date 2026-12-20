#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { existsSync, writeFileSync } from 'node:fs'
import { loadConfigFile, loadEnv } from './config.js'
import { configFromOpenApi, fetchOpenApi } from './init.js'
import { bypassesRls, classifyKey } from './keys.js'
import { createServer } from './server.js'
import { createSupabaseSource } from './source.js'

// stdout carries the MCP protocol, so everything human-readable goes to stderr.
const say = (msg: string) => process.stderr.write(`${msg}\n`)

async function init(args: string[]) {
  const url = process.env.SUPABASE_URL
  const secret = process.env.SUPABASE_SECRET_KEY
  if (!url || !secret || !bypassesRls(classifyKey(secret))) {
    say('init needs SUPABASE_URL and SUPABASE_SECRET_KEY (sb_secret_... or the legacy service_role key).')
    say('The secret key is only used once to read your table list. It is not saved, and the server never uses it.')
    process.exit(2)
  }
  const out = args.find((a) => a.startsWith('--out='))?.slice(6) ?? 'supabase-mcp.json'
  const only = args.find((a) => a.startsWith('--tables='))?.slice(9).split(',').map((s) => s.trim()).filter(Boolean)
  if (existsSync(out) && !args.includes('--force')) {
    say(`${out} already exists. Use --force to overwrite it.`)
    process.exit(2)
  }
  const config = configFromOpenApi(await fetchOpenApi(url, secret), only)
  const names = Object.keys(config.tables)
  if (!names.length) {
    say('No tables found. Check that your tables are exposed to the Data API.')
    process.exit(1)
  }
  writeFileSync(out, `${JSON.stringify(config, null, 2)}\n`)
  say(`Wrote ${out} with ${names.length} tables, all read-only: ${names.join(', ')}.`)
  say('Remove the tables the AI should not see, add descriptions, and only then allow insert or update where you need it.')
}

async function serve() {
  const env = loadEnv()
  const config = loadConfigFile(env.MCP_CONFIG)
  const source = await createSupabaseSource({ url: env.SUPABASE_URL, key: env.SUPABASE_KEY, email: env.SUPABASE_EMAIL, password: env.SUPABASE_PASSWORD })
  const who = await source.whoami()
  const server = createServer({ config, source, auditLog: env.AUDIT_LOG, log: say })
  await server.connect(new StdioServerTransport())
  say(
    `supabase-rls-mcp ready as ${who.role === 'authenticated' ? who.email : 'anon'} with ${Object.keys(config.tables).length} table${Object.keys(config.tables).length === 1 ? '' : 's'}.`,
  )
}

const [command, ...rest] = process.argv.slice(2)
const main = command === 'init' ? init(rest) : serve()
main.catch((e) => {
  say(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
