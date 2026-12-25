import { log, logCode, logId } from '@ryusenkei/core';
import { assertWorkflowId, failureCode, isFinalFailure, type Json, retriesOf, retryDelayMs, type StartInput, type Step, type StepOptions, StepWait, type WorkflowState, type Workflows, type WorkflowTable } from './types.ts';

/* 手元とテストの実行環境: 処理を同じプロセスの中で進め、状態をメモリに持つ（プロセスが終わると消える） */

export type LocalWorkflowsOptions<Context> = Readonly<{
  table: WorkflowTable<Context>;
  /** 開始の入力から処理の context を作る */
  context: (input: StartInput) => Context | Promise<Context>;
  /** 待ちの実装（既定は setTimeout。テストは即時に返す関数を渡す） */
  wait?: (ms: number) => Promise<void>;
}>;

export type LocalWorkflows = Workflows &
  Readonly<{
    /** 実行中の処理が全部終わるまで待つ（処理が始めた処理も含む） */
    settled: () => Promise<void>;
  }>;

type Instance = { state: WorkflowState; error: string | null; canceled: boolean };

class Canceled extends Error {}

const timer = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function localWorkflows<Context>({ table, context, wait = timer }: LocalWorkflowsOptions<Context>): LocalWorkflows {
  const instances = new Map<string, Instance>();
  const pending = new Set<Promise<void>>();

  const stepOf = (instance: Instance, input: StartInput): Step => {
    const results = new Map<string, Json>();
    const slept = new Set<string>();
    const open = () => {
      if (instance.canceled) throw new Canceled();
    };
    return {
      do: async <T extends Json>(name: string, run: () => Promise<T>, options?: StepOptions): Promise<T> => {
        if (results.has(name)) return results.get(name) as T;
        const retries = retriesOf(options);
        for (let attempt = 1; ; ) {
          open();
          try {
            const value = await run();
            results.set(name, value);
            return value;
          } catch (e) {
            if (e instanceof StepWait) {
              await wait(e.waitMs);
              continue;
            }
            const final = isFinalFailure(e) || attempt > retries.limit;
            log('error', 'workflow_step_failed', { run: logId(input.id), workflow: logCode(input.name), attempt, final, code: logCode(failureCode(e)) });
            if (final) throw e;
            await wait(retryDelayMs(retries, attempt));
            attempt += 1;
          }
        }
      },
      sleep: async (name: string, ms: number): Promise<void> => {
        if (slept.has(name)) return;
        open();
        await wait(ms);
        slept.add(name);
      },
    };
  };

  const execute = async (instance: Instance, input: StartInput): Promise<void> => {
    const definition = table.get(input.name);
    if (!definition) {
      Object.assign(instance, { state: 'failed', error: 'workflow_unknown' });
      return;
    }
    const ctx = await context(input);
    try {
      await definition.run(stepOf(instance, input), input.payload, ctx);
      instance.state = 'completed';
    } catch (e) {
      if (e instanceof Canceled) return;
      const code = failureCode(e);
      Object.assign(instance, { state: 'failed', error: code });
      await definition.failed?.(input.payload, ctx, code).catch((error: unknown) => log('error', 'workflow_failed_hook_failed', { run: logId(input.id), workflow: logCode(input.name), error }));
    }
  };

  return {
    start: async (input) => {
      assertWorkflowId(input.id);
      if (instances.has(input.id)) return 'exists';
      const instance: Instance = { state: 'running', error: null, canceled: false };
      instances.set(input.id, instance);
      const done = Promise.resolve()
        .then(() => execute(instance, input))
        .catch((error: unknown) => {
          Object.assign(instance, { state: 'failed', error: failureCode(error) });
          log('error', 'workflow_context_failed', { run: logId(input.id), workflow: logCode(input.name), error });
        })
        .finally(() => pending.delete(done));
      pending.add(done);
      return 'started';
    },
    cancel: async (id) => {
      const instance = instances.get(id);
      if (instance?.state !== 'running') return;
      Object.assign(instance, { state: 'canceled', canceled: true });
    },
    status: async (id) => {
      const instance = instances.get(id);
      return instance ? { state: instance.state, error: instance.error } : null;
    },
    settled: async () => {
      while (pending.size) await Promise.all(pending);
    },
  };
}
