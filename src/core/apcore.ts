import { Executor, ModuleError, Registry } from 'apcore-kit/core';
import type {
  AccessDecision,
  AuthorizationRequest,
  Authorizer,
  AuthorizerVisibilityDecision,
  Context,
  ModuleDescriptor,
} from 'apcore-kit/core';
import type { ACL } from 'apcore-kit/config';
import { ApcoreRegistry } from './registry.js';
import { ApcoreExecutor } from './executor.js';
import { HonoContextFactory } from '../context/hono-context.factory.js';
import { HonoRouteScanner } from '../scanners/hono-route-scanner.js';
import type { HonoAppLike } from '../scanners/hono-route-scanner.js';
import { loadSettings } from '../config.js';
import type { ApcoreSettings } from '../config.js';
import type {
  ApToolDefinition,
  HonoApcoreCoreOptions,
  RegisterMethodOptions,
  RegisterObjectOptions,
  RouteScanOptions,
} from '../types.js';

const RETIRED_CONFIG_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['mcp.pipeline', 'Core fixed 11-step governed pipeline with AdmissionGuard / ResourceFactory / OutcomeObserver'],
  ['mcp.middleware', 'typed extensions: admissionGuards (CircuitBreakerGuard), OuterRetryDriver, resourceFactories, outcomeObservers'],
  ['pipeline', 'Core fixed 11-step governed pipeline with AdmissionGuard / ResourceFactory / OutcomeObserver'],
  ['middleware', 'typed extensions: admissionGuards (CircuitBreakerGuard), OuterRetryDriver, resourceFactories, outcomeObservers'],
];

function readConfigKey(config: unknown, key: string): unknown {
  if (config === null || typeof config !== 'object') return undefined;
  const getConfigured = (config as { getConfigured?: (k: string) => unknown }).getConfigured;
  if (typeof getConfigured === 'function') {
    const value = getConfigured.call(config, key);
    if (value !== undefined) return value;
  }
  const getDeclared = (config as { getDeclared?: (k: string) => unknown }).getDeclared;
  if (typeof getDeclared === 'function') return getDeclared.call(config, key);
  return undefined;
}

function assertNoRetiredConfigKeys(config: unknown): void {
  if (config === null || typeof config !== 'object') return;
  for (const [retiredKey, replacement] of RETIRED_CONFIG_KEYS) {
    if (readConfigKey(config, retiredKey) !== undefined) {
      throw new ModuleError(
        'CONFIG_INVALID',
        `Retired configuration key '${retiredKey}' is not supported in APCore Kit 0.3. Use ${replacement} instead.`,
      );
    }
  }
}

function buildArgumentProjection(
  args: Record<string, unknown> | null,
): { keys: readonly string[]; types: Readonly<Record<string, string>> } | null {
  if (args === null) return null;
  const keys: string[] = [];
  const types: Record<string, string> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === '_approval_token') continue;
    keys.push(key);
    types[key] =
      value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  }
  return Object.freeze({ keys: Object.freeze(keys), types: Object.freeze(types) });
}

/**
 * Edge-safe `Authorizer` adapter for a Kit `ACL` rule engine.
 *
 * The Node entry converts `acl` with `ACLAuthorizer` from `apcore-kit/config`
 * (and then this helper is never called). The portable core entry uses this
 * structural adapter so the edge bundle never imports the Node-only config
 * module.
 */
function authorizerFromAcl(acl: ACL): Authorizer {
  const candidate = acl as unknown as Partial<Authorizer> & {
    asyncCheckAccess?: (
      callerId: string | null,
      targetId: string,
      context?: Context | null,
      options?: { arguments?: unknown } | null,
    ) => Promise<AccessDecision & { access?: string; approvalRequired?: boolean; matchedRuleIndex?: number | null }>;
    evaluateVisibility?: (
      callerId: string | null,
      targetId: string,
      context?: Context | null,
      allowConditional?: boolean,
      deferDynamicConditions?: boolean,
    ) => { visible: boolean; approvalRequired: boolean; approvalConditional?: boolean };
  };
  if (
    typeof candidate.authorize === 'function' &&
    typeof candidate.checkVisibility === 'function'
  ) {
    return candidate as Authorizer;
  }
  if (
    typeof candidate.asyncCheckAccess !== 'function' ||
    typeof candidate.evaluateVisibility !== 'function'
  ) {
    throw new TypeError('acl must be a Kit ACL (or pass an explicit authorizer)');
  }

  const authorize = async (request: AuthorizationRequest) => {
    const callerId = request.callerId ?? request.context.callerId ?? null;
    const annRequiresApproval = Boolean(request.annotations?.requiresApproval);
    try {
      if (request.phase === 'pre_execute') {
        const vis = candidate.evaluateVisibility!(callerId, request.moduleId, request.context, true, true);
        if (!vis.visible) {
          return Object.freeze({ verdict: 'deny' as const, reason: `Access denied for '${request.moduleId}'` });
        }
        if (vis.approvalConditional) {
          return Object.freeze({
            verdict: 'allow_conditional' as const,
            reason: 'Deferred to post_validation for conditional/argument policy evaluation',
            approvalRequired: false,
          });
        }
        if (vis.approvalRequired || annRequiresApproval) {
          return Object.freeze({
            verdict: 'require_approval' as const,
            reason: `Approval required for '${request.moduleId}'`,
            approvalRequired: true,
          });
        }
        return Object.freeze({ verdict: 'allow' as const, reason: 'rule_match' });
      }
      const decision = await candidate.asyncCheckAccess!(callerId, request.moduleId, request.context, {
        arguments: buildArgumentProjection(request.inputs),
      });
      const ruleId = decision.matchedRuleIndex !== undefined && decision.matchedRuleIndex !== null
        ? String(decision.matchedRuleIndex)
        : null;
      if (decision.access !== 'allow') {
        return Object.freeze({ verdict: 'deny' as const, reason: decision.reason, ruleId });
      }
      if (decision.approvalRequired || annRequiresApproval) {
        return Object.freeze({ verdict: 'require_approval' as const, reason: decision.reason, ruleId, approvalRequired: true });
      }
      return Object.freeze({ verdict: 'allow' as const, reason: decision.reason, ruleId });
    } catch (err) {
      return Object.freeze({
        verdict: 'deny' as const,
        reason: `ACL evaluation error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const checkVisibility = (
    moduleId: string,
    descriptor: ModuleDescriptor,
    context: Context,
  ): AuthorizerVisibilityDecision => {
    const annRequiresApproval = Boolean(descriptor?.annotations?.requiresApproval);
    try {
      const vis = candidate.evaluateVisibility!(context.callerId ?? null, moduleId, context, true);
      if (!vis.visible) return Object.freeze({ visible: false, accessHint: 'denied' as const });
      if (vis.approvalConditional) return Object.freeze({ visible: true, accessHint: 'conditional' as const });
      if (vis.approvalRequired || annRequiresApproval) {
        return Object.freeze({ visible: true, accessHint: 'requires_approval' as const });
      }
      return Object.freeze({ visible: true, accessHint: 'allowed' as const });
    } catch (err) {
      return Object.freeze({
        visible: false,
        accessHint: 'denied' as const,
        reason: `ACL visibility evaluation error: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  return { authorize, checkVisibility };
}

/**
 * Core entry point for wiring apcore into a Hono app.
 *
 * Owns the apcore `Registry` and `Executor`, the tool/route registration
 * surface, and route scanning. This is the implementation behind both package
 * entries: the Node subclass adds MCP, CLI, A2A, and YAML bindings, while the
 * edge entry exposes this class directly.
 *
 * @example
 * ```ts
 * const ap = createApcore({ tools: [listTodos, addTodo] });
 *
 * app.use('*', apcore(ap));
 * await ap.init(app);                 // register tools, scan routes
 * ```
 */
export class HonoApcore {
  /** Canonical `APCORE_*` settings, environment merged with `options.settings`. */
  readonly settings: ApcoreSettings;

  /** Registry wrapper — register and inspect modules. */
  readonly registry: ApcoreRegistry;

  /** Executor wrapper — `call()`, `stream()`, `validate()`. */
  readonly executor: ApcoreExecutor;

  /** Builds per-request apcore `Context` objects from Hono requests. */
  readonly contextFactory: HonoContextFactory;

  protected readonly options: HonoApcoreCoreOptions;
  private readonly scanner = new HonoRouteScanner();
  private initPromise: Promise<void> | null = null;

  constructor(options: HonoApcoreCoreOptions = {}) {
    this.options = options;
    this.settings = loadSettings(undefined, options.settings);

    assertNoRetiredConfigKeys(options.config);
    if ('middleware' in (options as Record<string, unknown>) &&
        (options as Record<string, unknown>)['middleware'] != null) {
      throw new ModuleError(
        'CONFIG_INVALID',
        'Legacy Middleware is retired in APCore Kit 0.3; use Authorizer, ApprovalHandler, AuditSink, or typed extensions (normalizers, admissionGuards, resourceFactories, unitOfWorkFactory, outcomeObservers).',
      );
    }

    const registry = new Registry({
      registryNamespace: options.registryNamespace ?? null,
    });

    const provided = options.executorOptions ?? {};
    const authorizer: Authorizer | null =
      options.authorizer ??
      provided.authorizer ??
      (options.acl ? authorizerFromAcl(options.acl as ACL) : null);
    const auditSink = options.auditSink ?? provided.auditSink ?? null;
    const auditDisabled = provided.auditDisabled ?? options.auditDisabled ?? auditSink === null;
    const localZeroConfig = provided.localZeroConfig ?? options.localZeroConfig ?? authorizer === null;
    const approvalHandler = options.approvalHandler ?? provided.approvalHandler ?? null;

    const executor = new Executor({
      ...provided,
      registry,
      authorizer,
      auditSink,
      auditFailurePolicy: options.auditFailurePolicy ?? provided.auditFailurePolicy ?? 'fail_closed',
      approvalHandler,
      localZeroConfig,
      auditDisabled,
    });

    this.registry = new ApcoreRegistry(registry);
    this.executor = new ApcoreExecutor(executor, {
      ...provided,
      authorizer,
      auditSink,
      approvalHandler,
      localZeroConfig,
      auditDisabled,
    });
    this.contextFactory = new HonoContextFactory();
  }

  // -------------------------------------------------------------------------
  // Options
  // -------------------------------------------------------------------------

  /**
   * The route-scan options this instance would use: the `APCORE_*` settings
   * with the constructor's `routes` block layered on top.
   *
   * The `hono-apcore` CLI reads this so `scan` against a configured entry
   * produces the same module set the app itself registers.
   */
  get routeOptions(): RouteScanOptions {
    return this.mergeRouteOptions();
  }

  // -------------------------------------------------------------------------
  // Registration
  // -------------------------------------------------------------------------

  /** Register one tool definition. Returns its module ID. */
  registerTool(tool: ApToolDefinition): Promise<string> {
    return this.registry.registerTool(tool, { modulePrefix: this.settings.modulePrefix });
  }

  /** Register several tool definitions. Returns their module IDs. */
  registerTools(tools: ApToolDefinition[]): Promise<string[]> {
    return this.registry.registerTools(tools, { modulePrefix: this.settings.modulePrefix });
  }

  /** Register a single method of a service object as a module. */
  registerMethod(options: RegisterMethodOptions): Promise<string> {
    return this.registry.registerMethod(options);
  }

  /** Register several — or all — methods of a service object. */
  registerObject(options: RegisterObjectOptions): Promise<string[]> {
    return this.registry.registerObject(options);
  }

  /**
   * Scan a Hono app's route table and register every matching route as a
   * module that replays the route in-process via `app.request()`.
   *
   * Options are merged over the `routes` block from the constructor and the
   * `APCORE_INCLUDE_PATHS` / `APCORE_EXCLUDE_PATHS` / `APCORE_MODULE_PREFIX`
   * settings.
   *
   * @returns The module IDs that were registered.
   */
  async scanRoutes(app: HonoAppLike, options: RouteScanOptions = {}): Promise<string[]> {
    const merged = this.mergeRouteOptions(options);

    const ids: string[] = [];
    for (const { module, execute } of this.scanner.scanWithExecutors(app, merged)) {
      try {
        ids.push(await this.registry.registerScanned(module, execute));
      } catch (err) {
        // A path segment can collide with a reserved namespace ("internal",
        // "system", ...) or otherwise fail §2.7 validation. Name the route so
        // the fix is obvious instead of surfacing a bare module-ID error.
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Cannot register route ${module.target} as module "${module.moduleId}": ${reason}. ` +
            'Give it an explicit id via routes.overrides, or drop it with routes.excludePaths.',
          { cause: err },
        );
      }
    }
    return ids;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /**
   * Discover extensions, register the configured tools and bindings, scan the
   * app's routes, and start any surface configured to run standalone.
   *
   * Idempotent: repeat calls await the first one instead of registering twice.
   * When `APCORE_ENABLED` is false, this resolves without doing anything.
   *
   * @param app - Hono app whose routes should be scanned. Omit to skip scanning.
   * @param routeOptions - Route-scan overrides for this call.
   */
  init(app?: HonoAppLike, routeOptions?: RouteScanOptions): Promise<void> {
    this.initPromise ??= this.runInit(app, routeOptions);
    return this.initPromise;
  }

  /**
   * Await an in-flight {@link init}. Resolves immediately when init has not
   * been called — the middleware uses it to avoid racing a slow startup.
   */
  async ready(): Promise<void> {
    await this.initPromise;
  }

  /** Layer the `APCORE_*` settings, the constructor options, and a per-call override. */
  private mergeRouteOptions(options: RouteScanOptions = {}): RouteScanOptions {
    return {
      modulePrefix: this.settings.modulePrefix || undefined,
      includePaths: this.settings.includePaths,
      excludePaths: this.settings.excludePaths,
      ...this.options.routes,
      ...options,
    };
  }

  private hasConfiguredExtensions(): boolean {
    if (this.options.extensionsDir) return true;
    const config = this.options.config as unknown;
    return (
      readConfigKey(config, 'extensions.root') !== undefined ||
      readConfigKey(config, 'extensions.roots') !== undefined
    );
  }

  /**
   * Discover filesystem extensions configured through `extensionsDir` or the
   * Config Bus. Overridden by the Node entry to use `apcore-kit/toolkit`.
   */
  protected async discoverExtensions(): Promise<number> {
    return this.registry.discover({
      roots: this.options.extensionsDir ? [this.options.extensionsDir] : undefined,
      config: this.options.extensionsDir ? undefined : (this.options.config as unknown),
    });
  }

  private async runInit(app?: HonoAppLike, routeOptions?: RouteScanOptions): Promise<void> {
    if (!this.settings.enabled) return;

    if (this.hasConfiguredExtensions()) {
      await this.discoverExtensions();
    }

    if (this.options.tools?.length) {
      await this.registerTools(this.options.tools);
    }

    await this.loadConfiguredBindings();

    if (app) {
      await this.scanRoutes(app, routeOptions);
    }

    // Surfaces start last, so every module is registered before a client can
    // list the tools.
    await this.startSurfaces();
  }

  /**
   * Register file-backed bindings before routes are scanned.
   *
   * The core entry leaves this empty; the Node entry loads YAML from disk.
   */
  protected async loadConfiguredBindings(): Promise<void> {}

  /**
   * Start configured standalone surfaces after every module is registered.
   *
   * The core entry leaves this empty; the Node entry starts MCP, CLI, and A2A.
   */
  protected async startSurfaces(): Promise<void> {}
}

/**
 * Create a {@link HonoApcore} instance.
 *
 * Sugar for `new HonoApcore(options)`, matching the `createX()` style the
 * Hono ecosystem uses.
 */
export function createApcore(options: HonoApcoreCoreOptions = {}): HonoApcore {
  return new HonoApcore(options);
}
