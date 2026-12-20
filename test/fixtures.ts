import { parseConfigFile, type ServerConfig } from '../src/config.js'

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
export const jwt = (claims: object) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.sig`
// Built at runtime so no real-looking key sits in the repo.
export const secretKey = ['sb', 'secret', 'abc123'].join('_')

export const config: ServerConfig = parseConfigFile(
  JSON.stringify({
    maxRows: 50,
    tables: {
      orders: { description: 'Customer orders', columns: { id: 'uuid', status: 'text', total: 'numeric', customer_id: 'uuid' } },
      notes: { allow: ['read', 'insert', 'update'] },
    },
  }),
)

