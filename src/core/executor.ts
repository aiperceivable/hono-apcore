import { BoundEntry, Executor, compileBoundEntry } from 'apcore-kit/core';
import type {
  ApprovalHandler,
  AuditSink,
  Authorizer,
  Clock,
  Context,
  ExecutionPolicy,
  OutcomeObserver,
  PreflightResult,
} from 'apcore-kit/core';

/**
 * Thin wrapper around the upstream governed `Executor`.
 *
 * Every delegation normalises `null` / `undefined` inputs to `{}` so callers
 * never have to think about nullability at the call site.
 */
export class ApcoreExecutor {
  constructor(
    private readonly executor: Executor,
    private readonly executorOptions?: Omit<ConstructorParameters<typeof Executor>[0], 'registry'>,
  ) {}

  /** The underlying Core `Executor`. */
  get raw(): Executor {
    return this.executor;
  }

  /**
   * Attach a read-only Step 11 `OutcomeObserver` to the governed executor.
   *
   * The 0.35 executor has no editable middleware chain; observers receive the
   * settled, redacted outcome.
   */
  addOutcomeObserver(observer: OutcomeObserver): this {
    this.executor.addOutcomeObserver(observer);
    return this;
  }

  /** Execute with an SDK pipeline trace. */
  callWithTrace(
    moduleId: string,
    inputs?: Record<string, unknown> | null,
    context?: Context | null,
  ): ReturnType<Executor['callWithTrace']> {
    return this.executor.callWithTrace(moduleId, inputs ?? {}, context);
  }

  /**
   * Execute a module by ID.
   *
   * @param moduleId - Fully-qualified module identifier (e.g. `"todo.list"`).
   * @param inputs   - Key/value inputs; `null` / `undefined` become `{}`.
   * @param context  - Optional execution context (identity, trace, data).
   */
  async call(
    moduleId: string,
    inputs?: Record<string, unknown> | null,
    context?: Context | null,
  ): Promise<Record<string, unknown>> {
    return this.executor.call(moduleId, inputs ?? {}, context);
  }

  /**
   * Stream execution results from a module, yielding each chunk produced by
   * the upstream generator.
   */
  async *stream(
    moduleId: string,
    inputs?: Record<string, unknown> | null,
    context?: Context | null,
  ): AsyncGenerator<Record<string, unknown>> {
    yield* this.executor.stream(moduleId, inputs ?? {}, context);
  }

  /**
   * Run preflight checks — schema, authorization, approval, call-chain —
   * without executing the module.
   */
  validate(
    moduleId: string,
    inputs?: Record<string, unknown> | null,
    context?: Context | null,
  ): Promise<PreflightResult> {
    return this.executor.validate(moduleId, inputs ?? {}, context);
  }

  /**
   * Compile a Core `BoundEntry` for a network-exposed surface (MCP or A2A)
   * from this executor's live governance providers and typed extensions.
   *
   * Network surfaces require a live `BoundEntry` with a trusted identity
   * source, a non-permissive authorizer, and a real audit sink.
   */
  toBoundEntry(entryId: string, identitySource: unknown): BoundEntry {
    const cfg = (
      this.executor as unknown as {
        governedConfig?: {
          authorizer?: Authorizer | null;
          auditSink?: AuditSink | null;
          approvalHandler?: ApprovalHandler | null;
          policy?: ExecutionPolicy | null;
          approvalAuditCoordinator?: unknown;
          clock?: Clock | null;
        };
      }
    ).governedConfig;
    if (!cfg) {
      throw new Error('Cannot compile a BoundEntry from an unmanaged Executor');
    }
    const ext = this.executor.executionExtensions;
    return compileBoundEntry(
      this.executor.registry,
      { entryId, remote: true, mode: 'authorized', audit: 'required' },
      Executor as never,
      {
        authorizer: cfg.authorizer ?? null,
        auditSink: cfg.auditSink ?? null,
        approvalHandler: cfg.approvalHandler ?? null,
        policy: cfg.policy ?? null,
        approvalAuditCoordinator: cfg.approvalAuditCoordinator ?? null,
        normalizers: ext.normalizers,
        admissionGuards: ext.admissionGuards,
        resourceFactories: ext.resourceFactories,
        unitOfWorkFactory: ext.unitOfWorkFactory ?? undefined,
        outcomeObservers: ext.outcomeObservers,
        clock: cfg.clock ?? null,
        ...(this.executorOptions?.settingsProvider !== undefined
          ? { settingsProvider: this.executorOptions.settingsProvider }
          : {}),
        identitySource,
      },
    );
  }
}
