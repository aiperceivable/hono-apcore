# SDK upgrade assessment

This release migrates `hono-apcore` from the split APCore packages to the
unified APCore Kit SDK paired with Core 0.35. The package version remains
unchanged; these changes are recorded under Unreleased in the CHANGELOG.

| Package | Previously locked | Now |
| --- | --- | --- |
| apcore-js | 0.32.3 | 0.35.0 |
| apcore-kit | — (split) | 0.3.0 |
| apcore-toolkit | 0.14.2 | retired → `apcore-kit/toolkit` / `toolkit/browser` |
| apcore-mcp | 0.23.5 | retired → `apcore-kit/mcp` / `mcp/openai` |
| apcore-cli | 0.12.7 | retired → `apcore-kit/cli` / `cli/embedded` |
| apcore-a2a | 0.8.5 | retired → `apcore-kit/a2a` |

Toolchain refreshed to the latest compatible releases:

| Dependency | Version |
| --- | --- |
| hono | 5.0.3 (requires Node >= 22.12) |
| @hono/node-server | 2.1.13 |
| @modelcontextprotocol/sdk / node / server | 1.32.2 / 2.1.2 / 2.4.0 (Kit peer pins) |
| @a2a-js/sdk | 1.3.0 |
| zod | 4.6.7 |
| typescript | 7.1.2 |
| vitest / @vitest/coverage-v8 | 5.1.2 |
| esbuild | 0.28.2 |
| tsx | 4.23.16 |
| js-yaml | 4.3.3 (`apcore-kit` peer range `^4.3.2`; 5.6.1 is outside the Kit peer contract) |
| express | 5.3.0 |
| ajv | 8.20.0 |
| commander / string-width / wrap-ansi | 12.1.0 / 7.2.0 / 9.0.2 (Kit peer ranges) |
| jsonwebtoken / mcp-embedded-ui | 9.0.3 / 0.5.2 |

`apcore-js` and `apcore-kit` are required peer dependencies with overlapping
ranges (`>=0.35.0 <0.36.0` and `>=0.3.0 <0.4.0`) so the host and Kit resolve a
single Core copy. The Option B peer packages of the Kit subpaths actually used
by this package are declared as optional peers and installed for development
and tests. `apcore-js` Core imports use `apcore-kit/core` consistently, so the
Kit Core re-export is the single runtime identity.

Node.js >= 22.12 is required by Hono 5 and Vitest 5. Hono 5 needed no source
changes to the adapter's route scanning or middleware; the existing Hono
`Context`/`MiddlewareHandler` surface remains compatible. TypeScript 7 removed
`baseUrl`, so `tsconfig.json` relies on `paths` without it.

## Required adapter changes

### Imports and package layout

- `apcore-js` → `apcore-kit/core`
- `apcore-js` `ACL`/`Config` → `apcore-kit/config` (`ACLAuthorizer`, `ACLRuleError` also live here)
- `registerSysModules` → `apcore-kit/ops`
- `apcore-toolkit/browser` → `apcore-kit/toolkit/browser` (edge-safe)
- `apcore-toolkit` → `apcore-kit/toolkit` (Node-only formatting/discovery)
- `apcore-mcp` → `apcore-kit/mcp`; `toOpenaiTools` → `apcore-kit/mcp/openai`
- `apcore-cli` → `apcore-kit/cli` / `apcore-kit/cli/embedded`
- `apcore-a2a` → `apcore-kit/a2a`

The edge entry re-exports only `apcore-kit/core` and
`apcore-kit/toolkit/browser`. `ACL`, `ACLAuthorizer`, `Config`, and
`registerSysModules` are Node-entry re-exports (with `ACLAuthorizer` newly
exported). `check:edge` now matches the package's own `dist/index.js` and
`dist/edge.js` inputs and also rejects `apcore-kit/dist/{mcp,cli,a2a}` leaks.

### Governed Executor, authorizer, approval, and audit

Core 0.35 has one fixed 11-step governed Executor. `createApcore()` now wires:

- `acl` → `ACLAuthorizer` (Node entry) or an edge-safe structural ACL adapter
- `authorizer` → a custom Core `Authorizer` (takes precedence over `acl`)
- `auditSink` / `auditFailurePolicy` → governed intent and outcome records
- `approvalHandler` → 3-method Core `ApprovalHandler`
  (`requestApproval`, `verifyApproval`, `consumeApproval`)
- `executorOptions` → `policy`, `normalizers`, `admissionGuards`,
  `resourceFactories`, `unitOfWorkFactory`, `outcomeObservers`, `clock`,
  `settings`, and the other governed Executor options

Defaults follow Core/Kit host composition: when no authorizer is supplied the
executor runs in `localZeroConfig` mode; audit writes are disabled when no
`auditSink` is supplied. Supplying an `auditSink` enables fail-closed audit;
supplying an authorizer without an audit sink still enforces authorization
while disabling audit writes. Network surfaces require both a non-permissive
authorizer and a real audit sink.

Retired configuration keys `middleware`, `mcp.middleware`, `pipeline`, and
`mcp.pipeline` fail startup with `CONFIG_INVALID` (including empty arrays/null
declarations). The retired `middleware` JS option throws `CONFIG_INVALID`, and
MCP's `mcpAcl`, `mcpMiddleware`, and `strategy` options are rejected.

Removed/retired API mappings:

| Retired adapter API | Replacement |
| --- | --- |
| `options.middleware` / `Middleware` classes | `authorizer`, `approvalHandler`, `auditSink`, typed extensions in `executorOptions` |
| `executorOptions.strategy` / named strategies | fixed governed pipeline |
| `ap.executor.callWithTrace(..., { strategy })` | `callWithTrace(moduleId, inputs?, context?)` |
| `ap.executor.addStepMiddleware(...)` | `addOutcomeObserver(observer)` |
| `executorOptions.toggleState` / `eventEmitter` | host `ops`/`runtime` components or Core observers |
| `mcp.mcpAcl` / `mcp.mcpMiddleware` / `mcp.strategy` | governance configured on `createApcore()` |
| `Config` pipeline/middleware declarations | rejected with `CONFIG_INVALID` |

Core's `FunctionModule` accepts authored JSON Schema directly and converts it
to TypeBox at validation time. The adapter now keeps those schemas intact
rather than pre-converting them, so MCP/OpenAI conversion and the shared
`openai_strict` validator see the original schema.

### CLI

`ApcoreCliService` uses `apcore-kit/cli/embedded` with the supplied Registry
and governed Executor. The old signature bridge (`setAcl`,
`setApprovalHandler`, `currentStrategy`, strategy factories) is gone. When the
host executor has no approval handler, the service binds a 3-method terminal
approval bridge driven by Commander `preAction`/`postAction` hooks so `--yes`
and `--approval-timeout` remain invocation-scoped and application calls outside
the CLI still require approval. Host-supplied approval handlers are preserved.
`--strategy` on a governed executor only accepts `standard`/`governed`.

### MCP and A2A

- `apcore-kit/mcp` and `apcore-kit/a2a` are loaded lazily.
- `stdio` MCP and loopback standalone A2A without `auth` use the app's governed
  Executor directly.
- Network MCP (`streamable-http`, `sse`, embedded `asyncServe`/`mountMcp`) and
  remote or embedded A2A require a transport `authenticator`/`auth`. The
  service compiles a live Core `BoundEntry` (`Authorized`, `remote: true`,
  `audit: required`) from the app's live governance and typed extensions; the
  Kit then enforces remote governance and rejects missing auth/governance.
- `ApcoreA2aService.asyncServe()` rejects a missing `auth` with
  `TypeError: Remote A2A requires authenticated requests` before invoking the
  Kit surface.
- `toOpenaiTools` loads `apcore-kit/mcp/openai`. Strict export is validated by
  the shared `openai_strict` checker; `hono-apcore export` falls back to
  `{ strict: false }` for scanned route schemas that strict mode cannot
  represent.

### Extension discovery and bindings

`Registry.discover()` was removed from Core. `ApcoreRegistry.discover()` now
uses `createDiscoveryRegistry` from `apcore-kit/toolkit` through a lazy
(opaque) dynamic import so the edge bundle stays free of Node-only filesystem
code. Extension modules must use explicit `default` or `module` exports, as
required by the Kit discoverer; `extensionsDir` and Config `extensions.root(s)`
are merged into the existing registry with metadata preserved.

Binding YAML entries without a description fall back to their module ID because
Core 0.35 rejects an empty module description. Toolkit 0.3's strict binding
parser and snake_case annotation decoding remain the source of truth.

### Examples and docs

`examples/demo` and `examples/acl_demo` now import `ACL`/`Config` from
`apcore-kit/config`, system modules/identity from `apcore-kit/ops` and
`apcore-kit/mcp`, use `InMemoryAuditSink` and an approval handler (governed
destructive tools require approval), and configure a JWT authenticator for
network MCP. Demo lockfiles were regenerated with pnpm 12 and workspace
`allowBuilds` settings. CI runs Node 26 and adds `pnpm typecheck`.

## Verification coverage

- `pnpm build` — TypeScript 7 build
- `pnpm typecheck` — full source/test typecheck
- `pnpm check:edge` — edge entry, single-chunk, and browser-condition consumer bundles
- `pnpm test` / `pnpm test:coverage` — governed core, ACL adapter,
  approval/audit, typed extensions, MCP/A2A governance, CLI bridge, bindings,
  scanner, schema, and real integration tests (including MCP HTTP and A2A HTTP)

Source references:
[APCore Kit 0.3 migration guide](https://apcore-kit.apstack.org/migration/core-0.35-kit-0.3/),
[APCore Kit packages and imports](https://apcore-kit.apstack.org/reference/packages/).
