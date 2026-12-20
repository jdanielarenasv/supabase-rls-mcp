# supabase-rls-mcp

**An MCP server that lets Claude and other AI agents query your Supabase data as a real user, so Row Level Security decides what the AI can see.**

![How supabase-rls-mcp keeps the AI inside your RLS policies](demo.png)

The official Supabase MCP server is a great tool for building: it runs SQL, applies migrations and deploys functions. Supabase itself recommends never pointing it at production data. But the questions people want to ask an AI are often about production: "How many orders were paid this week?", "Which products are low on stock?", "Show me the open tickets for this customer."

`supabase-rls-mcp` is built for that case. Instead of a secret key, it signs in as an ordinary Supabase user that you create for the AI. Every request carries that user's token, so Postgres applies the same RLS policies that already protect your app. On top of that, it only exposes the tables and columns you list, is read-only unless you say otherwise, and logs every call.

## Security model

| Layer | What it does |
|---|---|
| **A real user, not a secret key** | The server refuses to start with a `sb_secret_` or `service_role` key. It uses the publishable key plus an email and password, or plain anon access. |
| **Your RLS policies** | Queries go through the Supabase Data API with the user's JWT. If a policy hides a row, the AI never receives it. |
| **Allowlist** | Only tables in `supabase-mcp.json` are available, and only the columns you list. Names are validated, so nothing can be smuggled into the PostgREST query. |
| **Read-only by default** | `insert_row` and `update_rows` only appear for tables that allow them. Updates always need a filter, and there is no delete tool. |
| **Limits and audit** | Results are capped at `maxRows`. Each tool call is written as one JSON line to stderr and, optionally, to a file. |
| **No raw SQL** | The AI builds structured queries (filters, order, limit). It can't run arbitrary SQL, call functions or read other schemas. |

## Quick start

### 1. Create a user for the AI

In your Supabase dashboard, create a user under *Authentication > Users*, for example `ai-analyst@yourcompany.com`, and give it policies for the tables it may read. [`examples/ai-user-policies.sql`](examples/ai-user-policies.sql) shows a complete setup using a role stored in `app_metadata`, which users cannot change themselves.

### 2. Generate the config

Run this once with your secret key. It reads your table list from the Data API, writes `supabase-mcp.json` with every table set to read-only, and forgets the key:

```bash
SUPABASE_URL=https://yourproject.supabase.co \
SUPABASE_SECRET_KEY=sb_secret_... \
npx -y github:jdanielarenasv/supabase-rls-mcp init --tables=orders,products
```

Then open the file. Delete the tables and columns the AI shouldn't see and add descriptions: they help Claude choose the right table and filters. See [`supabase-mcp.example.json`](supabase-mcp.example.json).

### 3. Add it to Claude

**Claude Code**

```bash
claude mcp add supabase-rls \
  -e SUPABASE_URL=https://yourproject.supabase.co \
  -e SUPABASE_KEY=sb_publishable_... \
  -e SUPABASE_EMAIL=ai-analyst@yourcompany.com \
  -e SUPABASE_PASSWORD=... \
  -e MCP_CONFIG=/absolute/path/to/supabase-mcp.json \
  -- npx -y github:jdanielarenasv/supabase-rls-mcp
```

**Claude Desktop** (`claude_desktop_config.json`), or any client that runs stdio MCP servers:

```json
{
  "mcpServers": {
    "supabase-rls": {
      "command": "npx",
      "args": ["-y", "github:jdanielarenasv/supabase-rls-mcp"],
      "env": {
        "SUPABASE_URL": "https://yourproject.supabase.co",
        "SUPABASE_KEY": "sb_publishable_...",
        "SUPABASE_EMAIL": "ai-analyst@yourcompany.com",
        "SUPABASE_PASSWORD": "...",
        "MCP_CONFIG": "/absolute/path/to/supabase-mcp.json",
        "AUDIT_LOG": "/absolute/path/to/mcp-audit.jsonl"
      }
    }
  }
}
```

Ask Claude "who are you connected as?" to check the `whoami` tool, then ask about your data.

## Tools

| Tool | Description |
|---|---|
| `whoami` | Which user the server acts as (`authenticated` with an email, or `anon`) |
| `list_tables` | Exposed tables with descriptions, columns and allowed operations |
| `query_rows` | Reads rows with `columns`, `filters`, `order_by`, `ascending` and `limit` |
| `count_rows` | Counts the rows that match, among those the user can see |
| `insert_row` | Inserts one row (only for tables with `"insert"` in `allow`) |
| `update_rows` | Updates the rows that match at least one filter (only for tables with `"update"`) |

Filters use `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `like`, `ilike`, `in` (with a list) and `is` (with `null`, `true` or `false`), combined with AND.

## Configuration

| Variable | Required | Description |
|---|---|---|
| `SUPABASE_URL` | yes | Your project URL |
| `SUPABASE_KEY` | yes | Publishable key (`sb_publishable_...`) or legacy anon key |
| `SUPABASE_EMAIL` / `SUPABASE_PASSWORD` | no | The AI user. Without them, queries run as `anon`. |
| `MCP_CONFIG` | no | Path to the config file, default `supabase-mcp.json` |
| `AUDIT_LOG` | no | File that receives one JSON line per tool call |

`supabase-mcp.json`:

```json
{
  "maxRows": 100,
  "tables": {
    "orders": {
      "description": "Customer orders. One row per order.",
      "columns": { "id": "uuid", "status": "text: pending, paid, shipped or cancelled", "total": "numeric" },
      "allow": ["read"]
    }
  }
}
```

If you leave out `columns`, every column RLS lets through is readable. Listing them is safer and gives the AI better context.

## What it doesn't do

- No joins or aggregates. Claude can count with `count_rows` and work out averages from the rows it reads, within `maxRows`. For heavy analytics, expose a view or a reporting table.
- No raw SQL, functions or storage. That's on purpose.
- Tables must be exposed to the Data API. Since late 2026, Supabase no longer exposes new tables automatically, so grant `select` on the tables the AI needs (see the example SQL).

## Development

```bash
npm install
npm test        # 16 tests, including an MCP client round trip and a check that queries carry the user's token
npm run build
```

## Need an MCP server for your own tools?

I'm Daniel Arenas, a senior full-stack and AI engineer. I build MCP servers that connect Claude to your APIs, databases and internal tools, with access limited to what the AI actually needs.

- [Custom MCP server on Fiverr](https://www.fiverr.com/danielarenas675/build-a-custom-mcp-server-to-connect-your-tools-and-data-to-claude)
- Portfolio and case studies: [jdanielarenasv.github.io](https://jdanielarenasv.github.io)

## License

MIT
