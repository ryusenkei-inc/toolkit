// AsyncLocalStorage の型だけを `@types/node` から読む（出力の型定義には残らない）
/// <reference types="node" />
import { AsyncLocalStorage } from 'node:async_hooks';
import { setLogContext, type CheckedLogFields, type LogFields } from '../log.ts';

const storage = new AsyncLocalStorage<LogFields>();
const provider = () => storage.getStore();

/**
 * 文脈の項目を付けて実行する。`fn` の中（待ち合わせの後も含む）で書くログのすべての行に `fields` が付く
 * - 入れ子では外の項目に足し、同じ名前は内側が優先する
 * - `node:async_hooks` の AsyncLocalStorage を使う。Workers は互換のフラグ `nodejs_als` か `nodejs_compat` が要る
 * - 項目の値は `log` の項目と同じ規則で検査する（`error` は受けない）
 * - 呼ぶたびに `setLogContext` へ登録する（ほかの登録を置き換える）
 */
export function withLogContext<const F extends object, R>(fields: F & CheckedLogFields<F> & { readonly error?: never }, fn: () => R): R {
  setLogContext(provider);
  return storage.run({ ...storage.getStore(), ...(fields as LogFields) }, fn);
}
