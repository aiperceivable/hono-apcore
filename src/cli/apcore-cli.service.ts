import { createApprovalResult, Executor } from 'apcore-kit/core';
import type {
  ApprovalBinding,
  ApprovalConsumeResult,
  ApprovalHandler,
  ApprovalRequest,
  ApprovalResult,
  ApprovalVerification,
} from 'apcore-kit/core';
import { ApcoreExecutor } from '../core/executor.js';
import type { ApcoreRegistry } from '../core/registry.js';
import type { ApcoreCliOptions } from '../types.js';

interface CliApprovalState {
  autoApprove: boolean;
  timeout?: number;
}

interface HookableProgram {
  hook?: (event: string, handler: (...args: unknown[]) => unknown) => unknown;
}

function commandOptions(value: unknown): Record<string, unknown> {
  if (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { opts?: unknown }).opts === 'function'
  ) {
    return (value as { opts: () => Record<string, unknown> }).opts();
  }
  return {};
}

/** CLI approval state is shared per underlying governed Executor. */
const approvalStates = new WeakMap<object, CliApprovalState>();

function approvalStateFor(executor: object): CliApprovalState {
  let state = approvalStates.get(executor);
  if (!state) {
    state = { autoApprove: false };
    approvalStates.set(executor, state);
  }
  return state;
}

/**
 * Three-method governed `ApprovalHandler` for embedded CLI invocations.
 *
 * The CLI's `--yes` and `--approval-timeout` flags are captured from the
 * Commander action options in the preAction hook and applied through the
 * CLI's terminal approval flow. Resumable approvals are not supported here.
 */
class CliApprovalHandlerBridge implements ApprovalHandler {
  constructor(private readonly state: CliApprovalState) {}

  async requestApproval(request: ApprovalRequest): Promise<ApprovalResult> {
    const cli = await import('apcore-kit/cli');
    try {
      await cli.checkApproval(
        { moduleId: request.moduleId, annotations: request.annotations } as never,
        this.state.autoApprove,
        this.state.timeout,
        true,
      );
      return createApprovalResult({ status: 'approved', approvedBy: 'cli' });
    } catch (error) {
      const status = error instanceof cli.ApprovalTimeoutError ? 'timeout' : 'rejected';
      const reason =
        error instanceof Error ? error.message : 'CLI approval prompt failed';
      return createApprovalResult({ status, reason });
    }
  }

  async verifyApproval(
    _credential: string,
    _binding: ApprovalBinding,
    _nowMs: number,
  ): Promise<ApprovalVerification> {
    return { valid: false, status: 'rejected', reason: 'CLI does not support resumable approvals' };
  }

  async consumeApproval(
    _credential: string,
    _binding: ApprovalBinding,
    _nowMs: number,
  ): Promise<ApprovalConsumeResult> {
    return { consumed: false, status: 'rejected', reason: 'CLI does not support resumable approvals' };
  }
}

/**
 * Exposes the apcore CLI surface for a Hono app: build a Commander program
 * whose commands are the app's registered apcore modules.
 *
 * `apcore-kit/cli/embedded` is loaded lazily so importing `hono-apcore` never
 * pulls in the CLI stack unless this service is used. The program projects
 * the supplied in-memory `Registry` and governed `Executor` directly.
 *
 * @example
 * ```ts
 * const cli = new ApcoreCliService(apcore.registry, { progName: 'my-app' });
 * const program = await cli.createProgram();
 * await cli.configureManHelp(program, 'my-app', '1.0.0', 'My Hono app');
 * program.parse();
 * ```
 */
export class ApcoreCliService {
  private configured = false;
  private fallbackExecutor?: ApcoreExecutor;

  constructor(
    private readonly registry: ApcoreRegistry,
    private readonly options: ApcoreCliOptions = {},
    private readonly executor?: ApcoreExecutor,
  ) {}

  /** Number of modules currently registered. */
  get moduleCount(): number {
    return this.registry.count;
  }

  /**
   * Build a Commander program exposing the registered modules.
   *
   * Built-in apcore options (`--input`, `--yes`, `--large-input`, `--format`)
   * are hidden by default; `--verbose-help` / `verboseHelp` reveals them.
   *
   * @param _extensionsDir - Accepted for backwards compatibility; the
   *   embedded CLI dispatches against the supplied registry.
   */
  async createProgram(_extensionsDir?: string): Promise<unknown> {
    const { createCli } = await import('apcore-kit/cli/embedded');
    await this.applyModuleOptions();

    const executor = this.resolveExecutor();
    const raw = executor.raw;
    const state = approvalStateFor(raw);
    const governanceState = raw.governanceState();
    if (!governanceState.approvalHandlerConfigured) {
      raw.bindApprovalHandler(new CliApprovalHandlerBridge(state));
    }

    const program = createCli({
      registry: this.registry.raw as never,
      executor: raw as never,
      progName: this.options.progName,
      allOptions: this.options.verboseHelp ?? false,
    }) as unknown as HookableProgram;

    program.hook?.('preAction', (_parent, command) => {
      const options = commandOptions(command);
      state.autoApprove = options['yes'] === true;
      state.timeout =
        typeof options['approvalTimeout'] === 'number'
          ? (options['approvalTimeout'] as number)
          : undefined;
    });
    program.hook?.('postAction', () => {
      state.autoApprove = false;
      state.timeout = undefined;
    });

    return program;
  }

  /**
   * Add `--help --man` support to an existing Commander program, so
   * `<prog> --help --man` writes a full man page to stdout.
   */
  async configureManHelp(
    program: unknown,
    progName: string,
    version: string,
    description?: string,
    docsUrl?: string,
  ): Promise<void> {
    const cli = await import('apcore-kit/cli');
    (
      cli.configureManHelp as (
        program: unknown,
        progName: string,
        version: string,
        description?: string,
        docsUrl?: string,
      ) => void
    )(program, progName, version, description, docsUrl ?? this.options.docsUrl ?? undefined);
  }

  /** Update the docs URL used by man pages and per-command help output. */
  async setDocsUrl(url: string | null): Promise<void> {
    const cli = await import('apcore-kit/cli');
    (cli.setDocsUrl as (url: string | null) => void)(url);
  }

  /** Toggle verbose help — when on, `--help` lists the built-in apcore options. */
  async setVerboseHelp(verbose: boolean): Promise<void> {
    const cli = await import('apcore-kit/cli');
    (cli.setVerboseHelp as (verbose: boolean) => void)(verbose);
  }

  private resolveExecutor(): ApcoreExecutor {
    if (this.executor) return this.executor;
    if (!this.fallbackExecutor) {
      this.fallbackExecutor = new ApcoreExecutor(
        new Executor({
          registry: this.registry.raw,
          localZeroConfig: true,
          auditDisabled: true,
        }),
      );
    }
    return this.fallbackExecutor;
  }

  /**
   * Apply the module-level `docsUrl` / `verboseHelp` defaults once, the first
   * time a program is built.
   */
  private async applyModuleOptions(): Promise<void> {
    if (this.configured) return;
    this.configured = true;

    if (this.options.docsUrl !== undefined) {
      await this.setDocsUrl(this.options.docsUrl);
    }
    if (this.options.verboseHelp !== undefined) {
      await this.setVerboseHelp(this.options.verboseHelp);
    }
  }
}
