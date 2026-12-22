# Feature overview

`hono-apcore` connects a [Hono](https://hono.dev) application to the apcore
ecosystem: your handlers become apcore **modules**, and those modules are served
to AI clients over MCP, to humans over a CLI, and to other agents over A2A.

## Architecture

```
                        ┌──────────────────────────────────────────────┐
   defineTool()         │            HonoApcore                        │
   defineToolset()  ───▶│                                              │
                        │  ApcoreRegistry ──▶ Registry (apcore-kit/core)│
   HonoRouteScanner ───▶│  ApcoreExecutor ──▶ Executor (governed 11-step)│
   (app.routes)         │                     └─ Authorizer / ACL       │
                        │                     └─ AuditSink              │
   ApBindingLoader  ───▶│                     └─ ApprovalHandler        │
   (bindings.yaml)      └───────────┬──────────────────────────────────┘
                                     │
              ┌──────────────────────┼──────────────────────┐
              ▼                      ▼                      ▼
      ApcoreMcpService        ApcoreCliService       ApcoreA2aService
     (apcore-kit/mcp)     (apcore-kit/cli/embedded) (apcore-kit/a2a)
              │
       mountMcp(app) ──▶  /mcp  /explorer  /health  on the Hono app itself
```

Three things feed the registry, one governed Executor evaluates every call, and
the surfaces are read-only consumers of what is registered. Network surfaces
(MCP over HTTP/SSE and A2A) compile a live Core `BoundEntry` from the app's
authorizer, audit sink, approval handler, and typed extensions.

## The pieces

| Module | Responsibility |
| --- | --- |
| `core/apcore.ts` | `HonoApcore` (portable core) — construction, `init()`, governance options, lifecycle hooks |
| `core/apcore.node.ts` | Node entry — ACL authorizer conversion, Config settings, MCP/CLI/A2A, disk bindings |
| `core/registry.ts` | `ApcoreRegistry` — registration, serialisation, bounded extension discovery |
| `core/executor.ts` | `ApcoreExecutor` — `call()`, `stream()`, `validate()`, `callWithTrace()`, `BoundEntry` compilation |
| `core/middleware.ts` | The `apcore()` Hono middleware and its accessors |
| `tools/define-tool.ts` | `defineTool` / `defineToolset` and the conversion to `ScannedModule` |
| `scanners/hono-route-scanner.ts` | Route table → modules that replay through `app.request()` |
| `context/hono-context.factory.ts` | Request → apcore `Context` |
| `schema/` | The TypeBox / Zod / JSON Schema adapter chain |
| `bridge/binding-loader.ts` | YAML bindings → modules |
| `output/yaml-writer.ts` | Modules → YAML bindings |
| `mcp/`, `cli/`, `a2a/` | The three optional surfaces |
| `config.ts` | The canonical `APCORE_*` settings |
| `cli.ts` | The `hono-apcore` binary |

## Dependencies

**Required peers:**

- `apcore-js` (`^0.35.0`) — Core runtime shared with `apcore-kit`
- `apcore-kit` (`^0.3.0`) — unified Kit: `core`, `config`, `ops`, `toolkit`,
  and the `mcp`/`mcp/openai`/`cli`/`a2a` surfaces
- `hono` (`>=5.0.0`) — types only in the library; the app supplies the runtime

**Regular dependency:**

- `js-yaml` — bindings parsing and YAML output

**Optional peers (Option B)** — loaded lazily, only when the matching surface
is used:

- MCP: `@modelcontextprotocol/sdk`, `@modelcontextprotocol/node`,
  `@modelcontextprotocol/server`, `express`, `ajv`, `jsonwebtoken`,
  `mcp-embedded-ui`, plus `js-yaml`
- A2A: `@a2a-js/sdk`, `express`, `jsonwebtoken`, plus `js-yaml`
- CLI: `commander`, `ajv`, `@sinclair/typebox`, `string-width`,
  `wrap-ansi`, plus `js-yaml`
- `@hono/node-server` — `mountMcp()` needs its `HttpBindings`
- `@sinclair/typebox`, `zod` — schema dialects (detected structurally; never
  imported by the schema adapters)

That split is deliberate. `apcore-kit/mcp` reaches for `node:http`, so a static
import would break a Workers, Deno, or Bun build of an app that never touches
the MCP surface. The package ships two entries: the Node entry in
`src/index.ts` keeps the optional surfaces behind `await import(...)` inside a
service method, and the edge entry in `src/edge.ts` omits them entirely. The
`browser`, `worker`, and `workerd` export conditions select the edge entry;
CI bundles both entries with esbuild and fails on `node:http`, `node:*`, or
optional-surface leaks.

## Lifecycle

```ts
const ap = createApcore({ tools, routes, mcp });   // 1. construct

app.use('*', apcore(ap));                          // 2. install the middleware

await ap.init(app);                                // 3. register + scan
await ap.mountMcp(app);                            // 4. mount MCP (optional)

serve({ fetch: app.fetch, port: 3000 });           // 5. listen
```

`init()` runs, in order:

1. bounded extension discovery when `extensionsDir` or `config.extensions.root` /
   `extensions.roots` is set
2. `options.tools` registered
3. `options.bindings` loaded
4. the app's routes scanned, if an app was passed
5. the A2A server started, if `a2a.port` was set
6. the MCP server started, if `mcp.transport` was set explicitly

Surfaces start last so that every module is registered before a client can list
the tools. `init()` is idempotent — a second call awaits the first rather than
registering twice — and `ready()` awaits an in-flight one. With
`APCORE_ENABLED=false` the whole sequence is skipped.

## Where to go next

- [Tool definition](./tool-definition.md)
- [Route scanner](./route-scanner.md)
- [MCP integration](./mcp-server-integration.md)
- [Schema extraction](./schema-extraction.md)
- [Context and ACL](./context-and-acl.md)

## SDK compatibility

The current integration targets **apcore-js 0.35.0** and **apcore-kit 0.3.0**
on Node.js 22.12+ and Hono 5.0.3. The split packages `apcore-toolkit`,
`apcore-mcp`, `apcore-cli`, and `apcore-a2a` are retired. See the
[upgrade notes](../sdk-upgrade.md) for behavior changes, migration rules,
and the division between upstream behavior and Hono adapter responsibilities.
