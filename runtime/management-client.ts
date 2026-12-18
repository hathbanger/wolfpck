// Stdio MCP adapter. Credentials stay between this process and the local host.
import { readFileSync, statSync } from 'node:fs'
import { request } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { isManagementTool, managementTools } from './management-tools.ts'
const path = process.argv[2] === '--grant' && process.argv[3]
if (!path)
  throw Error(
    'Use the MCP configuration from Edit Pack → Assistant connection.',
  )
const server = new Server(
  { name: 'wolfpack', version: '1' },
  { capabilities: { tools: {} } },
)
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: Object.entries(managementTools).map(([name, t]) => {
    const schema = z.toJSONSchema(t.input, { target: 'draft-7' })
    // Model-facing tool APIs expect properties at the root. The broker and
    // this client still enforce the exact schema for the selected action.
    const properties = Object.assign(
      {},
      ...(schema.oneOf ?? []).map((v) => v.properties),
    )
    const actions = (schema.oneOf ?? []).flatMap((v) => {
      const action = v.properties?.action
      if (typeof action !== 'object' || !action) return []
      return action.enum ?? (action.const ? [action.const] : [])
    })
    return {
      name,
      description: t.description,
      inputSchema: actions.length
        ? {
            type: 'object' as const,
            properties: {
              ...properties,
              action: { type: 'string', enum: actions },
            },
            required: ['action'],
            additionalProperties: false,
          }
        : { ...schema, type: 'object' as const },
    }
  }),
}))
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    if (!isManagementTool(params.name))
      throw Error('Unknown Pack management tool.')
    const input = managementTools[params.name].input.parse(
      params.arguments ?? {},
    )
    const info = statSync(path)
    if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
      throw Error('The Pack grant must be private to your OS account.')
    const grant = JSON.parse(readFileSync(path, 'utf8'))
    const socketPath = readFileSync(grant.endpoint, 'utf8')
    const result = await new Promise<string>((ok, fail) => {
      const req = request(
        {
          socketPath,
          path: '/manage',
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + grant.token,
            'content-type': 'application/json',
          },
          signal: AbortSignal.timeout(35000),
        },
        (res) => {
          const chunks: Buffer[] = []
          res
            .on('data', (c) => chunks.push(c))
            .on('error', fail)
            .on('end', () => {
              const response = Buffer.concat(chunks).toString()
              if (res.statusCode === 200) ok(response)
              else fail(Error(response || 'Pack connection denied.'))
            })
        },
      )
      req.on('error', () =>
        fail(
          Error(
            'Open Wolfpack and check the assistant connection in Edit Pack.',
          ),
        ),
      )
      req.end(JSON.stringify({ pack: grant.pack, tool: params.name, input }))
    })
    return { content: [{ type: 'text' as const, text: result }] }
  } catch (e) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text:
            (e as NodeJS.ErrnoException).code === 'ENOENT'
              ? 'Pack connection unavailable. Reconnect in Edit Pack.'
              : e instanceof Error
                ? e.message
                : 'Pack management request failed.',
        },
      ],
    }
  }
})
await server.connect(new StdioServerTransport())
