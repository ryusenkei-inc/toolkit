import { classifyFailure, UsageError } from '@ryusenkei/core';

/** 手順の戻り値と処理の入力（JSON で表せる値） */
export type Json = null | boolean | number | string | readonly Json[] | Readonly<{ [key: string]: Json }>;

/** 手順の再試行（limit は最初の実行の後の回数、delayMs は1回目の待ち） */
export type Retries = Readonly<{ limit: number; delayMs: number; backoff: 'constant' | 'linear' | 'exponential' }>;

/** 再試行の既定（Cloudflare Workflows の既定と同じ） */
export const DEFAULT_RETRIES: Retries = { limit: 5, delayMs: 10_000, backoff: 'exponential' };

export type StepOptions = Readonly<{ retries?: Partial<Retries> }>;

/**
 * 処理の手順
 * - do: 名前をつけた手順を実行し、戻り値を保存する。再開のときに保存済みの手順は実行せず戻り値を返す。名前は処理の中で一意
 * - sleep: 名前をつけて待つ。待ちの間、実行環境は処理を止めてよい
 */
export type Step = Readonly<{
  do: <T extends Json>(name: string, run: () => Promise<T>, options?: StepOptions) => Promise<T>;
  sleep: (name: string, ms: number) => Promise<void>;
}>;

/** 長い処理の宣言（context は Within が開始の入力から作る値） */
export type WorkflowDefinition<Payload extends Json, Context> = Readonly<{
  name: string;
  run: (step: Step, payload: Payload, context: Context) => Promise<void>;
  /** 処理が失敗で終わったときに1回呼ぶ（code は失敗のコード）。失敗を資源の状態に写す */
  failed?: (payload: Payload, context: Context, code: string) => Promise<void>;
}>;

/** 名前から引く宣言の表 */
export type WorkflowTable<Context> = ReadonlyMap<string, WorkflowDefinition<Json, Context>>;

/** 宣言の表を作る（同じ名前は例外） */
export function workflowTable<Context>(definitions: readonly WorkflowDefinition<never, Context>[]): WorkflowTable<Context> {
  const table = new Map<string, WorkflowDefinition<Json, Context>>();
  for (const definition of definitions) {
    if (table.has(definition.name)) throw new UsageError('workflow_redeclared', definition.name);
    table.set(definition.name, definition as unknown as WorkflowDefinition<Json, Context>);
  }
  return table;
}

export type StartInput = Readonly<{ id: string; name: string; payload: Json }>;

/** 開始の入力から処理の context を作り、その文脈の中で run を実行する（実行環境が再開のたびに呼ぶ。context は保存しない） */
export type Within<Context> = (input: StartInput, run: (context: Context) => Promise<void>) => Promise<void>;

export type WorkflowState = 'running' | 'completed' | 'failed' | 'canceled';

export type WorkflowStatus = Readonly<{ state: WorkflowState; error: string | null }>;

/**
 * 長い処理の実行環境
 * - start: 処理を始める。同じ ID の処理があれば始めずに exists（二重の起動を防ぐ）
 * - cancel: 次の手順の前で止める。終わった処理と、ない ID は何もしない
 * - status: 処理の状態（ない ID は null）
 */
export type Workflows = Readonly<{
  start: (input: StartInput) => Promise<'started' | 'exists'>;
  cancel: (id: string) => Promise<void>;
  status: (id: string) => Promise<WorkflowStatus | null>;
}>;

/** 手順を今は実行できない（別の処理を待つ）。waitMs の後に同じ手順を実行し直し、再試行の回数に数えない */
export class StepWait extends Error {
  readonly waitMs: number;
  constructor(waitMs: number) {
    super('step_wait');
    this.name = 'StepWait';
    this.waitMs = waitMs;
  }
}

/** 再試行しない失敗（処理を code で失敗にする） */
export class StepFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'StepFailure';
    this.code = code;
  }
}

/** ID の形（Cloudflare Workflows のインスタンスの ID の制約に合わせ、どの実装でも同じ ID を受ける） */
const WORKFLOW_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/;

export function assertWorkflowId(id: string): void {
  if (!WORKFLOW_ID.test(id)) throw new UsageError('workflow_id_invalid');
}

const CODE = /^[a-z][a-z0-9_]{0,63}$/;

/** 失敗のコード（StepFailure のコード、例外の code、コードの形の文。ほかは workflow_step_failed） */
export function failureCode(e: unknown): string {
  if (e instanceof StepFailure) return e.code;
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && CODE.test(code)) return code;
  const message = (e as { message?: unknown } | null)?.message;
  return typeof message === 'string' && CODE.test(message) ? message : 'workflow_step_failed';
}

/** 再試行しない失敗か（StepFailure と設定の誤り） */
export const isFinalFailure = (e: unknown): boolean => e instanceof StepFailure || classifyFailure(e).kind === 'config';

export function retriesOf(options: StepOptions | undefined): Retries {
  return { ...DEFAULT_RETRIES, ...options?.retries };
}

/** attempt 回目（1から）の失敗の後の待ち */
export function retryDelayMs(retries: Retries, attempt: number): number {
  if (retries.backoff === 'constant') return retries.delayMs;
  if (retries.backoff === 'linear') return retries.delayMs * attempt;
  return retries.delayMs * 2 ** (attempt - 1);
}
