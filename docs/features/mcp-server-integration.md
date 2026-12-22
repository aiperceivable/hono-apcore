# MCP server integration

`hono-apcore` serves the registered modules as [MCP](https://modelcontextprotocol.io/)
tools two ways: **embedded** into the Hono app, or **standalone** on its own
port or over stdio.

`apcore-kit/mcp` (plus its Option B optional peers) is loaded lazily by the
Node entry. Browser, worker, and edge bundlers resolve `hono-apcore` to the
core-only `hono-apcore/edge` entry, which does not reference
`apcore-kit/mcp` — or `node:http` — at all. Node consumers that do not
configure the MCP surface never load it either.

Network MCP transports (Streamable HTTP, SSE, and embedded HTTP via
`mountMcp()`) run under **fail-closed governance**. Configure a transport
`authenticator`, a non-permissive `acl`/`authorizer`, and a real `auditSink`
on `createApcore()`. The service compiles a live Core `BoundEntry` from that
governance; without it, startup is rejected. `stdio` stays a local
single-principal transport on the app's governed executor.

## Embedded — one process, one port

```ts
import { serve } from '@hono/node-server';
import { apcore, createApcore } from 'hono-apcore';

const ap = createApcore({
  tools: todoTools,
  mcp: { name: 'my-app', explorer: true, allowExecute: true },
});

const app = new Hono();
app.use('*', apcore(ap));
app.get('/todos', (c) => c.json(store.list()));

await ap.init(app);
await ap.mountMcp(app, { endpoint: '/mcp' });

serve({ fetch: app.fetch, port: 3000 });
```

`mountMcp()` registers:

| Path | Serves |
| --- | --- |
| `endpoint` (default `/mcp`) | The Streamable HTTP MCP transport |
| `explorerPrefix` and its subtree | The Tool Explorer UI, when `explorer` is on |
| `/health`, `/metrics`, `/usage` | Built-in endpoints, unless `builtinRoutes: false` |

It returns the embedded `McpApp`; call `close()` on shutdown (or `ap.close()`,
which does it for you). Embedded serving requires the governance and
`authenticator` described above; requests can then be authenticated by the
MCP transport.

### How the bridge works

MCP's Streamable HTTP transport speaks SSE and needs direct control of the
response stream, which Hono's `Response`-returning model does not give it.
`apcore-kit/mcp` hands back a Node `(req, res)` handler instead.

On the Node runtime, `@hono/node-server` exposes the raw objects as
`HttpBindings` on `c.env`, so the mounted handler writes to the Node
`ServerResponse` and returns the already-sent sentinel — a `Response` carrying
`x-hono-already-sent: true`, which the adapter recognises as "the handler
already wrote this one".

The package constructs that sentinel itself rather than importing
`RESPONSE_ALREADY_SENT` from `@hono/node-server/utils/response`, so mounting
never makes the Node adapter a hard dependency; the header name is the contract.

**This is Node-only.** On Workers, Deno, or Bun there are no such bindings and
the mounted route answers `501` saying so. Use a standalone server there.

### Path prefixes

The MCP handler routes on `req.url` as the HTTP server sees it. If the Hono app
sits under a `basePath`, include the prefix:

```ts
const app = new Hono().basePath('/api');
await ap.mountMcp(app, { endpoint: '/api/mcp' });
```

## Standalone — its own port, or stdio

Set a transport explicitly and `init()` starts the server:

```ts
createApcore({
  mcp: {
    transport: 'streamable-http',
    host: '0.0.0.0',
    port: 8000,
    explorer: true,
  },
});
```

`transport: 'stdio'` takes over the process's stdio, which is right for a
CLI-launched MCP server and wrong for a web process — use `mountMcp()` there.

`APCORE_TRANSPORT`, `APCORE_HOST`, and `APCORE_PORT` supply the defaults for
`ApcoreMcpService.start()`, but they do **not** make `init()` start a server;
only an explicit `mcp.transport` does. Otherwise setting an environment variable
in an unrelated process would hijack stdio.

## Options

Options are forwarded to `apcore-kit/mcp`.

| Field | Type | Description |
| --- | --- | --- |
| `transport` | `'stdio' \| 'streamable-http' \| 'sse'` | Standalone transport |
| `host` / `port` | `string` / `number` | Bind address for HTTP transports |
| `name` / `version` | `string` | Server identity in the MCP handshake |
| `explorer` | `boolean` | Tool Explorer web UI |
| `explorerPrefix` | `string` | Default `/explorer` |
| `allowExecute` | `boolean` | Allow executing tools from the Explorer |
| `explorerTitle` / `explorerProjectName` / `explorerProjectUrl` | `string` | Explorer branding |
| `tags` / `prefix` | `string[]` / `string` | Expose only matching modules |
| `validateInputs` | `boolean` | Enforce input schemas on every call |
| `logLevel` | `'DEBUG' … 'CRITICAL'` | Suppress console output below this level |
| `authenticator` | `Authenticator` | JWT or a custom strategy |
| `requireAuth` | `boolean` | Reject unauthenticated requests (default true when an authenticator is set) |
| `exemptPaths` | `string[]` | Default `["/health", "/metrics"]` |
| `metricsCollector` | `MetricsExporter \| true` | Enables `/metrics` |
| `observability` | flag | Metrics **and** usage observers, plus `/usage` |
| `outputFormat` | `'json' \| 'csv' \| 'jsonl'` | Built-in result serialisation |
| `outputFormatter` | function | Custom result-to-text formatting |
| `redactOutput` | `boolean` | Redact sensitive fields (default true) |
| `trace` | `boolean` | Attach the pipeline trace to responses |
| `approvalHandler` / `approvalStore` / `approvalNotify` | | The approval gate |
| `dynamic` | `boolean` | Announce tool-list changes as modules are registered |
| `async` | boolean or options | Enable/configure the SDK Async Task Bridge (`enabled`, `maxConcurrent`, `maxTasks`) |
| `onStartup` / `onShutdown` | callbacks | Standalone lifecycle hooks |

The MCP bridge keeps runtime input schemas independent of OpenAI strict
conversion, so optional fields and explicit nulls retain their declared
meaning. Modern clients receive output schemas and structured content derived
from redacted JSON output; Streamable HTTP requests must send the negotiated
`mcp-protocol-version` header. The retired `mcpAcl`, `mcpMiddleware`, and
`strategy` options are rejected. See the [SDK upgrade notes](../sdk-upgrade.md).

## JWT authentication

```ts
import { JWTAuthenticator, getCurrentIdentity } from 'apcore-kit/mcp';

createApcore({
  mcp: {
    authenticator: process.env.JWT_SECRET
      ? new JWTAuthenticator({ secret: process.env.JWT_SECRET })
      : undefined,
  },
});
```

Inside a tool handler, `getCurrentIdentity()` returns the authenticated caller:

```ts
handler: () => ({ items: store.list(), caller: getCurrentIdentity()?.id ?? 'anonymous' })
```

The Explorer UI and `/health` stay exempt so the page still loads; paste a token
into the Explorer's **Authorization** field to execute tools as that identity.

An unauthenticated MCP call reaches the Executor with **no identity at all**,
which the ACL evaluates as the caller `@external` — not `"anonymous"`. Write ACL
rules accordingly; see [Context and ACL](./context-and-acl.md).

## OpenAI tools

```ts
const tools = await ap.toOpenaiTools({ tags: ['todo'] });
```

OpenAI function names cannot contain dots, so `apcore-kit/mcp/openai`
normalises the module ID separator: `todo.list` becomes `todo-list`. Strict
export validates schemas through the shared `openai_strict` validator and
throws `BINDING_STRICT_SCHEMA_INCOMPATIBLE` for unsupported features; pass
`{ strict: false }` for permissive conversion.

## Service API

| Member | Description |
| --- | --- |
| `start(overrides?)` | Run a standalone server; overrides apply to this call |
| `asyncServe(options?)` | Build the embeddable app; repeated calls return the same one |
| `stop()` | Close the embedded app and mark the service stopped |
| `restart()` | `stop()` then `start()` |
| `toOpenaiTools(options?)` | OpenAI-compatible definitions |
| `isRunning` / `app` / `toolCount` | State, honouring the `tags` / `prefix` filters |
