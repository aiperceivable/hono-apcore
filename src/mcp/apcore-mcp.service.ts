import type { ApcoreExecutor } from '../core/executor.js';
import type { ApcoreRegistry } from '../core/registry.js';
import type { ApcoreMcpOptions } from '../types.js';

/**
 * The embeddable MCP app returned by `apcore-kit/mcp`'s `asyncServe()`.
 *
 * `handler` is a Node.js `(req, res)` function — see
 * {@link mountMcp} for wiring it into a Hono app on the Node runtime.
 */
export interface McpApp {
  handler: (req: unknown, res: unknown) => Promise<void>;
  close: () => Promise<void>;
}

/** Options forwarded to both `serve()` and `asyncServe()`. */
const SHARED_OPTION_KEYS = [
  'async',
  'name',
  'version',
  'tags',
  'prefix',
  'validateInputs',
  'logLevel',
  'metricsCollector',
  'observability',
  'authenticator',
  'requireAuth',
  'exemptPaths',
  'approvalHandler',
  'approvalStore',
  'approvalNotify',
  'outputFormatter',
  'outputFormat',
  'redactOutput',
  'trace',
] as const;

/** Options only `serve()` understands (they configure a standalone server). */
const SERVE_ONLY_KEYS = [
  'transport',
  'host',
  'port',
  'explorer',
  'explorerPrefix',
  'allowExecute',
  'dynamic',
  'onStartup',
  'onShutdown',
  'explorerTitle',
  'explorerProjectName',
  'explorerProjectUrl',
] as const;

const RETIRED_OPTION_KEYS = ['mcpAcl', 'mcpMiddleware', 'strategy'] as const;

function assertNoRetiredOptions(options: Record<string, unknown>): void {
  for (const key of RETIRED_OPTION_KEYS) {
    if (options[key] !== undefined) {
      throw new Error(
        `MCP option '${key}' is retired in APCore Kit 0.3. ` +
          'Configure the authorizer on createApcore({ acl | authorizer }), ' +
          'install Step 11 OutcomeObservers on executorOptions, ' +
          'and use the fixed governed pipeline.',
      );
    }
  }
}

/**
 * Manages the MCP (Model Context Protocol) server for a Hono app.
 *
 * `apcore-kit/mcp` is loaded lazily, so importing `hono-apcore` stays safe on
 * runtimes without `node:http` (Workers, Deno, Bun) as long as the MCP
 * surface goes unused there.
 *
 * Two deployment shapes are supported:
 *
 * - **Standalone** — {@link start} runs an MCP server on its own port, next
 *   to the Hono HTTP server. Configure `transport` to enable it.
 * - **Embedded** — {@link asyncServe} returns a request handler that
 *   {@link mountMcp} wires into the Hono app itself, so one port serves both.
 *
 * Network transports (Streamable HTTP, SSE, and embedded HTTP) require a
 * transport `authenticator` and fail-closed governance (an authorizer plus a
 * real `auditSink` on the Hono app). When satisfied, the service hands
 * `apcore-kit/mcp` a live Core `BoundEntry` compiled from the app's
 * governance. `stdio` remains a local single-principal transport and uses the
 * app's governed executor directly.
 */
export class ApcoreMcpService {
  private _isRunning = false;
  private _app: McpApp | null = null;

  constructor(
    private readonly registry: ApcoreRegistry,
    private readonly executor: ApcoreExecutor,
    private readonly options: ApcoreMcpOptions,
  ) {}

  // -------------------------------------------------------------------------
  // Properties
  // -------------------------------------------------------------------------

  /** Whether a standalone MCP server has been started. */
  get isRunning(): boolean {
    return this._isRunning;
  }

  /** The embedded MCP app, once {@link asyncServe} has built one. */
  get app(): McpApp | null {
    return this._app;
  }

  /** Number of tools exposed, honouring the module-level `tags` / `prefix`. */
  get toolCount(): number {
    return this.registry.list({
      tags: this.options.tags ?? undefined,
      prefix: this.options.prefix ?? undefined,
    }).length;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /**
   * Start a standalone MCP server using the configured transport.
   *
   * With `transport: 'stdio'` this occupies the process's stdio, so it is the
   * right choice for a CLI-launched MCP server and the wrong one for a web
   * process — use {@link asyncServe} there.
   *
   * @param overrides - Per-call option overrides, e.g. the flags the
   *   `hono-apcore serve` command accepts.
   */
  async start(overrides: Partial<ApcoreMcpOptions> = {}): Promise<void> {
    assertNoRetiredOptions(overrides as Record<string, unknown>);
    const merged = { ...this.options, ...overrides } as ApcoreMcpOptions;
    assertNoRetiredOptions(merged as Record<string, unknown>);

    const { serve } = await import('apcore-kit/mcp');
    this._isRunning = true;

    const serveOptions: Record<string, unknown> = {
      ...this.collectOptions(merged, SHARED_OPTION_KEYS),
      ...this.collectOptions(merged, SERVE_ONLY_KEYS),
    };
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) serveOptions[key] = value;
    }

    await (serve as (executor: unknown, options: unknown) => Promise<void>)(
      this.backendFor(merged),
      serveOptions,
    );
  }

  /**
   * Build an embeddable MCP request handler without starting a server.
   *
   * Repeated calls return the same app; call {@link stop} to tear it down.
   *
   * @param options - Per-call overrides for endpoint and Explorer settings.
   */
  async asyncServe(options?: {
    endpoint?: string;
    explorer?: boolean;
    explorerPrefix?: string;
    allowExecute?: boolean;
    dynamic?: boolean;
  }): Promise<McpApp> {
    if (this._app) return this._app;
    assertNoRetiredOptions(this.options as Record<string, unknown>);

    const { asyncServe } = await import('apcore-kit/mcp');

    const asyncOptions: Record<string, unknown> = {
      ...this.collectOptions(this.options, SHARED_OPTION_KEYS),
      explorer: options?.explorer ?? this.options.explorer,
      explorerPrefix: options?.explorerPrefix ?? this.options.explorerPrefix,
      allowExecute: options?.allowExecute ?? this.options.allowExecute,
      explorerTitle: this.options.explorerTitle,
      explorerProjectName: this.options.explorerProjectName,
      explorerProjectUrl: this.options.explorerProjectUrl,
      dynamic: options?.dynamic ?? this.options.dynamic,
    };

    if (options?.endpoint !== undefined) asyncOptions['endpoint'] = options.endpoint;
    if (options?.dynamic !== undefined) asyncOptions['dynamic'] = options.dynamic;

    for (const key of Object.keys(asyncOptions)) {
      if (asyncOptions[key] === undefined) delete asyncOptions[key];
    }

    this._app = (await (
      asyncServe as (executor: unknown, options: unknown) => Promise<McpApp>
    )(this.backendFor(this.options, true), asyncOptions)) as McpApp;

    return this._app;
  }

  /** Tear down the embedded MCP app and mark the service stopped. */
  async stop(): Promise<void> {
    this._isRunning = false;
    if (this._app) {
      await this._app.close();
      this._app = null;
    }
  }

  /** Stop, then start the standalone MCP server. */
  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  // -------------------------------------------------------------------------
  // Tool conversion
  // -------------------------------------------------------------------------

  /**
   * Convert the registered modules to OpenAI-compatible tool definitions,
   * ready to hand to a chat-completions `tools` parameter.
   */
  async toOpenaiTools(options?: {
    embedAnnotations?: boolean;
    strict?: boolean;
    tags?: string[];
    prefix?: string;
  }): Promise<unknown[]> {
    const { toOpenaiTools } = await import('apcore-kit/mcp/openai');
    return (toOpenaiTools as (executor: unknown, options?: unknown) => unknown[])(
      this.executor.raw,
      options ?? {
        tags: this.options.tags ?? undefined,
        prefix: this.options.prefix ?? undefined,
      },
    );
  }

  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /**
   * Network MCP transports require a live `BoundEntry` with transport-verified
   * identity; `stdio` stays on the local governed executor.
   */
  private backendFor(options: ApcoreMcpOptions, forceNetwork = false): unknown {
    const transport = options.transport;
    const isLocalStdio = !forceNetwork && (transport === undefined || transport === 'stdio');
    if (isLocalStdio) return this.executor.raw;
    if (options.authenticator == null) return this.executor.raw;
    return this.executor.toBoundEntry('apcore-mcp', options.authenticator);
  }

  /** Collect the defined values for `keys`. */
  private collectOptions(
    options: ApcoreMcpOptions,
    keys: readonly string[],
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};

    for (const key of keys) {
      const value = (options as Record<string, unknown>)[key];
      if (value !== undefined) result[key] = value;
    }

    return result;
  }
}
