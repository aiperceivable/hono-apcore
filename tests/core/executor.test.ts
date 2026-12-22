import { describe, expect, it } from 'vitest';
import { ExecutionPolicy, Executor, InMemoryApprovalHandler, PolicyRule, Registry } from 'apcore-kit/core';
import { createApcore } from '../../src/core/apcore.node.js';
import { ApcoreExecutor } from '../../src/core/executor.js';
import { ApcoreRegistry } from '../../src/core/registry.js';

async function buildExecutor(): Promise<ApcoreExecutor> {
  const registry = new Registry();

  await new ApcoreRegistry(registry).registerTool({
    id: 'demo.echo',
    description: 'Echo the value back',
    inputSchema: {
      type: 'object',
      properties: { value: { type: 'string' } },
      required: ['value'],
    },
    outputSchema: { type: 'object', properties: { value: { type: 'string' } } },
    handler: (inputs) => ({ value: inputs.value }),
  });

  return new ApcoreExecutor(new Executor({ registry, localZeroConfig: true, auditDisabled: true }));
}

describe('ApcoreExecutor', () => {
  it('uses the live policy after the startup policy is cleared or replaced', async () => {
    const policy = new ExecutionPolicy([new PolicyRule('demo.run', { requiresApproval: true })], { strict: true });
    const ap = createApcore({ executorOptions: { policy, approvalHandler: new InMemoryApprovalHandler('rejected') },
      tools: [{ id: 'demo.run', description: 'Run', handler: () => ({ done: true }) }],
    });
    await ap.init();
    ap.executor.raw.setPolicy(null);
    const [output] = await ap.executor.callWithTrace('demo.run', {}, null);
    expect(output).toEqual({ done: true });
    ap.executor.raw.setPolicy(policy);
    await expect(ap.executor.callWithTrace('demo.run', {}, null))
      .rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  });
  it('exposes the underlying executor', async () => {
    const executor = await buildExecutor();
    expect(executor.raw).toBeInstanceOf(Executor);
  });

  it('calls a module', async () => {
    const executor = await buildExecutor();
    await expect(executor.call('demo.echo', { value: 'hi' })).resolves.toEqual({ value: 'hi' });
  });

  it('traces calls and notifies Step 11 outcome observers through the SDK pipeline', async () => {
    const executor = await buildExecutor();
    const observed: unknown[] = [];
    expect(executor.addOutcomeObserver({ observe: (outcome) => { observed.push(outcome); } }))
      .toBe(executor);
    const [output, trace] = await executor.callWithTrace('demo.echo', { value: 'hi' });
    expect(output).toEqual({ value: 'hi' });
    expect(trace.steps.length).toBeGreaterThan(0);
    expect(trace.steps.map((step) => step.name)).toContain('execute');
    expect(observed).toHaveLength(1);
    await expect(executor.callWithTrace('demo.echo', null)).rejects.toThrow();
  });

  it('normalises nullish inputs to an empty object', async () => {
    const executor = await buildExecutor();
    await expect(executor.call('demo.echo', null)).rejects.toThrow();
    await expect(executor.call('demo.echo')).rejects.toThrow();
  });

  it('validates without executing', async () => {
    const executor = await buildExecutor();
    const ok = await executor.validate('demo.echo', { value: 'hi' });
    expect(ok.valid).toBe(true);

    const bad = await executor.validate('demo.echo', {});
    expect(bad.valid).toBe(false);
  });

  it('streams a non-streaming module as a single chunk', async () => {
    const executor = await buildExecutor();
    const chunks: Record<string, unknown>[] = [];
    for await (const chunk of executor.stream('demo.echo', { value: 'hi' })) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual([{ value: 'hi' }]);
  });
});
