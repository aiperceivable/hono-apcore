import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoundEntry, Executor, InMemoryAuditSink, Registry } from 'apcore-kit/core';
import { ACL, ACLAuthorizer } from 'apcore-kit/config';
import { ApcoreExecutor } from '../../src/core/executor.js';
import { ApcoreRegistry } from '../../src/core/registry.js';
import { ApcoreA2aService } from '../../src/a2a/apcore-a2a.service.js';
import type { ApcoreA2aOptions } from '../../src/types.js';

const serve = vi.fn((..._args: unknown[]) => undefined);
const asyncServe = vi.fn(async (..._args: unknown[]) => ({ mounted: true }));

vi.mock('apcore-kit/a2a', () => ({
  serve: (...args: unknown[]) => serve(...args),
  asyncServe: (...args: unknown[]) => asyncServe(...args),
}));

const auth = {
  authenticate: () => null,
  securitySchemes: () => ({ bearer: { type: 'http', scheme: 'bearer' } }),
};

async function build(
  options: ApcoreA2aOptions = {},
  governed = false,
): Promise<ApcoreA2aService> {
  const raw = new Registry();
  const registry = new ApcoreRegistry(raw);
  await registry.registerTool({ id: 'demo.ping', description: 'd', handler: () => ({}) });
  const executor = governed
    ? new Executor({
        registry: raw,
        authorizer: new ACLAuthorizer(new ACL([
          { callers: ['*'], targets: ['demo.ping'], effect: 'allow', description: 'Allow ping' },
        ], 'deny')),
        auditSink: new InMemoryAuditSink(),
        localZeroConfig: false,
        auditDisabled: false,
      })
    : new Executor({ registry: raw, localZeroConfig: true, auditDisabled: true });
  return new ApcoreA2aService(registry, new ApcoreExecutor(executor), options);
}

beforeEach(() => {
  serve.mockClear();
  asyncServe.mockClear();
});

describe('ApcoreA2aService', () => {
  it('forwards system skill, push notification and refusal-detail controls', async () => {
    const options = { sysModules: false, pushNotifications: true, discloseRefusalReason: true, auth };
    const service = await build(options, true);
    await service.asyncServe();
    expect(asyncServe.mock.calls[0][1]).toEqual(options);
    expect(asyncServe.mock.calls[0][0]).toBeInstanceOf(BoundEntry);
  });

  it('requires an authenticator for embedded ASGI-style serving', async () => {
    const service = await build();
    await expect(service.asyncServe()).rejects.toThrow(/authenticated requests/);
  });
  it('starts out stopped and counts the skills', async () => {
    const service = await build();
    expect(service.isRunning).toBe(false);
    expect(service.skillCount).toBe(1);
  });

  it('forwards the configured options to serve()', async () => {
    const service = await build({ name: 'agent', port: 9000, url: 'https://agent.example.com' });
    await service.start();

    expect(service.isRunning).toBe(true);
    expect(serve.mock.calls[0][1]).toEqual({
      name: 'agent',
      port: 9000,
      url: 'https://agent.example.com',
    });
    expect(serve.mock.calls[0][0]).toBeInstanceOf(Executor);
  });

  it('serves remote hosts from a BoundEntry with verified identity', async () => {
    const service = await build({
      name: 'agent', host: '0.0.0.0', port: 9000, auth,
    }, true);
    await service.start();
    expect(serve.mock.calls[0][0]).toBeInstanceOf(BoundEntry);
  });

  it('drops undefined options rather than forwarding them', async () => {
    const service = await build({ name: 'agent' });
    await service.start();
    expect(serve.mock.calls[0][1]).toEqual({ name: 'agent' });
  });

  it('merges overrides into asyncServe()', async () => {
    const service = await build({ name: 'agent', explorer: false, auth }, true);
    await expect(service.asyncServe({ explorer: true })).resolves.toEqual({ mounted: true });
    expect(asyncServe.mock.calls[0][1]).toEqual({ name: 'agent', explorer: true, auth });
  });

  it('marks itself stopped', async () => {
    const service = await build({ port: 9000 });
    await service.start();
    service.stop();
    expect(service.isRunning).toBe(false);
  });
});
