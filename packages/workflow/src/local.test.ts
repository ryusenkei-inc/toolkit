import { ConfigError } from '@ryusenkei/core';
import { describe, expect, it } from 'vitest';
import { localWorkflows } from './local.ts';
import { StepFailure, StepWait, type WorkflowDefinition, workflowTable } from './types.ts';

type Context = { log: string[] };

const note = (ctx: Context, entry: string) => async () => {
  ctx.log.push(entry);
  return null;
};

const runner = (definitions: readonly WorkflowDefinition<never, Context>[], context: Context = { log: [] }) => {
  const waits: number[] = [];
  const workflows = localWorkflows({
    table: workflowTable(definitions),
    within: (_input, run) => run(context),
    wait: async (ms) => void waits.push(ms),
  });
  return { workflows, waits, context };
};

describe('localWorkflows', () => {
  it('手順を順に実行して completed になること', async () => {
    const { workflows, context } = runner([
      {
        name: 'copy',
        run: async (step, payload: { n: number }, ctx) => {
          const a = await step.do('a', async () => payload.n + 1);
          await step.do('b', note(ctx, `b${a}`));
        },
      },
    ]);
    expect(await workflows.start({ id: 'r1', name: 'copy', payload: { n: 1 } })).toBe('started');
    await workflows.settled();
    expect(context.log).toEqual(['b2']);
    expect(await workflows.status('r1')).toEqual({ state: 'completed', error: null });
  });

  it('同じ ID の二重の起動は exists を返して実行しないこと', async () => {
    const { workflows, context } = runner([{ name: 'once', run: async (step, _p, ctx) => void (await step.do('a', note(ctx, 'a'))) }]);
    await workflows.start({ id: 'same', name: 'once', payload: null });
    expect(await workflows.start({ id: 'same', name: 'once', payload: null })).toBe('exists');
    await workflows.settled();
    expect(context.log).toEqual(['a']);
  });

  it('失敗した手順だけを指定の回数まで再試行すること', async () => {
    let calls = 0;
    const { workflows, waits, context } = runner([
      {
        name: 'flaky',
        run: async (step, _p, ctx) => {
          await step.do('first', note(ctx, 'first'));
          await step.do(
            'second',
            async () => {
              calls += 1;
              if (calls < 3) throw new Error('temporary');
              return null;
            },
            { retries: { limit: 3, delayMs: 100, backoff: 'linear' } },
          );
        },
      },
    ]);
    await workflows.start({ id: 'r', name: 'flaky', payload: null });
    await workflows.settled();
    expect(context.log).toEqual(['first']);
    expect(waits).toEqual([100, 200]);
    expect((await workflows.status('r'))?.state).toBe('completed');
  });

  it('再試行を使い切ると失敗のコードで failed にして failed を1回呼ぶこと', async () => {
    const failed: string[] = [];
    const { workflows } = runner([
      {
        name: 'broken',
        run: async (step) => {
          await step.do('x', async () => {
            throw Object.assign(new Error('boom'), { code: 'remote_down' });
          }, { retries: { limit: 2, delayMs: 1 } });
        },
        failed: async (_p, _c, code) => void failed.push(code),
      },
    ]);
    await workflows.start({ id: 'r', name: 'broken', payload: null });
    await workflows.settled();
    expect(await workflows.status('r')).toEqual({ state: 'failed', error: 'remote_down' });
    expect(failed).toEqual(['remote_down']);
  });

  it('StepFailure と設定の誤りは再試行しないこと', async () => {
    let calls = 0;
    const { workflows } = runner([
      { name: 'stop', run: async (step) => void (await step.do('x', async () => { calls += 1; throw new StepFailure('input_missing'); })) },
      { name: 'config', run: async (step) => void (await step.do('x', async () => { calls += 1; throw new ConfigError('KEY'); })) },
    ]);
    await workflows.start({ id: 'a', name: 'stop', payload: null });
    await workflows.start({ id: 'b', name: 'config', payload: null });
    await workflows.settled();
    expect(calls).toBe(2);
    expect(await workflows.status('a')).toEqual({ state: 'failed', error: 'input_missing' });
  });

  it('StepWait は待ってから同じ手順を実行し直し、再試行に数えないこと', async () => {
    let calls = 0;
    const { workflows, waits } = runner([
      {
        name: 'queued',
        run: async (step) => {
          await step.do('slot', async () => {
            calls += 1;
            if (calls <= 3) throw new StepWait(5_000);
            return calls;
          }, { retries: { limit: 0 } });
        },
      },
    ]);
    await workflows.start({ id: 'r', name: 'queued', payload: null });
    await workflows.settled();
    expect(waits).toEqual([5_000, 5_000, 5_000]);
    expect((await workflows.status('r'))?.state).toBe('completed');
  });

  it('取り消すと次の手順の前で止まり canceled になること', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { workflows, context } = runner([
      {
        name: 'long',
        run: async (step, _p, ctx) => {
          await step.do('a', async () => {
            await gate;
            return null;
          });
          await step.do('b', note(ctx, 'b'));
        },
      },
    ]);
    await workflows.start({ id: 'r', name: 'long', payload: null });
    await workflows.cancel('r');
    release();
    await workflows.settled();
    expect(context.log).toEqual([]);
    expect((await workflows.status('r'))?.state).toBe('canceled');
  });

  it('宣言のない名前は workflow_unknown で failed になること', async () => {
    const { workflows } = runner([]);
    await workflows.start({ id: 'r', name: 'missing', payload: null });
    await workflows.settled();
    expect(await workflows.status('r')).toEqual({ state: 'failed', error: 'workflow_unknown' });
  });

  it('ID の形でない ID は始めないこと', async () => {
    const { workflows } = runner([]);
    await expect(workflows.start({ id: 'a/b', name: 'x', payload: null })).rejects.toMatchObject({ code: 'workflow_id_invalid' });
    expect(await workflows.status('a/b')).toBeNull();
  });

  it('同じ名前の宣言は表を作るときに例外になること', () => {
    const run = async () => {};
    expect(() => workflowTable([{ name: 'a', run }, { name: 'a', run }])).toThrow('a');
  });
});
