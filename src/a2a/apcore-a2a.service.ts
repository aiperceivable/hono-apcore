import type { ApcoreExecutor } from '../core/executor.js';
import type { ApcoreRegistry } from '../core/registry.js';
import type { ApcoreA2aOptions } from '../types.js';

function isLoopbackHost(host: string | undefined): boolean {
  return host === undefined || host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

/**
 * Manages the A2A (Agent-to-Agent) server that exposes the registered apcore
 * modules as agent skills.
 *
 * `apcore-kit/a2a` is loaded lazily.
 *
 * - **Standalone** — set `port` and call {@link start}; the A2A server binds
 *   its own port alongside the Hono HTTP server.
 * - **Embedded** — {@link asyncServe} returns an Express-compatible app you
 *   can mount behind a reverse proxy or inside a Node server.
 *
 * Remote and embedded A2A serving requires a trusted `auth` authenticator and
 * fail-closed governance (an authorizer plus a real `auditSink` on the Hono
 * app). The service compiles a live Core `BoundEntry` from the app's
 * governance for those surfaces. A loopback standalone server without `auth`
 * remains local and uses the app's governed executor directly.
 */
export class ApcoreA2aService {
  private _isRunning = false;

  constructor(
    private readonly registry: ApcoreRegistry,
    private readonly executor: ApcoreExecutor,
    private readonly options: ApcoreA2aOptions = {},
  ) {}

  /** Whether the standalone A2A server has been started. */
  get isRunning(): boolean {
    return this._isRunning;
  }

  /** Number of skills (modules) exposed to A2A clients. */
  get skillCount(): number {
    return this.registry.list().length;
  }

  /**
   * Start a standalone A2A HTTP server with the configured options.
   *
   * Called automatically by {@link HonoApcore.init} when `port` is set.
   */
  async start(overrides?: Partial<ApcoreA2aOptions>): Promise<void> {
    const { serve } = await import('apcore-kit/a2a');
    const opts = { ...this.options, ...overrides };
    this._isRunning = true;
    (serve as (executor: unknown, options: unknown) => unknown)(
      this.backendFor(opts, false),
      this.serveOptions(opts),
    );
  }

  /**
   * Build an embeddable A2A application without binding a port.
   *
   * @param overrides - Option overrides merged over the configured values.
   */
  async asyncServe(overrides?: Partial<ApcoreA2aOptions>): Promise<unknown> {
    const opts = { ...this.options, ...overrides };
    if (opts.auth == null) {
      throw new TypeError('Remote A2A requires authenticated requests');
    }
    const { asyncServe } = await import('apcore-kit/a2a');
    return (asyncServe as (executor: unknown, options: unknown) => Promise<unknown>)(
      this.backendFor(opts, true),
      this.serveOptions(opts),
    );
  }

  /**
   * Mark the service stopped. The underlying HTTP server owns its own
   * lifecycle and shuts down with the process.
   */
  stop(): void {
    this._isRunning = false;
  }

  private backendFor(opts: ApcoreA2aOptions, forceNetwork: boolean): unknown {
    const isLocal = !forceNetwork && isLoopbackHost(opts.host) && opts.auth == null;
    if (isLocal) return this.executor.raw;
    if (opts.auth == null) return this.executor.raw;
    return this.executor.toBoundEntry('apcore-a2a', opts.auth);
  }

  private serveOptions(opts: ApcoreA2aOptions): Record<string, unknown> {
    const result: Record<string, unknown> = {
      name: opts.name,
      description: opts.description,
      version: opts.version,
      url: opts.url,
      host: opts.host,
      port: opts.port,
      auth: opts.auth,
      taskStore: opts.taskStore,
      corsOrigins: opts.corsOrigins,
      explorer: opts.explorer,
      explorerPrefix: opts.explorerPrefix,
      executionTimeout: opts.executionTimeout,
      metrics: opts.metrics,
      logLevel: opts.logLevel,
      shutdownTimeout: opts.shutdownTimeout,
      pushNotifications: opts.pushNotifications,
      sysModules: opts.sysModules,
      discloseRefusalReason: opts.discloseRefusalReason,
    };

    for (const key of Object.keys(result)) {
      if (result[key] === undefined) delete result[key];
    }

    return result;
  }
}
