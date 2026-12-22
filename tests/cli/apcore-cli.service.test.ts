import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Executor, InMemoryApprovalHandler, Registry } from 'apcore-kit/core';
import { ApcoreRegistry } from '../../src/core/registry.js';
import { ApcoreExecutor } from '../../src/core/executor.js';
import { ApcoreCliService } from '../../src/cli/apcore-cli.service.js';

const createCli = vi.fn((..._args: unknown[]): unknown => ({ name: 'program', hook: vi.fn() }));
const configureManHelp = vi.fn();
const setDocsUrl = vi.fn();
const setVerboseHelp = vi.fn();
const checkApproval = vi.fn(async (..._args: unknown[]) => undefined);

vi.mock('apcore-kit/cli/embedded', () => ({
  createCli: (...args: unknown[]) => createCli(...args),
}));

vi.mock('apcore-kit/cli', () => ({
  ApprovalTimeoutError: class ApprovalTimeoutError extends Error {},
  checkApproval: (...args: unknown[]) => checkApproval(...args),
  configureManHelp: (...args: unknown[]) => configureManHelp(...args),
  setDocsUrl: (...args: unknown[]) => setDocsUrl(...args),
  setVerboseHelp: (...args: unknown[]) => setVerboseHelp(...args),
}));

let registry: ApcoreRegistry;

beforeEach(() => {
  registry = new ApcoreRegistry(new Registry());
  createCli.mockClear();
  configureManHelp.mockClear();
  setDocsUrl.mockClear();
  setVerboseHelp.mockClear();
  checkApproval.mockClear();
});

describe('ApcoreCliService', () => {
  it('reports the module count', async () => {
    await registry.registerTool({ id: 'a.b', description: 'd', handler: () => ({}) });
    expect(new ApcoreCliService(registry).moduleCount).toBe(1);
  });

  it('builds a program with the configured defaults', async () => {
    const service = new ApcoreCliService(registry, {
      extensionsDir: './ext',
      progName: 'demo',
      verboseHelp: true,
    });

    await expect(service.createProgram()).resolves.toMatchObject({ name: 'program' });
    expect(createCli).toHaveBeenCalledWith(expect.objectContaining({
      progName: 'demo', allOptions: true,
      registry: expect.objectContaining({ list: expect.any(Function), getDefinition: expect.any(Function) }),
      executor: expect.objectContaining({ call: expect.any(Function) }),
    }));
  });

  it('lets createProgram() accept an extensions directory override', async () => {
    const service = new ApcoreCliService(registry, { extensionsDir: './ext' });
    await service.createProgram('./other');
    expect(createCli).toHaveBeenCalledWith(expect.objectContaining({
      allOptions: false,
      registry: expect.objectContaining({ list: expect.any(Function) }),
    }));
  });

  it('uses the host executor so CLI calls keep ACL, policy and typed extensions', async () => {
    const executor = new ApcoreExecutor(new Executor({
      registry: registry.raw,
      localZeroConfig: true,
      auditDisabled: true,
      approvalHandler: new InMemoryApprovalHandler('rejected'),
    }));
    await new ApcoreCliService(registry, {}, executor).createProgram();
    expect(createCli).toHaveBeenCalledWith(expect.objectContaining({
      registry: expect.objectContaining({ list: expect.any(Function) }), executor: expect.objectContaining({
        call: expect.any(Function), validate: expect.any(Function),
      }),
    }));
  });

  it('binds a terminal approval handler when the host executor has none', async () => {
    const executor = new ApcoreExecutor(new Executor({
      registry: registry.raw,
      localZeroConfig: true,
      auditDisabled: true,
    }));
    expect(executor.raw.governanceState().approvalHandlerConfigured).toBe(false);
    await new ApcoreCliService(registry, {}, executor).createProgram();
    expect(executor.raw.governanceState().approvalHandlerConfigured).toBe(true);
  });

  it('keeps an application-supplied approval handler', async () => {
    const handler = new InMemoryApprovalHandler('rejected');
    const executor = new ApcoreExecutor(new Executor({
      registry: registry.raw,
      localZeroConfig: true,
      auditDisabled: true,
      approvalHandler: handler,
    }));
    await new ApcoreCliService(registry, {}, executor).createProgram();
    expect(executor.raw.governanceState().approvalHandlerConfigured).toBe(true);
  });

  it('applies docsUrl and verboseHelp once, on the first program build', async () => {
    const service = new ApcoreCliService(registry, {
      docsUrl: 'https://docs.example.com',
      verboseHelp: false,
    });

    await service.createProgram();
    await service.createProgram();

    expect(setDocsUrl).toHaveBeenCalledTimes(1);
    expect(setDocsUrl).toHaveBeenCalledWith('https://docs.example.com');
    expect(setVerboseHelp).toHaveBeenCalledTimes(1);
  });

  it('does not touch the module-level knobs when unset', async () => {
    await new ApcoreCliService(registry).createProgram();
    expect(setDocsUrl).not.toHaveBeenCalled();
    expect(setVerboseHelp).not.toHaveBeenCalled();
  });

  it('configures man help, defaulting the docs URL from the options', async () => {
    const service = new ApcoreCliService(registry, { docsUrl: 'https://docs.example.com' });
    const program = { name: 'program' };

    await service.configureManHelp(program, 'demo', '1.0.0', 'Demo');
    expect(configureManHelp).toHaveBeenCalledWith(
      program,
      'demo',
      '1.0.0',
      'Demo',
      'https://docs.example.com',
    );

    await service.configureManHelp(program, 'demo', '1.0.0', 'Demo', 'https://other');
    expect(configureManHelp.mock.calls[1][4]).toBe('https://other');
  });

  it('exposes the runtime setters', async () => {
    const service = new ApcoreCliService(registry);
    await service.setDocsUrl(null);
    await service.setVerboseHelp(true);

    expect(setDocsUrl).toHaveBeenCalledWith(null);
    expect(setVerboseHelp).toHaveBeenCalledWith(true);
  });

  it('applies CLI --yes / --approval-timeout hooks to the bound approval handler', async () => {
    const hooks: Record<string, (...args: unknown[]) => unknown> = {};
    createCli.mockImplementationOnce(() => ({
      name: 'program',
      hook: (event: string, handler: (...args: unknown[]) => unknown) => {
        hooks[event] = handler;
      },
    }));
    const raw = new Registry();
    const toolRegistry = new ApcoreRegistry(raw);
    await toolRegistry.registerTool({
      id: 'demo.guarded',
      description: 'Guarded',
      annotations: { requiresApproval: true },
      handler: () => ({ ok: true }),
    });
    const executor = new ApcoreExecutor(new Executor({
      registry: raw,
      localZeroConfig: true,
      auditDisabled: true,
    }));
    const service = new ApcoreCliService(toolRegistry, {}, executor);
    await service.createProgram();

    hooks['preAction']?.({}, { opts: () => ({ yes: true, approvalTimeout: 7 }) });
    await expect(executor.call('demo.guarded')).resolves.toEqual({ ok: true });
    expect(checkApproval).toHaveBeenCalledWith(
      expect.objectContaining({ moduleId: 'demo.guarded' }), true, 7, true,
    );

    hooks['postAction']?.({}, {});
    checkApproval.mockClear();
    await expect(executor.call('demo.guarded')).resolves.toEqual({ ok: true });
    expect(checkApproval).toHaveBeenCalledWith(
      expect.objectContaining({ moduleId: 'demo.guarded' }), false, undefined, true,
    );

    const handler = (executor.raw as unknown as {
      governedConfig: {
        approvalHandler: {
          verifyApproval: (c: string, b: unknown, n: number) => Promise<unknown>;
          consumeApproval: (c: string, b: unknown, n: number) => Promise<unknown>;
        };
      };
    }).governedConfig.approvalHandler;
    await expect(handler.verifyApproval('cred', {}, 0)).resolves.toMatchObject({
      valid: false, status: 'rejected',
    });
    await expect(handler.consumeApproval('cred', {}, 0)).resolves.toMatchObject({
      consumed: false, status: 'rejected',
    });

    checkApproval.mockRejectedValueOnce(new Error('terminal denied'));
    await expect(executor.call('demo.guarded')).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  });
});
