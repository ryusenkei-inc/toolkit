// AsyncLocalStorage の型だけを `@types/node` から読む（出力の型定義には残らない）
/// <reference types="node" />
import { AsyncLocalStorage } from 'node:async_hooks';
import { log, logCode, logId } from '../../index.ts';
import { assertWorkflowId, DEFAULT_RETRIES, failureCode, isFinalFailure, type Json, type Retries, retriesOf, type StartInput, type Step, StepFailure, type StepOptions, StepWait, type WorkflowState, type Within, type Workflows, type WorkflowTable } from '../types.ts';

/* Cloudflare Workflows の実装
   - 1つの WorkflowEntrypoint のクラスが全部の宣言を受け、インスタンスの入力 { name, payload } の name で宣言を引く
   - 手順の戻り値は封筒 { value } | { wait } | { fail } で保存する。StepWait と再試行しない失敗を Cloudflare の再試行に渡さないため
   - 再試行する失敗は、コードを文にした Error で投げ直す（Cloudflare は例外の文だけを run に戻すため）
   - 手順の関数は、Cloudflare が呼ぶため、呼んだ側の AsyncLocalStorage の文脈を失う。呼んだ時点の文脈を取り、その文脈で流す
   - AsyncLocalStorage は `node:async_hooks`。Workers は互換のフラグ `nodejs_als` か `nodejs_compat` が要る */

/** Cloudflare の手順の設定（WorkflowStepConfig の使う部分） */
type CloudflareStepConfig = Readonly<{ retries: Readonly<{ limit: number; delay: number; backoff: 'constant' | 'linear' | 'exponential' }> }>;

/** Cloudflare の WorkflowStep（使う部分） */
export type CloudflareStep = Readonly<{
  do: <T>(name: string, config: CloudflareStepConfig, run: () => Promise<T>) => Promise<T>;
  sleep: (name: string, duration: number) => Promise<void>;
}>;

/** インスタンスの入力 */
export type CloudflareParams = Readonly<{ name: string; payload: Json }>;

/** Cloudflare の WorkflowEvent（使う部分） */
export type CloudflareEvent = Readonly<{ instanceId: string; payload: CloudflareParams }>;

/** Cloudflare の Workflow のバインディング（使う部分） */
export type WorkflowBinding = Readonly<{
  create: (options: Readonly<{ id: string; params: CloudflareParams }>) => Promise<unknown>;
  get: (id: string) => Promise<
    Readonly<{
      status: () => Promise<Readonly<{ status: string; error?: Readonly<{ message?: string }> | string | null }>>;
      terminate: () => Promise<void>;
    }>
  >;
}>;

const configOf = ({ limit, delayMs, backoff }: Retries): CloudflareStepConfig => ({ retries: { limit, delay: delayMs, backoff } });

type Envelope = Readonly<{ value: Json }> | Readonly<{ wait: number }> | Readonly<{ fail: string }>;

function cloudflareStep(step: CloudflareStep, input: StartInput): Step {
  return {
    do: async <T extends Json>(name: string, run: () => Promise<T>, options?: StepOptions): Promise<T> => {
      const config = configOf(retriesOf(options));
      const inCallerContext = AsyncLocalStorage.snapshot();
      for (let turn = 0; ; turn++) {
        const key = turn === 0 ? name : `${name}#${turn}`;
        const result = await step.do<Envelope>(key, config, async () => {
          try {
            return { value: await inCallerContext(run) };
          } catch (e) {
            if (e instanceof StepWait) return { wait: e.waitMs };
            const code = failureCode(e);
            const final = isFinalFailure(e);
            log('error', 'workflow_step_failed', { run: logId(input.id), workflow: logCode(input.name), final, code: logCode(code) });
            if (final) return { fail: code };
            throw new Error(code, { cause: e });
          }
        });
        if ('value' in result) return result.value as T;
        if ('fail' in result) throw new StepFailure(result.fail);
        await step.sleep(`${key}:wait`, result.wait);
      }
    },
    sleep: (name, ms) => step.sleep(name, ms),
  };
}

/**
 * WorkflowEntrypoint の run から呼ぶ
 * - within: 開始の入力から処理の context を作り、その文脈で実行する（再開のたびに呼ぶ）
 * - 失敗で終わるときは、宣言の failed を手順として1回呼んでから例外を投げ直す（インスタンスは errored になり、状態の error は失敗のコード）
 */
export async function runCloudflareWorkflow<Context>(table: WorkflowTable<Context>, event: CloudflareEvent, step: CloudflareStep, within: Within<Context>): Promise<void> {
  const input: StartInput = { id: event.instanceId, name: event.payload.name, payload: event.payload.payload };
  const definition = table.get(input.name);
  if (!definition) throw new StepFailure('workflow_unknown');
  const workflow = cloudflareStep(step, input);
  await within(input, async (ctx) => {
    try {
      await definition.run(workflow, input.payload, ctx);
    } catch (e) {
      const code = failureCode(e);
      const failed = definition.failed;
      if (failed) await step.do('workflow:failed', configOf(DEFAULT_RETRIES), () => failed(input.payload, ctx, code).then(() => null));
      throw e;
    }
  });
}

const STATES: Readonly<Record<string, WorkflowState>> = { complete: 'completed', errored: 'failed', terminated: 'canceled' };

const notFound = (e: unknown) => /not_found/.test(String((e as { message?: unknown } | null)?.message));

/** Workflow のバインディングで処理を始め、止め、状態を読む */
export function cloudflareWorkflows(binding: WorkflowBinding): Workflows {
  const instance = async (id: string) => {
    try {
      return await binding.get(id);
    } catch (e) {
      if (notFound(e)) return null;
      throw e;
    }
  };
  return {
    start: async ({ id, name, payload }) => {
      assertWorkflowId(id);
      try {
        await binding.create({ id, params: { name, payload } });
        return 'started';
      } catch (e) {
        if (/already_exists/.test(String((e as { message?: unknown } | null)?.message))) return 'exists';
        throw e;
      }
    },
    cancel: async (id) => {
      const found = await instance(id);
      if (!found) return;
      const { status } = await found.status();
      if (!(status in STATES)) await found.terminate();
    },
    status: async (id) => {
      const found = await instance(id);
      if (!found) return null;
      const { status, error } = await found.status();
      const code = typeof error === 'string' ? error : (error?.message ?? null);
      const state = STATES[status] ?? 'running';
      return { state, error: state === 'failed' ? failureCode({ message: code }) : null };
    },
  };
}
