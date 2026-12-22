import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import type { ServerType } from '@hono/node-server';
import { Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { createIdentity, InMemoryAuditSink, jsonSchemaToTypeBox, ModuleError } from 'apcore-kit/core';
import { ACL } from 'apcore-kit/config';
import { createApcore, defineTool } from '../../src/index.js';
import type { HonoApcore } from '../../src/index.js';
import type { McpApp } from '../../src/index.js';

/**
 * Exercises the real thing: a Hono app whose routes and tools are registered
 * as apcore modules, with the MCP endpoint mounted into the same app and
 * served through @hono/node-server, then driven over HTTP by an MCP client
 * handshake.
 */

const MCP_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  authorization: 'Bearer e2e-token',
};

const authenticator = {
  requireAuth: true,
  async authenticate(headers: Record<string, string>) {
    return headers.authorization === 'Bearer e2e-token'
      ? createIdentity('e2e-user', 'user', ['admin'])
      : null;
  },
};

const allowAllAcl = new ACL(
  [{ callers: ['*'], targets: ['*'], effect: 'allow', description: 'Allow e2e calls' }],
  'deny',
);

let app: Hono;
let ap: HonoApcore;
let mcpApp: McpApp;
let server: ServerType;
let baseUrl: string;
let sessionId: string;

/** Read a Streamable HTTP response, which arrives as an SSE `data:` frame. */
async function readJsonRpc(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  return JSON.parse(line ? line.slice(5).trim() : text) as Record<string, unknown>;
}

async function rpc(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { ...MCP_HEADERS, 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
  });
  return readJsonRpc(response);
}

beforeAll(async () => {
  app = new Hono();
  app.get('/todos', (c) => c.json({ todos: [{ id: 1, title: 'first' }] }));
  app.get('/todos/:id', (c) => c.json({ id: Number(c.req.param('id')) }));

  ap = createApcore({
    acl: allowAllAcl,
    auditSink: new InMemoryAuditSink(),
    tools: [
      defineTool({
        id: 'errors.fail', description: 'Return a controlled tool failure',
        handler: () => { throw new ModuleError('GENERAL_INVALID_INPUT', 'Synthetic invalid input'); },
      }),
      defineTool({
        namespace: 'math',
        name: 'add',
        description: 'Add two numbers',
        inputSchema: Type.Object({ a: Type.Number(), b: Type.Number() }),
        outputSchema: Type.Object({ sum: Type.Number() }),
        annotations: { readonly: true, idempotent: true },
        tags: ['math'],
        handler: (inputs) => ({ sum: Number(inputs.a) + Number(inputs.b) }),
      }),
      defineTool({
        id: 'contract.echo', description: 'Echo nullable and free-form input',
        inputSchema: {
          type: 'object',
          properties: {
            choice: { type: 'string', enum: ['a', 'b'] },
            nullable: { type: ['string', 'null'] },
            payload: { type: 'object', additionalProperties: true },
          },
          required: ['nullable'], additionalProperties: true,
        },
        handler: (inputs) => inputs,
      }),
      defineTool({
        id: 'async.echo',
        description: 'Delayed echo for the async task bridge',
        inputSchema: Type.Object({ value: Type.String(), delayMs: Type.Optional(Type.Number()) }),
        metadata: { async: true },
        handler: async (inputs) => {
          await new Promise((resolve) => setTimeout(resolve, Number(inputs.delayMs ?? 10)));
          return { value: inputs.value };
        },
      }),
      defineTool({
        id: 'privacy.redact', description: 'Return a referenced sensitive value',
        outputSchema: {
          type: 'object',
          $defs: { secret: { type: 'string', 'x-sensitive': true } },
          properties: { secret: { $ref: '#/$defs/secret' }, visible: { type: 'string' } },
          required: ['secret', 'visible'],
        },
        handler: () => ({ secret: 'do-not-leak', visible: 'public' }),
      }),
    ],
    mcp: {
      name: 'hono-apcore-e2e',
      version: '1.0.0',
      logLevel: 'ERROR',
      authenticator,
      async: { enabled: true, maxConcurrent: 2, maxTasks: 4 },
    },
  });

  await ap.init(app);
  mcpApp = await ap.mountMcp(app, { endpoint: '/mcp' });

  server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise<void>((resolve) => setTimeout(resolve, 50));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;

  const initialize = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: MCP_HEADERS,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'vitest', version: '1.0.0' },
      },
    }),
  });
  sessionId = initialize.headers.get('mcp-session-id') ?? '';
}, 30_000);

afterAll(async () => {
  await mcpApp.close();
  await ap.close();
  server.close();
});

describe('hono-apcore end to end', () => {
  it('registers both the tools and the scanned routes', () => {
    expect(ap.registry.list().sort()).toEqual([
      'async.echo', 'contract.echo', 'errors.fail', 'math.add', 'privacy.redact', 'todos.get', 'todos.list',
    ]);
  });

  it("keeps the app's own routes working", async () => {
    const response = await fetch(`${baseUrl}/todos`);
    expect(await response.json()).toEqual({ todos: [{ id: 1, title: 'first' }] });
  });

  it('serves the MCP handshake on the same port', () => {
    expect(sessionId).not.toBe('');
  });

  it('lists every module as an MCP tool', async () => {
    const result = await rpc('tools/list');
    const names = ((result.result as { tools: { name: string }[] }).tools ?? []).map((t) => t.name);

    expect(names).toEqual(expect.arrayContaining(['math.add', 'todos.list', 'todos.get']));
  });

  it('calls a defineTool() module over MCP', async () => {
    const result = await rpc('tools/call', { name: 'math.add', arguments: { a: 2, b: 3 } });
    const content = (result.result as { content: { text: string }[] }).content;
    expect(JSON.parse(content[0].text)).toEqual({ sum: 5 });
  });

  it('runs async-hinted tools through the task bridge', async () => {
    const submitted = await rpc('tools/call', { name: 'async.echo', arguments: { value: 'bridge', delayMs: 30 } });
    const submitContent = (submitted.result as { content: { text: string }[] }).content;
    const task = JSON.parse(submitContent[0].text) as { task_id: string; status: string };
    expect(task.status).toBe('pending');

    let status: { status: string; result?: unknown } | undefined;
    for (let attempt = 0; attempt < 50; attempt++) {
      const response = await rpc('tools/call', { name: '__apcore_task_status', arguments: { task_id: task.task_id } });
      const content = (response.result as { content: { text: string }[] }).content;
      status = JSON.parse(content[0].text) as { status: string; result?: unknown };
      if (['completed', 'failed', 'cancelled'].includes(status.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(status?.status).toBe('completed');
    expect(status?.result).toEqual({ value: 'bridge' });
  });

  it('advertises runtime-faithful MCP input schemas and preserves explicit nulls', async () => {
    const listed = await rpc('tools/list');
    const tools = (listed.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools;
    const schema = tools.find((tool) => tool.name === 'contract.echo')!.inputSchema;
    expect(schema.required).toEqual(['nullable']);
    expect(schema.additionalProperties).not.toBe(false);
    const args = { nullable: null, payload: { arbitrary: [1, 2] }, extra: true };
    const result = await rpc('tools/call', { name: 'contract.echo', arguments: args });
    const content = (result.result as { content: { text: string }[] }).content;
    expect(JSON.parse(content[0].text)).toEqual(args);
  });

  it('preserves controlled tool failures as results over the mounted MCP endpoint', async () => {
    const response = await rpc('tools/call', { name: 'errors.fail', arguments: {} });
    expect(response.error).toBeUndefined();
    expect(response.result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: expect.stringContaining('Synthetic invalid input') }],
    });
  });

  it('returns a protocol error for unknown tools', async () => {
    const response = await rpc('tools/call', { name: 'missing.tool', arguments: {} });
    expect(response.result).toBeUndefined();
    expect(response.error).toMatchObject({ code: -32602 });
  });

  it('redacts default sensitive keys when a tool omits its output schema', async () => {
    const response = await rpc('tools/call', {
      name: 'contract.echo',
      arguments: { nullable: null, payload: { password: 'SYNTHETIC_PASSWORD', sessionId: 'SYNTHETIC_SESSION' } },
    });
    expect(response.error).toBeUndefined();
    const result = response.result as { content: { text: string }[]; structuredContent: unknown };
    const output = JSON.parse(result.content[0].text);
    expect(output).toEqual({ nullable: null, payload: { password: '***REDACTED***', sessionId: '***REDACTED***' } });
    expect(result.structuredContent).toEqual(output);
    expect(JSON.stringify(response)).not.toContain('SYNTHETIC_');
  });

  it('returns structured content derived from redacted text, including local references', async () => {
    const response = await rpc('tools/call', { name: 'privacy.redact', arguments: {} });
    const result = response.result as { content: { text: string }[]; structuredContent: unknown };
    const output = JSON.parse(result.content[0].text);
    expect(output.visible).toBe('public');
    expect(output.secret).not.toBe('do-not-leak');
    expect(result.structuredContent).toEqual(output);
    expect(JSON.stringify(response)).not.toContain('do-not-leak');
  });

  it('keeps optional enum constraints in OpenAI strict exports', async () => {
    const tools = await ap.toOpenaiTools({ strict: true }) as Array<{
      function: { name: string; parameters: { properties: Record<string, unknown> } };
    }>;
    const tool = tools.find((entry) => entry.function.name === 'contract-echo')!;
    const choice = jsonSchemaToTypeBox(tool.function.parameters.properties.choice as Record<string, unknown>);
    for (const value of ['a', 'b', null]) expect(Value.Check(choice, value)).toBe(true);
    for (const value of ['other', 1, false]) expect(Value.Check(choice, value)).toBe(false);
  });

  it('calls a scanned route over MCP, replaying it in-process', async () => {
    const result = await rpc('tools/call', { name: 'todos.get', arguments: { id: '7' } });
    const content = (result.result as { content: { text: string }[] }).content;
    expect(JSON.parse(content[0].text)).toEqual({ id: 7 });
  });

  it('serves the built-in health endpoint', async () => {
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok' });
  });

  it('exports OpenAI-compatible tool definitions', async () => {
    const tools = (await ap.toOpenaiTools()) as Array<{
      type: string;
      function: { name: string };
    }>;

    // OpenAI function names cannot contain dots, so apcore-mcp normalises the
    // module ID separator to a hyphen.
    expect(tools.map((t) => t.function.name)).toEqual(
      expect.arrayContaining(['math-add', 'todos-list']),
    );
    expect(tools.every((t) => t.type === 'function')).toBe(true);
  });
});
