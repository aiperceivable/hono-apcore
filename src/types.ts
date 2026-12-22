import type { ACL, Config } from 'apcore-kit/config';
import type {
  ApprovalHandler,
  AuditFailurePolicy,
  AuditSink,
  Authorizer,
  Executor,
  ModuleAnnotations,
} from 'apcore-kit/core';

// Re-export upstream types from apcore-kit/core
export type {
  ModuleAnnotations,
  ModuleExample,
  Module,
  Context,
  Identity,
  ModuleDescriptor,
  PreflightResult,
  PreflightCheckResult,
  ValidationResult,
} from 'apcore-kit/core';

// ---------------------------------------------------------------------------
// Tool definition types
// ---------------------------------------------------------------------------

/** Annotations describing tool behaviour characteristics. */
export type ApToolAnnotations = Partial<ModuleAnnotations>;

/** Example entry for a tool invocation. */
export interface ApToolExample {
  title: string;
  inputs: Record<string, unknown>;
  output: Record<string, unknown>;
  description?: string;
}

/**
 * Handler signature for a tool defined with {@link defineTool}.
 *
 * `inputs` is the validated argument object; `context` is the apcore
 * `Context` for the current call (identity, trace, data), or `undefined`
 * when the caller did not supply one.
 */
export type ApToolHandler = (
  inputs: Record<string, unknown>,
  context?: unknown,
) => unknown | Promise<unknown>;

/**
 * A tool definition — the Hono counterpart to NestJS's `@ApTool` decorator.
 *
 * Either `id` or `name` must be present: `id` is used verbatim, while `name`
 * is combined with `namespace` to produce `"<namespace>.<name>"`.
 */
export interface ApToolDefinition {
  /** Fully-qualified module ID. Takes precedence over `namespace`/`name`. */
  id?: string;
  /** Namespace segment of the generated module ID. */
  namespace?: string;
  /** Name segment of the generated module ID (snake_cased if camelCase). */
  name?: string;
  /** Human-readable description surfaced to AI clients. Required. */
  description: string;
  /** TypeBox, Zod, or plain JSON Schema describing the inputs. */
  inputSchema?: unknown;
  /** TypeBox, Zod, or plain JSON Schema describing the output. */
  outputSchema?: unknown;
  annotations?: ApToolAnnotations | null;
  tags?: string[];
  documentation?: string | null;
  examples?: ApToolExample[];
  /** Module version exposed in discovery and binding exports. */
  version?: string;
  /** SDK extension metadata, including `async: true` for MCP background tasks. */
  metadata?: Record<string, unknown>;
  /** Sparse display overlay for CLI, MCP and A2A surfaces. */
  display?: Record<string, unknown> | null;
  /**
   * Per-parameter prose merged into the input schema's property descriptions.
   *
   * JavaScript cannot read a function's leading comments at run time — the way
   * Python reads a docstring — so parameter documentation is declared here
   * rather than inferred from JSDoc.
   */
  params?: Record<string, string>;
  /** The function executed when the tool is called. */
  handler: ApToolHandler;
}

/** Shared defaults applied to every tool in a {@link defineToolset} group. */
export interface ApToolsetOptions {
  namespace: string;
  description?: string | null;
  tags?: string[];
  annotations?: ApToolAnnotations | null;
  tools: Record<
    string,
    Omit<ApToolDefinition, 'namespace' | 'name' | 'description'> & {
      name?: string;
      /** Falls back to the toolset description, then the record key. */
      description?: string;
    }
  >;
}

// ---------------------------------------------------------------------------
// HonoApcore option types
// ---------------------------------------------------------------------------

/**
 * Options accepted by the edge-safe {@link HonoApcore} core.
 *
 * Contains only the parts that work without Node built-ins or the optional
 * MCP, CLI, and A2A peers.
 */
export interface HonoApcoreCoreOptions {
  /** SDK configuration shared by the Registry and Executor. */
  config?: Config;
  /** Governed Executor options (approval handler, policy, typed extensions, clock). */
  executorOptions?: Omit<ConstructorParameters<typeof Executor>[0], 'registry'>;
  /** Directory scanned for filesystem extensions during `init()`. */
  extensionsDir?: string | null;
  /** Kit `ACL` instance wrapped in `ACLAuthorizer` on the governed Executor. */
  acl?: ACL | null;
  /** Custom Core `Authorizer` (takes precedence over `acl`). */
  authorizer?: Authorizer | null;
  /** Core `AuditSink` for governed invocation intent/outcome audit records. */
  auditSink?: AuditSink | null;
  /** Audit failure policy (`'fail_closed'` or `'fail_open'`). */
  auditFailurePolicy?: AuditFailurePolicy;
  /** Optional governed `ApprovalHandler` (3-method protocol). */
  approvalHandler?: ApprovalHandler | null;
  /** Disable governed audit writes. Defaults to true when no auditSink is set. */
  auditDisabled?: boolean;
  /** Force zero-config local mode (no authorizer required). */
  localZeroConfig?: boolean;
  /** Namespace identifier used for 9-field approval bindings. */
  registryNamespace?: string | null;
  /** Tools registered eagerly during construction. */
  tools?: ApToolDefinition[];
  /** Route-scanner configuration used by {@link HonoApcore.scanRoutes}. */
  routes?: RouteScanOptions;
  /** Overrides merged over the `APCORE_*` environment settings. */
  settings?: Partial<import('./config.js').ApcoreSettings>;
}

/** Options accepted by the Node entry's {@link createApcore} / {@link HonoApcore}. */
export interface HonoApcoreOptions extends HonoApcoreCoreOptions {
  /** Path to a YAML bindings file loaded during {@link HonoApcore.init}. */
  bindings?: string | null;
  /** MCP surface configuration. Presence enables the MCP service. */
  mcp?: ApcoreMcpOptions;
  /** CLI surface configuration. Presence enables the CLI service. */
  cli?: ApcoreCliOptions;
  /** A2A surface configuration. Presence enables the A2A service. */
  a2a?: ApcoreA2aOptions;
}

/** Options for the MCP surface. Mirrors `apcore-kit/mcp`'s serve options. */
export interface ApcoreMcpOptions {
  /** SDK Async Task Bridge controls; enabled by default upstream. */
  async?: boolean | { enabled?: boolean; maxConcurrent?: number; maxTasks?: number };
  transport?: 'stdio' | 'streamable-http' | 'sse';
  host?: string;
  port?: number;
  name?: string;
  version?: string;
  tags?: string[] | null;
  prefix?: string | null;
  explorer?: boolean;
  explorerPrefix?: string;
  allowExecute?: boolean;
  explorerTitle?: string;
  explorerProjectName?: string;
  explorerProjectUrl?: string;
  dynamic?: boolean;
  validateInputs?: boolean;
  logLevel?: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';
  onStartup?: () => void | Promise<void>;
  onShutdown?: () => void | Promise<void>;
  metricsCollector?: unknown;
  authenticator?: unknown;
  requireAuth?: boolean;
  exemptPaths?: string[];
  approvalHandler?: unknown;
  outputFormatter?: (result: Record<string, unknown>) => string;
  /** Enable the full observability stack (metrics + usage observers). */
  observability?: unknown;
  /** Built-in output format ("json", "csv", "jsonl"). */
  outputFormat?: 'json' | 'csv' | 'jsonl';
  /** Redact sensitive fields from tool output. Default: true. */
  redactOutput?: boolean;
  /** Attach a pipeline trace to tool responses. Default: false. */
  trace?: boolean;
  /** Pluggable ApprovalStore for async approval polling. */
  approvalStore?: unknown;
  /** Callback invoked when a new approval is requested. */
  approvalNotify?: (
    approvalId: string,
    moduleId: string,
    args: Record<string, unknown>,
  ) => Promise<void>;
}

/** Options for mounting the MCP endpoint into a Hono app. */
export interface MountMcpOptions {
  /** Path the MCP endpoint is served at. Default: `"/mcp"`. */
  endpoint?: string;
  /** Enable the Tool Explorer UI. Defaults to the MCP surface setting. */
  explorer?: boolean;
  /** URL prefix for the Explorer. Default: `"/explorer"`. */
  explorerPrefix?: string;
  /** Allow tool execution from the Explorer UI. */
  allowExecute?: boolean;
  /** Also mount `/health` and `/metrics`. Default: true. */
  builtinRoutes?: boolean;
}

/** Options for the CLI surface. */
export interface ApcoreCliOptions {
  /** Path to the extensions directory (default: `./extensions`). */
  extensionsDir?: string;
  /** Program name shown in help output. */
  progName?: string;
  /** Show built-in apcore options in `--help`. Default: false. */
  verboseHelp?: boolean;
  /** Base URL for online documentation. */
  docsUrl?: string | null;
}

/** Options for the A2A surface. */
export interface ApcoreA2aOptions {
  pushNotifications?: boolean;
  sysModules?: boolean;
  /** Include governance refusal details in A2A errors. Default: false. */
  discloseRefusalReason?: boolean;
  name?: string;
  description?: string;
  version?: string;
  url?: string;
  host?: string;
  /** Port for a standalone A2A server. Omit to embed via `asyncServe()`. */
  port?: number;
  auth?: unknown;
  taskStore?: unknown;
  corsOrigins?: string[];
  explorer?: boolean;
  explorerPrefix?: string;
  executionTimeout?: number;
  metrics?: boolean;
  logLevel?: string;
  shutdownTimeout?: number;
}

// ---------------------------------------------------------------------------
// Route scanning
// ---------------------------------------------------------------------------

/** Options controlling how Hono routes are turned into apcore modules. */
export interface RouteScanOptions {
  /** Prefix prepended to every generated module ID. */
  modulePrefix?: string;
  /** Only scan routes whose path matches one of these glob-ish patterns. */
  includePaths?: string[];
  /** Skip routes whose path matches one of these patterns. */
  excludePaths?: string[];
  /** Skip these HTTP methods. Default: `["HEAD", "OPTIONS"]`. */
  excludeMethods?: string[];
  /** Regex applied to generated module IDs — only matches are kept. */
  include?: string;
  /** Regex applied to generated module IDs — matches are removed. */
  exclude?: string;
  /** Tags attached to every scanned module. Default: `["http"]`. */
  tags?: string[];
  /** Per-route overrides keyed by `"<METHOD> <path>"`. */
  overrides?: Record<string, RouteOverride>;
  /** Base URL used when replaying requests through `app.request()`. */
  baseUrl?: string;
}

/** Per-route metadata overrides applied during scanning. */
export interface RouteOverride {
  id?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: ApToolAnnotations | null;
  tags?: string[];
  documentation?: string | null;
  examples?: ApToolExample[];
  /** Skip this route entirely. */
  skip?: boolean;
}

// ---------------------------------------------------------------------------
// Registration helpers
// ---------------------------------------------------------------------------

/** Options for registering a single method of a plain object as a module. */
export interface RegisterMethodOptions {
  instance: object;
  method: string;
  description: string;
  id?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: ApToolAnnotations;
  tags?: string[];
  documentation?: string | null;
  examples?: ApToolExample[];
}

/** Options for registering every method of an object at once. */
export interface RegisterObjectOptions {
  instance: object;
  description?: string;
  methods: string[] | '*';
  exclude?: string[];
  namespace?: string;
  annotations?: ApToolAnnotations;
  tags?: string[];
  methodOptions?: Record<string, Partial<RegisterMethodOptions>>;
}
