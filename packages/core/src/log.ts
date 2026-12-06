export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

declare const LOG_BRAND: unique symbol;
type Branded<K extends string> = string & { readonly [LOG_BRAND]: K };

/** ログに書ける識別子（`logId` で作る） */
export type LogId = Branded<'id'>;
/** ログに書けるコード（`logCode` で作る）。文字列のリテラルはそのまま書ける */
export type LogCode = Branded<'code'>;
/** ログに書ける時刻（ISO 8601、`logTime` で作る） */
export type LogTime = Branded<'time'>;

/** ログの項目の1つの値 */
export type LogScalar = LogId | LogCode | LogTime | number | boolean | null;
/** ログの項目の値（値か、値の配列） */
export type LogValue = LogScalar | readonly LogScalar[];
/**
 * 検査を済ませたログの項目（文脈と報告の文脈で受け渡す形）
 * - 文字列は `logId`、`logCode`、`logTime` で作った値だけで、任意の `string` とオブジェクトを受けない
 */
export type LogFields = Readonly<Record<string, LogValue | undefined>>;

// 文字列のリテラルとその union は通し、`string` と、`string` を含むテンプレートの型（`user_${string}`）は通さない
// - 有限のキーの Record だけが `{}` を受けない
type LiteralOf<V> = V extends string ? ({} extends Record<V, 1> ? never : V) : never;
type ScalarOf<V> = V extends LogScalar ? V : LiteralOf<V>;
type ValueOf<V> = V extends undefined ? V : V extends readonly unknown[] ? (V[number] extends ScalarOf<V[number]> ? V : never) : ScalarOf<V>;

/**
 * `log` が受ける項目の型。受けない値の項目は `never` になり、型検査が失敗する
 * - 値: `LogId`、`LogCode`、`LogTime`、文字列のリテラル、数、真偽、`null`、それらの配列
 * - `error` だけは任意の値を受け、`serializeError` の形で書く
 */
export type CheckedLogFields<F> = { readonly [K in keyof F]: K extends 'error' ? unknown : ValueOf<F[K]> };
/** `log` が受ける事象のコード。文字列のリテラルか `LogCode` */
export type CheckedLogCode<E extends string> = E & (string extends E ? LogCode : unknown);

/** 識別子をログに書ける値にする。個人情報（メールアドレス、氏名など）を識別子として渡さない */
export const logId = (value: string | number): LogId => String(value) as LogId;

const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
/** コードとして扱わない文字列を置き換える値 */
export const INVALID_LOG_CODE = 'invalid_code' as LogCode;
/**
 * コードをログに書ける値にする（変数のコードと、外部のライブラリのコード）
 * - 英数字と `_.:-` の64文字までだけを通し、ほかは `INVALID_LOG_CODE` に置き換える
 */
export const logCode = (value: string): LogCode => (CODE.test(value) ? (value as LogCode) : INVALID_LOG_CODE);

/** 時刻をログに書ける値（ISO 8601）にする。不正な時刻は `null` */
export function logTime(value: Date | number): LogTime | null {
  const time = value instanceof Date ? value.getTime() : value;
  return Number.isFinite(time) ? (new Date(time).toISOString() as LogTime) : null;
}

/** ログに書く例外の形 */
export type SerializedError = Readonly<{ name: string; code?: string | number; stack?: readonly string[]; cause?: SerializedError }>;

const STACK_FRAMES = 8;
const NAME = /^[A-Za-z0-9_$.]{1,64}$/;
// V8（Node、Workers）: `    at fn (file:1:2)`、`    at file:1:2`
// SpiderMonkey と JavaScriptCore: `fn@file:1:2`
const V8_FRAME = /^\s+at\s/;
const OTHER_FRAME = /@.+:\d+:\d+$/;
const LOCATION = /([^\s()@]+?:\d+(?::\d+)?)\)?$/;

/**
 * 例外をログの形にする
 * - 書くのは名前、コード（`code` が英数字のコードか数の場合）、スタックの位置（ファイルと行、8件まで）、`cause` は1段まで
 * - 例外の文（`message` と、スタックの先頭の行）と、例外が持つほかの項目は書かない。外部のライブラリの例外の文には値が入りうるため
 * - `Error` でない値は名前 `NonError` だけ
 */
export function serializeError(e: unknown): SerializedError {
  return serialize(e, 0);
}

function serialize(e: unknown, depth: number): SerializedError {
  if (!(e instanceof Error)) return { name: 'NonError' };
  const code: unknown = (e as { code?: unknown }).code;
  const stack = framesOf(e);
  const cause = depth === 0 && e.cause !== undefined ? serialize(e.cause, 1) : undefined;
  return {
    name: NAME.test(e.name) ? e.name : 'Error',
    ...((typeof code === 'string' ? CODE.test(code) : Number.isFinite(code)) && { code: code as string | number }),
    ...(stack.length > 0 && { stack }),
    ...(cause && { cause }),
  };
}

// スタックからフレームの行だけを選び、位置（クエリを除いたファイル、行、列）を取り出す
// - 先に例外の文を除く（複数行の文や、フレームに似た行を含む文を位置として読まないため）
function framesOf(e: Error): string[] {
  const stack = typeof e.stack === 'string' ? withoutMessage(e.stack, e.message) : '';
  const frames: string[] = [];
  for (const line of stack.split('\n')) {
    if (frames.length === STACK_FRAMES) break;
    if (!V8_FRAME.test(line) && !OTHER_FRAME.test(line)) continue;
    const location = LOCATION.exec(line.trim())?.[1];
    if (location) frames.push(location.replace(/[?#][^:]*(?=:\d+(?::\d+)?$)/, ''));
  }
  return frames;
}

// V8 のスタックの先頭（`<名前>: <文>`）から文を除く。ほかの形のスタックは先頭に文を持たない
function withoutMessage(stack: string, message: string): string {
  const at = message ? stack.indexOf(message) : -1;
  return at >= 0 && /^[^\n]*: $/.test(stack.slice(0, at)) ? stack.slice(at + message.length) : stack;
}

/** ログの各行に足す文脈の項目を返す関数（実行中のリクエストの traceId など） */
export type LogContextProvider = () => LogFields | undefined;

let contextOf: LogContextProvider | undefined;

/**
 * ログの各行に足す文脈の項目を登録する（`undefined` で解除）
 * - 行を書くたびに呼ぶ。リクエストごとの値は、呼ばれた時点の実行の文脈（AsyncLocalStorage など）から返す
 * - 登録は1つだけで、後の登録が前の登録を置き換える
 * - 呼ぶ側の項目が文脈の項目より優先する
 */
export function setLogContext(provider: LogContextProvider | undefined): void {
  contextOf = provider;
}

/**
 * 構造化ログ（1行の JSON）。事象は `event` のコードで表し、文言を書かない
 * - 項目の値は型で限る（`CheckedLogFields`）。任意の文字列とオブジェクトは型検査が失敗する
 * - 項目の `error` は `serializeError` の形にする
 * - `setLogContext` の文脈の項目を足す（文脈の関数の例外は無視して行を書く）
 * - Workers のログは JSON の行をフィールドに分解して保存する
 */
export function log<const E extends string, const F extends object = {}>(level: LogLevel, event: CheckedLogCode<E>, fields?: F & CheckedLogFields<F>): void {
  writeLog(level, event, fields as Readonly<Record<string, unknown>> | undefined);
}

/**
 * 型の検査を経ずに1行を書く（このパッケージの中だけで使う）
 * - 区間の属性のように、検査を済ませた値か、型で限った値だけを渡す
 */
export function writeLog(level: LogLevel, event: string, fields: Readonly<Record<string, unknown>> = {}): void {
  let context: LogFields | undefined;
  try {
    context = contextOf?.();
  } catch {
    context = undefined;
  }
  const { error, ...rest } = fields;
  const line = JSON.stringify({ ...context, ...rest, ...(error !== undefined && { error: serializeError(error) }), level, event });
  console[level](line);
}
