# hono-apcore

Hono adapter for the [apcore](https://github.com/aiperceivable/apcore-typescript)
AI-Perceivable module ecosystem. Turn a Hono app into
[MCP](https://modelcontextprotocol.io/) tools and OpenAI-compatible function
definitions — either by declaring tools explicitly, or by scanning the routes
you already have.

## Features

- **Two ways in** — declare tools with `defineTool()` / `defineToolset()`, or scan your existing routes with zero code changes
- **Route replay** — a scanned route becomes a module that calls back through `app.request()`, so middleware, validators, and error handlers all still run
- **One port** — `mountMcp()` serves the MCP endpoint, the Tool Explorer, and `/health` from the same Hono app
- **Annotation inference** — `GET` → readonly + cacheable, `PUT` → idempotent, `DELETE` → destructive (RFC 9110 safe-method semantics)
- **Multi-schema** — TypeBox, Zod 3, Zod 4, and plain JSON Schema, auto-detected through a priority chain
- **Context, ACL, and identity** — the `apcore()` middleware builds a per-request apcore `Context` with W3C trace propagation, so ACL rules govern your routes too
- **Runtime-agnostic core** — the `browser` / `worker` / `workerd` export conditions resolve to `hono-apcore/edge`, a core-only entry with no MCP, CLI, A2A, YAML file I/O, or static `node:*` imports; CI bundles it on every push
- **CLI** — `hono-apcore scan | serve | export` works against a plain Hono app
- **YAML bindings** — register modules declaratively, without touching source

## Installation

```bash
npm install hono-apcore hono apcore-js apcore-kit
```

`apcore-js` (`^0.35.0`) and `apcore-kit` (`^0.3.0`) are required peers, so the
host and the unified APCore Kit share one Core copy. Optional peers follow
Option B — install only the ones for the surfaces you use:

```bash
# MCP surface + Tool Explorer (apcore-kit/mcp)
npm install @modelcontextprotocol/sdk@1.32.2 @modelcontextprotocol/node@2.1.2 \
  @modelcontextprotocol/server@2.4.0 express ajv jsonwebtoken js-yaml mcp-embedded-ui

# A2A surface (apcore-kit/a2a)
npm install @a2a-js/sdk express jsonwebtoken js-yaml

# CLI surface (apcore-kit/cli)
npm install commander ajv @sinclair/typebox string-width wrap-ansi js-yaml

# mountMcp() on the Node runtime
npm install @hono/node-server

# Schema dialects (detected structurally; optional)
npm install @sinclair/typebox zod
```

**Requirements:** Node.js >= 22.12, Hono >= 5 (tested with Hono 5.0.3),
`apcore-js` ^0.35.0, and `apcore-kit` ^0.3.0. The retired split packages
(`apcore-toolkit`, `apcore-mcp`, `apcore-cli`, `apcore-a2a`) are no longer
used. See [SDK upgrade notes](./docs/sdk-upgrade.md) for the migration and
governance rules.

## Quick start

### 1. Declare some tools

```ts
// todo.tools.ts
import { Type } from '@sinclair/typebox';
import { defineToolset } from 'hono-apcore';

export const todoTools = defineToolset({
  namespace: 'todo',
  description: 'Todo list management',
  tags: ['todo'],
  tools: {
    list: {
      description: 'List all todos, optionally filtered by status',
      inputSchema: Type.Object({ done: Type.Optional(Type.Boolean()) }),
      annotations: { readonly: true, idempotent: true },
      handler: (inputs) => ({ todos: store.list(inputs.done as boolean | undefined) }),
    },
    add: {
      description: 'Add a new todo item',
      inputSchema: Type.Object({ title: Type.String() }),
      annotations: { readonly: false },
      handler: (inputs) => ({ todo: store.add(String(inputs.title)) }),
    },
  },
});
```

### 2. Wire it into the app

```ts
// app.ts
import { Hono } from 'hono';
import { InMemoryAuditSink } from 'apcore-kit/core';
import { JWTAuthenticator } from 'apcore-kit/mcp';
import { ACL, apcore, createApcore } from 'hono-apcore';
import { todoTools } from './todo.tools.js';

export const ap = createApcore({
  tools: todoTools,
  // Network MCP serves under fail-closed governance with verified identity.
  acl: new ACL(
    [{ callers: ['*'], targets: ['todo.list', 'todo.add'], effect: 'allow', description: 'demo' }],
    'deny',
  ),
  auditSink: new InMemoryAuditSink(),
  mcp: {
    name: 'my-app',
    explorer: true,
    allowExecute: true,
    authenticator: new JWTAuthenticator({ key: process.env.JWT_SECRET ?? 'change-me' }),
  },
});

export const app = new Hono();
app.use('*', apcore(ap));
app.get('/todos', (c) => c.json(store.list()));
```

### 3. Boot

```ts
// main.ts
import { serve } from '@hono/node-server';
import { app, ap } from './app.js';

await ap.init(app);              // register tools + scan routes
await ap.mountMcp(app);          // mount /mcp, /explorer, /health

serve({ fetch: app.fetch, port: 3000 });
```

Your app now answers:

- **REST** at `http://localhost:3000/todos`
- **MCP** at `http://localhost:3000/mcp`
- **Tool Explorer** at `http://localhost:3000/explorer/`

## Two ways to expose a capability

### `defineTool()` — explicit tools

The Hono counterpart to NestJS's `@ApTool` decorator. Hono has no classes or DI
container to decorate, so a tool is a plain object that carries its own
metadata and handler.

```ts
import { defineTool } from 'hono-apcore';

const sendEmail = defineTool({
  namespace: 'email',
  name: 'send',                 // -> module id "email.send"
  description: 'Send an email',
  inputSchema: Type.Object({ to: Type.String(), body: Type.String() }),
  outputSchema: Type.Object({ messageId: Type.String() }),
  annotations: { readonly: false, destructive: false, requiresApproval: true },
  tags: ['email'],
  params: { to: 'Recipient address' },   // merged into the schema descriptions
  handler: async (inputs, context) => mailer.send(inputs, context),
});
```

| Field | Notes |
| --- | --- |
| `id` | Used verbatim. Otherwise `"<namespace>.<name>"`, with `name` snake-cased |
| `inputSchema` / `outputSchema` | TypeBox, Zod, or plain JSON Schema |
| `annotations` | Partial SDK annotations, including `discoverable` and `extra` |
| `metadata` / `display` / `version` | SDK metadata (including `async: true`), sparse surface display overlay, module version |
| `params` | Per-parameter prose merged into the input schema. JavaScript cannot read a function's leading comments at run time the way Python reads a docstring, so this is explicit |
| `handler` | `(inputs, context) => result`. A non-object result is wrapped as `{ result }` |

### Route scanning — zero-intrusion tools

Point the scanner at an app and every route becomes a module that replays it
in-process through `app.request()`:

```ts
const ap = createApcore({
  routes: {
    excludePaths: ['/health', '/mcp*', '/explorer*'],
    modulePrefix: 'api',
  },
});

await ap.init(app);   // -> api.todos.list, api.todos.get, api.todos.create, …
```

Module IDs come from the path and the HTTP verb:

| Route | Module ID | Inferred annotations |
| --- | --- | --- |
| `GET /todos` | `todos.list` | `readonly`, `cacheable` |
| `GET /todos/:id` | `todos.get` | `readonly`, `cacheable` |
| `POST /todos` | `todos.create` | — |
| `PUT /todos/:id` | `todos.update` | `idempotent` |
| `DELETE /todos/:id` | `todos.delete` | `destructive` |

The generated input schema carries one required string property per path
parameter, plus a free-form `query` object (GET/DELETE) or `body` object
(POST/PUT/PATCH). Override any of it per route:

```ts
routes: {
  overrides: {
    'GET /todos': {
      id: 'todo.all',
      description: 'Every todo, newest first',
      inputSchema: Type.Object({ done: Type.Optional(Type.Boolean()) }),
      annotations: { readonly: true, idempotent: true },
    },
    'DELETE /admin/wipe': { skip: true },
  },
}
```

Because execution goes back through `app.request()`, an AI call runs the *same*
code path as an HTTP call — auth middleware, validators, error handlers and all.
Identity and W3C trace headers from the apcore `Context` are forwarded onto the
replayed request.

## API reference

### `createApcore(options)`

Returns a `HonoApcore` — the Registry, the Executor, and every surface hang off
it.

```ts
createApcore({
  config?: Config,                // shared Kit config, including extension roots
  executorOptions?: {
    approvalHandler?: ApprovalHandler,
    policy?: ExecutionPolicy,
    normalizers?: readonly InputNormalizer[],
    admissionGuards?: readonly AdmissionGuard[],
    resourceFactories?: readonly ResourceFactory[],
    unitOfWorkFactory?: UnitOfWorkFactory,
    outcomeObservers?: readonly OutcomeObserver[],
    clock?: Clock,
  },
  extensionsDir?: string | null,   // scanned by the bounded toolkit discoverer
  acl?: ACL,                       // wrapped in ACLAuthorizer for the governed Executor
  authorizer?: Authorizer,         // custom Core Authorizer (wins over acl)
  auditSink?: AuditSink,           // governed intent/outcome audit records
  auditFailurePolicy?: 'fail_closed' | 'fail_open',
  approvalHandler?: ApprovalHandler,
  auditDisabled?: boolean,         // defaults to true when no auditSink is given
  localZeroConfig?: boolean,       // defaults to true when no authorizer is given
  bindings?: string,               // YAML bindings file loaded during init()
  tools?: ApToolDefinition[],      // registered during init()
  routes?: RouteScanOptions,       // route-scanner configuration
  settings?: Partial<ApcoreSettings>,  // overrides for the APCORE_* settings
  mcp?: ApcoreMcpOptions,          // presence enables the MCP surface
  cli?: ApcoreCliOptions,          // presence enables the CLI surface
  a2a?: ApcoreA2aOptions,          // presence enables the A2A surface
})
```

The governed 0.35 `Executor` has one fixed 11-step pipeline. `Middleware`,
`ExecutionStrategy`, `PipelineEngine`, and `addStepMiddleware()` are retired;
custom behavior goes through `Normalizer`, `AdmissionGuard`, `ResourceFactory`,
`UnitOfWorkFactory`, `OutcomeObserver`, `Authorizer`, `ApprovalHandler`, and
`AuditSink`. Declaring `middleware`, `mcp.middleware`, `pipeline`, or
`mcp.pipeline` in `config` fails startup with `CONFIG_INVALID`.

| Method | Description |
| --- | --- |
| `init(app?, routeOptions?)` | Discover, register tools and bindings, scan routes, start standalone surfaces. Idempotent |
| `ready()` | Await an in-flight `init()` |
| `registerTool(tool)` / `registerTools(tools)` | Register tool definitions at run time |
| `registerMethod(opts)` / `registerObject(opts)` | Register the methods of a plain service object |
| `scanRoutes(app, opts?)` | Scan and register an app's routes |
| `routeOptions` | The merged route-scan options this instance would use |
| `loadBindings(path?, resolver?)` | Load a YAML bindings file |
| `mountMcp(app, opts?)` | Mount `/mcp`, the Explorer, and `/health` into the app |
| `toOpenaiTools(opts?)` | OpenAI-compatible function definitions |
| `close()` | Shut down the MCP and A2A surfaces |

The executor also exposes `callWithTrace(id, inputs?, context?)` and
`addOutcomeObserver(observer)`. There are no named strategies. `config` is
passed to the Kit discovery/settings layers; an explicitly configured
`extensions.root` or `extensions.roots` is discovered during `init()` through
`apcore-kit/toolkit`'s bounded filesystem discoverer (extension files use
explicit `default` or `module` exports).

### `apcore(instance | options, middlewareOptions?)`

Hono middleware that puts the instance and a per-request apcore `Context` on the
Hono context.

```ts
app.use('*', apcore(ap));

app.get('/orders', async (c) =>
  c.json(await getApcore(c).executor.call('orders.list', {}, getApcoreContext(c))),
);
```

The variable map is augmented, so `c.get('apcore')` and `c.get('apcoreContext')`
are typed too. Pass `{ skipContext: true }` on routes that never call modules,
or `{ contextFactory }` to plug in real authentication.

### `HonoContextFactory`

Builds the apcore `Context` from a Hono context, a `Request`, or bare `Headers`.

Identity resolution, in order: `x-user-id` → `Authorization: Bearer …` (identity
id `"bearer"`) → a bare `x-roles` header (a demo shortcut) → anonymous. A
`traceparent` header supplies the trace id; `x-correlation-id` (or
`x-request-id`) lands in `context.data`.

```ts
new HonoContextFactory({
  resolveIdentity: (headers) => identityFromSession(headers),  // wins over the above
  data: (headers) => ({ tenant: headers.get('x-tenant') }),
});
```

### MCP

`ApcoreMcpService` runs the MCP server two ways.

**Embedded** — one process, one port:

```ts
await ap.mountMcp(app, { endpoint: '/mcp', explorer: true, allowExecute: true });
```

This needs the raw Node request and response objects that `@hono/node-server`
exposes on `c.env`, so it is Node-only; a mounted handler on another runtime
answers `501` with that explanation. `endpoint` must be the path as the HTTP
server sees it — include the prefix if the app sits under a `basePath`.

**Standalone** — a separate port, or stdio for a CLI-launched server:

```ts
createApcore({ mcp: { transport: 'streamable-http', host: '0.0.0.0', port: 8000 } });
// init() starts it, because `transport` was set explicitly
```

Key MCP options:

| Field | Type | Description |
| --- | --- | --- |
| `transport` | `'stdio' \| 'streamable-http' \| 'sse'` | Standalone transport. Setting it makes `init()` start the server |
| `host` / `port` | `string` / `number` | Bind address for HTTP transports |
| `name` / `version` | `string` | Server identity |
| `explorer` / `explorerPrefix` / `allowExecute` | | Tool Explorer web UI |
| `authenticator` / `requireAuth` / `exemptPaths` | | JWT or custom auth |
| `tags` / `prefix` | | Expose only matching modules |
| `validateInputs` | `boolean` | Enforce input schemas on every call |
| `observability` | | Metrics + usage Step 11 observers and their endpoints |
| `outputFormat` / `outputFormatter` / `redactOutput` / `trace` | | Result serialisation |
| `approvalHandler` / `approvalStore` / `approvalNotify` | | Approval gate for destructive tools |
| `async` / `dynamic` | | Async Task Bridge controls and dynamic tool-list updates |

Network transports (`streamable-http`, `sse`, and embedded HTTP via
`mountMcp()`) require an `authenticator` plus fail-closed governance: an
`acl`/`authorizer` and a real `auditSink` on `createApcore()`. The service
compiles a live Core `BoundEntry` from that governance for the surface.
`stdio` remains a local single-principal transport. The retired `mcpAcl`,
`mcpMiddleware`, and `strategy` options are rejected — configure governance on
`createApcore()` instead.

### Schema adapters

Schemas are auto-detected and converted through a priority chain:

| Adapter | Priority | Input |
| --- | --- | --- |
| `TypeBoxAdapter` | 100 | `@sinclair/typebox` schemas |
| `ZodAdapter` | 50 | Zod 3 (`_def.typeName`) and Zod 4 (`_zod.def.type`) |
| `JsonSchemaAdapter` | 30 | Plain JSON Schema objects |

Detection is structural — neither TypeBox nor Zod is imported at run time — so
whichever the host app installs (or neither) is fine. Register your own with
`SchemaExtractor.registerAdapter()`.

### YAML bindings

Register modules without touching source:

```yaml
spec_version: "1.0"
bindings:
  - module_id: email.send
    target: EmailService.send
    description: Send an email
    input_schema:
      type: object
      properties:
        to: { type: string }
    output_schema:
      type: object
      properties:
        sent: { type: boolean }
    tags: [email, mutate]
    annotations:
      readonly: false
```

```ts
import { resolverFromObjects } from 'hono-apcore';

await ap.loadBindings('./bindings.yaml', resolverFromObjects({ EmailService: mailer }));
```

Going the other way, `writeBindingsFile()` serialises scanned modules back out —
which is what `hono-apcore scan --format yaml` does. The toolkit parser rejects
unknown document/entry keys and one-sided inline schema pairs. Supply both
schemas or neither; move custom entry data into `metadata`. YAML annotations
use snake_case (`requires_approval`); TypeScript tool annotations use camelCase
(`requiresApproval`).

### CLI

```bash
hono-apcore scan   ./src/app.ts            # print the modules a scan would produce
hono-apcore scan   ./src/app.ts --format yaml --out bindings.yaml
hono-apcore serve  ./src/app.ts --transport http --port 8000 --explorer
hono-apcore export ./src/app.ts --out tools.json
```

The entry is `path[:export]`; the export defaults to `default`, then `app`. If
the module exports a `HonoApcore` under **any** name, its configuration — route
filters, module prefix, MCP options — is honoured, so `scan` reports exactly the
modules the app itself registers; CLI flags override it. An entry with no
instance still works, so `serve` runs against an app that has never heard of
apcore. TypeScript entries need a loader:

```bash
npx tsx node_modules/.bin/hono-apcore scan ./src/app.ts
```

The optional `ap.cli.createProgram()` builds an embedded CLI program over the
application's Registry and governed Executor. CLI calls share the Executor's
authorizer, audit, policy, typed extensions, and approval handler; when the
host has no approval handler, the service binds a terminal approval bridge
that honors `--yes` and `--approval-timeout`. With a governed executor
`--strategy` only accepts `standard`/`governed`.

### Configuration (`APCORE_*`)

The canonical settings every apcore integration implements, read from the
environment and overridable via `settings`:

| Variable | Type | Default | Purpose |
| --- | --- | --- | --- |
| `APCORE_ENABLED` | bool | `true` | Master switch — `false` makes `init()` a no-op |
| `APCORE_DEBUG` | bool | `false` | Verbose logging / introspection |
| `APCORE_SCANNERS` | list | `["auto"]` | Enabled scanner identifiers |
| `APCORE_INCLUDE_PATHS` | list | `[]` | Route patterns to include (empty = all) |
| `APCORE_EXCLUDE_PATHS` | list | `[]` | Route patterns to exclude |
| `APCORE_MODULE_PREFIX` | str | `""` | Prefix prepended to generated module IDs |
| `APCORE_AUTH_ENABLED` | bool | `false` | Require auth for MCP/A2A endpoints |
| `APCORE_AUTH_STRATEGY` | str | `"bearer"` | `bearer` / `session` / `custom` |
| `APCORE_TRANSPORT` | str | `"stdio"` | MCP transport: `stdio` / `http` / `sse` |
| `APCORE_HOST` | str | `"0.0.0.0"` | Bind address when the transport is not stdio |
| `APCORE_PORT` | int | `8808` | Bind port when the transport is not stdio |

### Entry points and edge builds

`hono-apcore` ships two entries:

| Entry | Contents |
| --- | --- |
| `hono-apcore` (Node default) | Core, MCP, CLI, A2A, YAML bindings loaded from disk |
| `hono-apcore/edge` | Core only: tools, route scanning, context, schema (`apcore-kit/core` + `apcore-kit/toolkit/browser`) |

Bundlers honouring the `browser`, `worker`, or `workerd` condition get
`hono-apcore/edge` from the bare `hono-apcore` specifier automatically. If your
bundler does not apply those conditions (some Deno/Bun setups), import the
subpath explicitly:

```ts
import { createApcore, defineTool } from 'hono-apcore/edge';
```

The edge entry deliberately excludes the optional MCP, CLI, and A2A surfaces,
file-backed YAML bindings, and the Node-only `ACL` / `ACLAuthorizer` / `Config`
/ `registerSysModules` re-exports. The Node entry re-exports `ACL`,
`ACLAuthorizer`, `Config`, and `registerSysModules`. Import other symbols from
their Kit subpaths:

```ts
import { JWTAuthenticator, getCurrentIdentity } from 'apcore-kit/mcp';
import { createCli } from 'apcore-kit/cli/embedded';
import { A2AClient } from 'apcore-kit/a2a';
```

Surface subpaths are also available: `hono-apcore/mcp`, `hono-apcore/cli`, and
`hono-apcore/a2a`.

CI bundles both `dist/edge.js` and a consumer importing `hono-apcore` with
browser conditions, and fails if the entry chunk or any lazy chunk reaches
`node:http` / `node:https` or an optional apcore peer.

The edge bundle has no `node:*` imports and only reaches `apcore-kit/core` plus
`apcore-kit/toolkit/browser`. Extension discovery (`ApcoreRegistry.discover()`
/ `extensionsDir`) lazily loads `apcore-kit/toolkit` in Node and is never
reached by the edge entry.

## Examples

| Example | Shows |
| --- | --- |
| [`examples/demo`](./examples/demo) | Full app: hand-written tools *and* route scanning, JWT, ACL, system modules, Docker |
| [`examples/acl_demo`](./examples/acl_demo) | Routes governed by apcore ACL — `orders.delete` for admins only |

```bash
pnpm install && pnpm build
cd examples/demo && pnpm install && pnpm dev
```

## Detailed documentation

- [Feature overview](./docs/features/overview.md) — architecture and dependency graph
- [Tool definition](./docs/features/tool-definition.md) — `defineTool`, `defineToolset`, module IDs
- [Route scanner](./docs/features/route-scanner.md) — how routes become modules, and what replay costs
- [MCP integration](./docs/features/mcp-server-integration.md) — embedded vs standalone, the Node bridge
- [Schema extraction](./docs/features/schema-extraction.md) — the adapter chain and custom adapters
- [Context and ACL](./docs/features/context-and-acl.md) — identity, tracing, and governing routes

## Scripts

| Command | Description |
| --- | --- |
| `pnpm build` | Compile TypeScript |
| `pnpm dev` | Watch-mode compilation |
| `pnpm test` | Run the test suite (vitest) |
| `pnpm test:coverage` | Tests with coverage (90% thresholds) |
| `pnpm typecheck` | Type-check without emitting |
| `pnpm check:edge` | Bundle the edge entry and reject Node-only or optional-peer leaks |
| `pnpm lint` | Lint source and tests |

## License

Apache-2.0
