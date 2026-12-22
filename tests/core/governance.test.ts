import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AllowAllAuthorizer,
  BoundEntry,
  Context,
  DenyAllAuthorizer,
  InMemoryApprovalHandler,
  InMemoryAuditSink,
  ModuleError,
  createIdentity,
} from 'apcore-kit/core';
import { ACL, Config } from 'apcore-kit/config';
import { createApcore as createEdgeApcore } from '../../src/core/apcore.js';
import { createApcore } from '../../src/core/apcore.node.js';
import type { ApToolDefinition } from '../../src/types.js';

const tools: ApToolDefinition[] = [
  { id: 'demo.allowed', description: 'Allowed', handler: () => ({ ok: true }) },
  { id: 'demo.admin', description: 'Admin only', handler: () => ({ admin: true }) },
  { id: 'demo.approval', description: 'Needs approval', handler: () => ({ approved: true }) },
  { id: 'demo.denied', description: 'Denied', handler: () => ({ denied: true }) },
];

function buildAcl(): ACL {
  return new ACL(
    [
      { callers: ['*'], targets: ['demo.allowed'], effect: 'allow', description: 'public' },
      {
        callers: ['*'],
        targets: ['demo.admin'],
        effect: 'allow',
        description: 'admins',
        conditions: { roles: ['admin'] },
      },
      {
        callers: ['*'],
        targets: ['demo.approval'],
        effect: 'allow',
        description: 'approval',
        approval: 'required',
      },
    ],
    'deny',
  );
}

describe('portable governance options', () => {
  it('wraps a Kit ACL with the edge-safe authorizer adapter', async () => {
    const ap = createEdgeApcore({
      acl: buildAcl(),
      tools,
      approvalHandler: new InMemoryApprovalHandler('approved'),
    });
    await ap.init();

    await expect(ap.executor.call('demo.allowed', {})).resolves.toEqual({ ok: true });
    await expect(ap.executor.call('demo.denied', {})).rejects.toMatchObject({ code: 'ACL_DENIED' });
    await expect(ap.executor.call('demo.approval', {})).resolves.toEqual({ approved: true });

    const admin = Context.create(createIdentity('alice', 'user', ['admin']));
    const user = Context.create(createIdentity('bob', 'user', []));
    await expect(ap.executor.call('demo.admin', {}, admin)).resolves.toEqual({ admin: true });
    await expect(ap.executor.call('demo.admin', {}, user)).rejects.toMatchObject({ code: 'ACL_DENIED' });

    // Visibility flows through the adapter's checkVisibility.
    expect(ap.executor.raw.getCallableDescriptor('demo.allowed')).not.toBeNull();
    expect(ap.executor.raw.getCallableDescriptor('demo.denied')).toBeNull();
    expect(ap.executor.raw.getCallableDescriptor('demo.admin', admin)).not.toBeNull();
    expect(ap.executor.raw.getCallableDescriptor('demo.admin', user)).toBeNull();
    expect(ap.executor.raw.getCallableDescriptor('demo.approval')).not.toBeNull();
  });

  it('denies approval-required calls when the governed handler rejects', async () => {
    const ap = createEdgeApcore({
      acl: buildAcl(),
      tools,
      approvalHandler: new InMemoryApprovalHandler('rejected'),
    });
    await ap.init();
    await expect(ap.executor.call('demo.approval', {})).rejects.toMatchObject({
      code: 'APPROVAL_DENIED',
    });
  });

  it('rejects an invalid acl object', () => {
    expect(() => createEdgeApcore({ acl: {} as never })).toThrow(TypeError);
  });

  it('accepts explicit Core authorizers', async () => {
    const allow = createEdgeApcore({ authorizer: new AllowAllAuthorizer(), tools });
    await allow.init();
    await expect(allow.executor.call('demo.allowed', {})).resolves.toEqual({ ok: true });

    const deny = createEdgeApcore({ authorizer: new DenyAllAuthorizer(), tools });
    await deny.init();
    await expect(deny.executor.call('demo.allowed', {})).rejects.toMatchObject({
      code: 'ACL_DENIED',
    });
  });

  it('fails closed when the authorizer throws', async () => {
    const brokenAcl = {
      asyncCheckAccess: async () => ({
        access: 'allow',
        approvalRequired: false,
        matchedRuleIndex: null,
        reason: 'ok',
      }),
      evaluateVisibility: () => {
        throw new Error('acl exploded');
      },
    };
    const ap = createEdgeApcore({ acl: brokenAcl as never, tools });
    await ap.init();
    await expect(ap.executor.call('demo.allowed', {})).rejects.toMatchObject({
      code: 'ACL_DENIED',
    });
    expect(ap.executor.raw.getCallableDescriptor('demo.allowed')).toBeNull();
  });

  it('rejects retired middleware option', () => {
    expect(() => createEdgeApcore({ middleware: [] } as never)).toThrow(
      expect.objectContaining({ code: 'CONFIG_INVALID' }) as unknown as Error,
    );
  });

  it('rejects retired Config keys on the edge entry', () => {
    for (const data of [
      { middleware: [] },
      { mcp: { middleware: null } },
      { pipeline: {} },
      { mcp: { pipeline: {} } },
    ]) {
      expect(() => createEdgeApcore({ config: new Config(data as Record<string, unknown>) })).toThrow(
        ModuleError,
      );
    }
  });

  it('discovers extensions from extensionsDir on the portable core', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hono-apcore-core-ext-'));
    await writeFile(join(dir, 'package.json'), '{"type":"module"}');
    await writeFile(
      join(dir, 'probe.js'),
      "export default { inputSchema: {type:'object'}, outputSchema: {type:'object'}, description: 'Probe', execute: () => ({ok: true}) };",
    );
    const ap = createEdgeApcore({ extensionsDir: dir });
    await ap.init();
    expect(ap.registry.list()).toContain('probe');
    await expect(ap.executor.call('probe', {})).resolves.toEqual({ ok: true });
  });

  it('compiles a live BoundEntry for network surfaces on the Node entry', async () => {
    const ap = createApcore({
      acl: buildAcl(),
      auditSink: new InMemoryAuditSink(),
      tools: [{ id: 'demo.allowed', description: 'Allowed', handler: () => ({ ok: true }) }],
    });
    await ap.init();
    const identitySource = {
      authenticate: async () => createIdentity('alice', 'user'),
      securitySchemes: () => ({}),
    };
    const bound = ap.executor.toBoundEntry('test-entry', identitySource);
    expect(bound).toBeInstanceOf(BoundEntry);
    expect(bound.remoteGovernanceReady).toBe(true);
    await expect(bound.call('demo.allowed', {}, Context.create())).resolves.toEqual({ ok: true });
  });
});
