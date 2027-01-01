import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it } from 'vitest';
import { StepFailure, StepWait, type WorkflowDefinition, workflowTable } from '../types.ts';
import { type CloudflareStep, cloudflareWorkflows, runCloudflareWorkflow, type WorkflowBinding } from './index.ts';

/* Cloudflare の手順の振る舞いの写し: 戻り値を名前で保存し、設定の回数まで再試行し、使い切ると例外の文だけを投げ直す
   - 手順の関数は、呼んだ側の AsyncLocalStorage の文脈でなく、エンジンを作った時点の文脈で流す（本物は呼んだ側の文脈を引き継がない） */
class Evicted extends Error {}

function fakeEngine(options: { evictAt?: string } = {}) {
  const results = new Map<string, string>();
  const sleeps: string[] = [];
  const attempts = new Map<string, number>();
  const engineContext = AsyncLocalStorage.snapshot();
  const step: CloudflareStep = {
    do: async <T,>(name: string, config: Parameters<CloudflareStep['do']>[1], run: () => Promise<T>): Promise<T> => {
      const saved = results.get(name);
      if (saved !== undefined) return JSON.parse(saved) as T;
      if (options.evictAt === name) {
        delete options.evictAt;
        throw new Evicted();
      }
      for (let attempt = 0; ; attempt++) {
        attempts.set(name, (attempts.get(name) ?? 0) + 1);
        try {
          const value = await engineContext(run);
          results.set(name, JSON.stringify(value));
          return value;
        } catch (e) {
          if (attempt >= config.retries.limit) throw new Error((e as Error).message);
        }
      }
    },
    sleep: async (name) => void sleeps.push(name),
  };
  return { step, sleeps, attempts };
}

type Context = { log: string[] };

const event = (name: string, payload: null | Readonly<Record<string, number>> = null) => ({ instanceId: 'run-1', payload: { name, payload } });

const runWith = (definitions: readonly WorkflowDefinition<never, Context>[], step: CloudflareStep, ctx: Context, name: string) => runCloudflareWorkflow(workflowTable(definitions), event(name), step, (_input, run) => run(ctx));

describe('runCloudflareWorkflow', () => {
  it('再開のときに保存済みの手順を実行しないこと', async () => {
    const ctx: Context = { log: [] };
    const definition: WorkflowDefinition<null, Context> = {
      name: 'copy',
      run: async (step, _p, c) => {
        for (const part of ['a', 'b', 'c'])
          await step.do(part, async () => {
            c.log.push(part);
            return part;
          });
      },
    };
    const engine = fakeEngine({ evictAt: 'c' });
    await expect(runWith([definition], engine.step, ctx, 'copy')).rejects.toBeInstanceOf(Evicted);
    await runWith([definition], engine.step, ctx, 'copy');
    expect(ctx.log).toEqual(['a', 'b', 'c']);
  });

  it('手順の関数を、step.do を呼んだ時点の AsyncLocalStorage の文脈で流すこと', async () => {
    const storage = new AsyncLocalStorage<string>();
    const seen: (string | undefined)[] = [];
    const definition: WorkflowDefinition<null, Context> = {
      name: 'scoped',
      run: async (step) => {
        await step.do('a', async () => (seen.push(storage.getStore()), null));
        await step.do('b', async () => (seen.push(storage.getStore()), null), { retries: { limit: 1 } });
      },
    };
    await runCloudflareWorkflow(workflowTable([definition]), event('scoped'), fakeEngine().step, (_input, run) => storage.run('caller', () => run({ log: [] })));
    expect(seen).toEqual(['caller', 'caller']);
  });

  it('StepWait は Cloudflare の再試行に渡さず、待ってから次の名前の手順で実行し直すこと', async () => {
    let calls = 0;
    const engine = fakeEngine();
    await runWith(
      [
        {
          name: 'queued',
          run: async (step) => {
            await step.do('slot', async () => {
              calls += 1;
              if (calls <= 2) throw new StepWait(1_000);
              return calls;
            });
          },
        },
      ],
      engine.step,
      { log: [] },
      'queued',
    );
    expect(engine.sleeps).toEqual(['slot:wait', 'slot#1:wait']);
    expect([...engine.attempts.keys()]).toEqual(['slot', 'slot#1', 'slot#2']);
  });

  it('再試行しない失敗は1回で止め、failed を手順として呼んでからコードで失敗にすること', async () => {
    const engine = fakeEngine();
    const failed: string[] = [];
    const run = runWith(
      [
        {
          name: 'stop',
          run: async (step) => void (await step.do('x', async () => { throw new StepFailure('input_missing'); })),
          failed: async (_p, _c, code) => void failed.push(code),
        },
      ],
      engine.step,
      { log: [] },
      'stop',
    );
    await expect(run).rejects.toMatchObject({ code: 'input_missing' });
    expect(engine.attempts.get('x')).toBe(1);
    expect(engine.attempts.get('workflow:failed')).toBe(1);
    expect(failed).toEqual(['input_missing']);
  });

  it('再試行を使い切った失敗は例外の code をコードにすること', async () => {
    const engine = fakeEngine();
    const failed: string[] = [];
    const run = runWith(
      [
        {
          name: 'broken',
          run: async (step) => void (await step.do('x', async () => { throw Object.assign(new Error('Remote is down'), { code: 'remote_down' }); }, { retries: { limit: 2 } })),
          failed: async (_p, _c, code) => void failed.push(code),
        },
      ],
      engine.step,
      { log: [] },
      'broken',
    );
    await expect(run).rejects.toThrow('remote_down');
    expect(engine.attempts.get('x')).toBe(3);
    expect(failed).toEqual(['remote_down']);
  });
});

function fakeBinding() {
  const instances = new Map<string, { status: string; error?: { message: string } }>();
  const binding: WorkflowBinding = {
    create: async ({ id }) => {
      if (instances.has(id)) throw new Error(`(instance.already_exists) Workflow instance with id "${id}" already exists`);
      instances.set(id, { status: 'queued' });
    },
    get: async (id) => {
      const found = instances.get(id);
      if (!found) throw new Error('instance.not_found');
      return { status: async () => found, terminate: async () => void (found.status = 'terminated') };
    },
  };
  return { binding, instances };
}

describe('cloudflareWorkflows', () => {
  it('同じ ID の作成は exists を返すこと', async () => {
    const workflows = cloudflareWorkflows(fakeBinding().binding);
    expect(await workflows.start({ id: 'a', name: 'x', payload: null })).toBe('started');
    expect(await workflows.start({ id: 'a', name: 'x', payload: null })).toBe('exists');
  });

  it('状態を写し、失敗は文のコードを返すこと', async () => {
    const { binding, instances } = fakeBinding();
    const workflows = cloudflareWorkflows(binding);
    await workflows.start({ id: 'a', name: 'x', payload: null });
    expect(await workflows.status('a')).toEqual({ state: 'running', error: null });
    instances.set('a', { status: 'errored', error: { message: 'input_missing' } });
    expect(await workflows.status('a')).toEqual({ state: 'failed', error: 'input_missing' });
    expect(await workflows.status('none')).toBeNull();
  });

  it('取り消しは実行中だけを止めること', async () => {
    const { binding, instances } = fakeBinding();
    const workflows = cloudflareWorkflows(binding);
    await workflows.start({ id: 'a', name: 'x', payload: null });
    await workflows.cancel('a');
    expect(instances.get('a')?.status).toBe('terminated');
    instances.set('a', { status: 'complete' });
    await workflows.cancel('a');
    expect(instances.get('a')?.status).toBe('complete');
    await workflows.cancel('none');
  });
});
