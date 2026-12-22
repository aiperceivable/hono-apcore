# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).


## [0.4.0] - 2026-12-21

### Changed

- Migrate to the unified APCore SDK: **`apcore-kit` 0.3.0** with **`apcore-js`
  0.35.0**. The split `apcore-toolkit`, `apcore-mcp`, `apcore-cli`, and
  `apcore-a2a` packages are retired and replaced by `apcore-kit` subpaths
  (`apcore-kit/core`, `apcore-kit/toolkit`, `apcore-kit/toolkit/browser`,
  `apcore-kit/config`, `apcore-kit/ops`, `apcore-kit/mcp`,
  `apcore-kit/mcp/openai`, `apcore-kit/cli`, `apcore-kit/cli/embedded`, and
  `apcore-kit/a2a`).
- `apcore-js` and `apcore-kit` are `peerDependencies` (with overlapping Core
  ranges) so the host and Kit share one Core copy. Optional peer dependencies
  mirror the Kit Option B surface peers that the loaded subpaths require.
- Raise `hono` to 5.0.3, `@hono/node-server` to 2.1.13, `zod` to 4.6.7,
  `vitest` / `@vitest/coverage-v8` to 5.1.2, `typescript` to 7.1.2,
  `tsx` to 4.23.16, `@types/node` to 26.6.12, and refresh the locked
  SDK peers (`@modelcontextprotocol/*`, `@a2a-js/sdk`, `express`, `ajv`,
  `commander`, `js-yaml`, `jsonwebtoken`, `string-width`, `wrap-ansi`).
  Requires Node.js >= 22.12.
- Switch to the 0.35 governed 11-step Executor. `createApcore()` now accepts
  `authorizer`, `acl` (wrapped in `ACLAuthorizer`), `auditSink`,
  `auditFailurePolicy`, `approvalHandler`, `auditDisabled`, and
  `localZeroConfig`; `executorOptions` forwards typed extensions
  (`normalizers`, `admissionGuards`, `resourceFactories`,
  `unitOfWorkFactory`, `outcomeObservers`, `policy`, `clock`).
- Use the 3-method `ApprovalHandler` protocol (`requestApproval`,
  `verifyApproval`, `consumeApproval`) and `InMemoryApprovalHandler`; retire
  `CallbackApprovalHandler` and legacy handler classes. Governed destructive
  tools require approval by default.
- Registry and Executor wrappers use the Core governed APIs:
  `callWithTrace()` has no named strategies and `addStepMiddleware()` is
  replaced by `addOutcomeObserver()`. Keep authored JSON Schemas intact on
  `FunctionModule` so the shared `openai_strict` validator sees the original
  schema.
- Network MCP and A2A surfaces are fail-closed: they require a transport
  `authenticator`, a non-permissive authorizer, and a real `auditSink` from
  the Hono app, and compile a live Core `BoundEntry` from the app's
  governance. `stdio` MCP and loopback standalone A2A without auth stay on the
  local governed executor.
- `ApcoreMcpService.toOpenaiTools()` loads `apcore-kit/mcp/openai`; the
  `hono-apcore export` CLI falls back to permissive export when a scanned
  route schema uses features incompatible with OpenAI strict mode.
- `ApcoreCliService` builds an embedded `apcore-kit/cli/embedded` program over
  the supplied Registry and governed Executor, and binds a terminal approval
  bridge for `--yes` / `--approval-timeout` when the host has no handler.
- Retired configuration keys `middleware`, `mcp.middleware`, `pipeline`, and
  `mcp.pipeline` fail startup with `CONFIG_INVALID`. Retired JS options
  (`middleware`, `mcpAcl`, `mcpMiddleware`, `strategy`) are rejected or
  removed.
- Extension discovery uses `apcore-kit/toolkit`'s bounded filesystem
  discoverer (`FilesystemDiscoverer` / `createDiscoveryRegistry`) through
  `ApcoreRegistry.discover()`; extension modules use explicit `default` or
  `module` exports.
- Binding YAML entries without a description default to their module ID so
  they remain registerable under the stricter Core registry validation.
- The edge entry re-exports only `apcore-kit/core` and
  `apcore-kit/toolkit/browser`; `ACL`, `ACLAuthorizer`, and `Config` come from
  `apcore-kit/config` and `registerSysModules` from `apcore-kit/ops` in the
  Node entry. `ACLAuthorizer` is newly re-exported from the Node entry.
- Update examples, documentation, SDK upgrade notes, and CI (Node 26,
  typecheck step).



## [0.3.4] - 2026-11-20

### Security

- Upgrade `@modelcontextprotocol/sdk` to `^1.32.0` and the runtime dependency
  `js-yaml` to `^4.3.2`.

### Changed

- Refresh the development toolchain: `hono` 4.13.19, `@hono/node-server` 2.1.9,
  `zod` 4.6.6 and `vitest` / `@vitest/coverage-v8` 5.1.0.

## [0.3.2] - 2026-11-09

### Changed

- Requires `apcore-toolkit >=0.14.2`. `apcore-toolkit` 0.14.1 resolved its own
  `package.json` through `createRequire(import.meta.url)` at module load, which
  throws under `bun build --compile` (`Cannot find module '../package.json' from
  '/$bunfs/root/<entry>'`) and reports the host application's version inside
  bundles that emit real paths. Dependency floor only — `apcore-toolkit` stays an
  external dependency, so no build output changes.

## [0.3.1] - 2026-11-08

### Changed

- Raise the optional `apcore-mcp` peer floor to **0.23.5**, the first release
  whose Async Task Bridge matches `apcore-js` 0.32.3 (options constructor,
  `{ context }` submit, async `getStatus` / `listTasks`). 0.23.4 could install
  against 0.32.3 but failed at runtime. No source code changes are required.
- Add an end-to-end async task bridge test (submit → status) against the
  published `apcore-mcp` 0.23.5.

## [0.3.0] - 2026-11-02

### Added

- Add a core-only `hono-apcore/edge` entry and route the `browser`, `worker`,
  and `workerd` export conditions to it. Edge bundles no longer reach the
  optional MCP, CLI, or A2A peers, file-backed YAML bindings, or `node:http`.
- Add surface subpaths: `hono-apcore/mcp`, `hono-apcore/cli`, and
  `hono-apcore/a2a`.
- Add an esbuild edge-bundle check (`pnpm check:edge`) to CI. It bundles both
  `dist/edge.js` and a consumer importing `hono-apcore` with browser
  conditions, then fails if the entry chunk imports a `node:*` builtin or any
  chunk reaches `node:http` / `node:https` or an optional apcore peer.

### Changed

- Split `HonoApcore` into an edge-safe core and a Node subclass that adds the
  MCP, CLI, A2A, and YAML-binding surfaces. The Node entry keeps the existing
  public API; the edge entry exposes only the core.
- Route edge-reachable toolkit imports through `apcore-toolkit/browser` and
  load `node:fs/promises` / `node:path` lazily where file I/O is still needed.
- The `apcore()` convenience overload now accepts core options only. Pass a
  configured `HonoApcore` instance when MCP, CLI, A2A, or disk bindings are
  needed.
- Raise the optional apcore-mcp peer floor and development/demo dependency to
  0.23.4, inheriting tool-error results, unknown-tool protocol errors and safer
  output redaction and execution logs. Refresh root and demo lockfiles.

---

## [0.2.0] - 2026-10-26

### Changed

- Raise SDK floors to apcore-js 0.32.3, apcore-toolkit 0.14.1,
  apcore-mcp 0.23.3, apcore-cli 0.12.7 and apcore-a2a 0.8.5.
  Refresh root and demo lockfiles and document the published SDK assessment.
- Inherit MCP stdio diagnostic isolation and execution draining, and toolkit
  HTTP proxy cancellation and full-response timeout fixes.
- Raise SDK floors to apcore-js 0.32.2, apcore-toolkit 0.14.0,
  apcore-mcp 0.23.1, apcore-cli 0.12.5 and apcore-a2a 0.8.3.
  Refresh both lockfiles and the demo; require Node.js 20+.
- Parse bindings through toolkit 0.14's standard parser. Unknown keys and
  incomplete schema pairs now fail; empty documents remain supported.

### Added

- Shared SDK `config` and `executorOptions` for strategies, approval handlers,
  execution policies, toggles and events; discover explicitly configured roots.
- Executor `callWithTrace` and `addStepMiddleware` support.
- Tool metadata, display overlays and versions; complete SDK annotation types,
  including discovery visibility and extension metadata.
- MCP async-task controls and A2A system-skill, push-notification and
  refusal-detail controls.

### Fixed

- Forward execution cancellation to replayed Hono requests and reject
  pre-cancelled calls before invoking routes. Cancel unfinished response bodies
  and await their asynchronous cleanup so core `CancelToken.drain()` can finish
  only after owned route work settles.
- Preserve camelCase runtime annotations, including approval, open-world and
  cache settings; convert to snake_case only at YAML and CLI boundaries.
- Wire CLI commands to registered Hono modules and the host executor. Adapt
  trace signatures and named strategies, and preserve the host approval handler.
- Preserve binding versions, metadata, examples and display overlays; resolve
  display metadata for surfaces using toolkit-compatible resolution.
- Forward embedded MCP dynamic discovery and rename per-start ACL/middleware
  overrides consistently.
- Enforce ACL-derived CLI approval with a fallback only when the host has no
  handler; scope `--yes` to its invocation and avoid duplicate terminal prompts.
- Carry CLI identity through streaming calls and use live governance providers
  when resolving named execution strategies.
- Keep display registration silent with a pure in-memory projection verified
  against toolkit behavior, preserving JSON exports and stdio registration.

### Verification

- Add real CLI and MCP regressions covering shared middleware, approval,
  tracing, nullability, optional enum constraints, structured output and
  reference-based sensitive-field redaction.

---

## [0.1.0] - 2026-08-25

Initial release. Hono integration for the apcore ecosystem, built against
Hono 4.13, apcore-js 0.27, apcore-toolkit 0.10, and apcore-mcp 0.18.

### Added

- **`HonoApcore` / `createApcore()`** — the single entry point. Owns the apcore
  `Registry` and `Executor`, the registration surface, and the optional MCP,
  CLI, and A2A services. `init()` is idempotent and does the whole startup
  sequence: discover extensions, register tools, load YAML bindings, scan
  routes, then start whichever surfaces were configured to run standalone.

- **`defineTool()` / `defineToolset()`** — the Hono counterpart to the NestJS
  adapter's `@ApTool` / `@ApModule` decorators. Hono has no classes or DI
  container to decorate, so a tool is a plain object carrying its own metadata
  and handler, and a toolset groups several under one namespace with shared
  tags and annotations.

  Per-parameter prose is declared with an explicit `params` field rather than
  inferred from JSDoc: JavaScript gives no run-time access to a function's
  leading comments the way Python reads a docstring, so a JSDoc-scanning
  implementation would silently never fire.

- **`HonoRouteScanner`** — scans a Hono app's route table and registers each
  route as a module that replays it in-process through `app.request()`, so an
  AI call runs the same code path as an HTTP call, middleware and error
  handlers included. Module IDs come from the path and verb (`GET /todos/:id`
  → `todos.get`), and behavioural annotations from the HTTP method per RFC 9110
  safe-method semantics. Supports include/exclude by path or module-ID regex,
  a module prefix, and per-route overrides including `skip`.

- **`apcore()` middleware** — puts the instance and a per-request apcore
  `Context` on the Hono context, with `getApcore()` / `getApcoreContext()`
  accessors and a `ContextVariableMap` augmentation so `c.get('apcore')` is
  typed. Accepts either an existing instance or plain options.

- **`HonoContextFactory`** — builds the apcore `Context` from a Hono context, a
  `Request`, or bare `Headers`. Identity resolves from `x-user-id`, then a
  Bearer token, then a bare `x-roles` header, then anonymous; `traceparent`
  supplies the trace id (W3C validation stays in the SDK) and
  `x-correlation-id` / `x-request-id` lands in `context.data`. A
  `resolveIdentity` override plugs in real authentication.

- **MCP surface** — `ApcoreMcpService` plus `mountMcp()`, which serves the MCP
  endpoint, the Tool Explorer, and `/health`, `/metrics`, `/usage` from the
  same Hono app and port. The mount bridges Hono's `Response` model to
  `apcore-mcp`'s Node `(req, res)` handler through the `HttpBindings` that
  `@hono/node-server` exposes on `c.env`, returning the already-sent sentinel;
  on a runtime without those bindings it answers `501` naming the reason.
  `ApcoreMcpService.start()` still runs a standalone server on its own port or
  over stdio.

- **CLI surface** — `ApcoreCliService`, and a `hono-apcore` binary with `scan`,
  `serve`, and `export`. The entry spec is `path[:export]`; an entry exporting a
  `HonoApcore` has its configuration honoured, and one that does not still gets
  an MCP surface, so `hono-apcore serve ./src/app.ts` works against an app that
  has never heard of apcore.

- **A2A surface** — `ApcoreA2aService`, standalone or embedded.

- **Schema adapters** — TypeBox (priority 100), Zod (50), and plain JSON Schema
  (30), tried highest-first through `SchemaExtractor`. The Zod adapter handles
  **both Zod 3 and Zod 4** and is entirely structural — Zod is never imported —
  so it works with whichever major version the host app installs, or none.

- **YAML bindings** — `ApBindingLoader` registers modules declared in YAML, with
  `resolverFromObjects()` for the common "map of service objects" case;
  `writeBindingsFile()` serialises scanned modules back out, which is what
  `hono-apcore scan --format yaml` produces.

- **`APCORE_*` configuration** — the canonical settings shared by every apcore
  framework integration, read from the environment via `loadSettings()` and
  overridable through `createApcore({ settings })`.

- **Examples** — `examples/demo` (hand-written tools *and* route scanning, JWT,
  ACL, system modules, Docker) and `examples/acl_demo` (routes governed by
  apcore ACL).

### Notes

- **`apcore-mcp`, `apcore-cli`, and `apcore-a2a` are optional peers and are not
  re-exported.** They are reached through lazy dynamic imports inside the
  services. The NestJS adapter re-exports their whole surface, but doing that
  here would load `apcore-mcp` — and with it `node:http` — on every
  `import 'hono-apcore'`, breaking a Workers, Deno, or Bun build of an app that
  never uses the MCP surface. Import those symbols from their own packages.
  `apcore-js` and `apcore-toolkit` are hard dependencies and *are* re-exported.

- **Numeric-enum handling differs from the NestJS adapter's Zod adapter.** A
  TypeScript numeric enum compiles to a reverse-mapped object
  (`enum Color { Red = 0 }` → `{ 0: 'Red', Red: 0 }`); the NestJS port keeps the
  *names*, which are not values a caller may send. This adapter keeps the
  forward entries (`[0]`) and only emits `type` when every surviving value
  shares one JSON type.
