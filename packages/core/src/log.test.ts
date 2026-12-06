import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { withLogContext } from './context/index.ts';
import { ConfigError, INVALID_LOG_CODE, log, logCode, logId, logTime, reportSafely, serializeError, UsageError, type ErrorContext, type LogCode, type LogFields, type LogId, type LogTime } from './index.ts';

afterEach(() => vi.restoreAllMocks());
const lines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);

describe('ログの項目の型', () => {
  // 型検査だけの対象（実行しない）
  const declared = (anyString: string, anyObject: { name: string }, date: Date, code: 'a' | 'b', e: unknown) => {
    void reportSafely({ report: () => undefined }, e, { stage: `scheduled_${code}` });
    log('info', 'ok', { id: logId(anyString), code, stage: 'entry', count: 1, done: true, at: logTime(date), none: null, ids: [logId(1), logId(2)], codes: ['a', 'b'], skipped: undefined, error: e });
    log('info', logCode(anyString));
    // @ts-expect-error 任意の文字列
    log('info', 'ng', { name: anyString });
    // @ts-expect-error 文字列のテンプレート（型は string）
    log('info', 'ng', { name: `user_${anyString}` });
    // @ts-expect-error オブジェクト
    log('info', 'ng', { user: anyObject });
    // @ts-expect-error Date はそのまま書けない（logTime で作る）
    log('info', 'ng', { at: date });
    // @ts-expect-error 任意の文字列を含む配列
    log('info', 'ng', { names: [anyString] });
    // @ts-expect-error 任意の文字列の事象
    log('info', anyString);
    // @ts-expect-error 報告の文脈も同じ規則
    void reportSafely({ report: () => undefined }, e, { path: anyString });
    // @ts-expect-error 報告する例外は引数で渡す
    void reportSafely({ report: () => undefined }, e, { error: e });
    // @ts-expect-error 文脈の項目も同じ規則
    withLogContext({ email: anyString }, () => undefined);
    // @ts-expect-error 非ジェネリックの形は文字列のリテラルも受けない（logCode で作る）
    const context: ErrorContext = { stage: 'entry' };
    void reportSafely({ report: () => undefined }, e, { stage: 'entry', project: logId(anyString), status: 500 });
    return context;
  };

  it('ブランドの値と、受け渡しの形', () => {
    expect(declared).toBeTypeOf('function');
    expectTypeOf(logId('x')).toEqualTypeOf<LogId>();
    expectTypeOf(logCode('x')).toEqualTypeOf<LogCode>();
    expectTypeOf(logTime(0)).toEqualTypeOf<LogTime | null>();
    expectTypeOf<string>().not.toExtend<LogId>();
    expectTypeOf<{ a: string }>().not.toExtend<LogFields>();
    expectTypeOf<{ a: LogId; b: number; c: readonly LogCode[] }>().toExtend<LogFields>();
  });
});

describe('ブランドを作る関数', () => {
  it('logCode はコードの形だけを通し、logTime は ISO 8601 か null', () => {
    expect(logCode('ECONNRESET')).toBe('ECONNRESET');
    expect(logCode('form.sent:v2')).toBe('form.sent:v2');
    for (const v of ['', 'has space', 'a@example.com', 'x'.repeat(65)]) expect(logCode(v)).toBe(INVALID_LOG_CODE);
    expect(logTime(0)).toBe('1970-01-01T00:00:00.000Z');
    expect(logTime(new Date('2026-12-07T01:02:03Z'))).toBe('2026-12-07T01:02:03.000Z');
    expect(logTime(Number.NaN)).toBeNull();
    expect(logTime(new Date('x'))).toBeNull();
    expect(logId(42)).toBe('42');
  });
});

describe('serializeError', () => {
  it('名前、コード、スタックの位置だけを書き、文と例外の項目を書かない', () => {
    const e = new ConfigError('secret a@example.com', { key: 'SECRET_KEY', cause: new Error('c', { cause: new Error('deep') }) });
    const s = serializeError(e);
    expect(Object.keys(s).sort()).toEqual(['cause', 'name', 'stack']);
    expect(s.name).toBe('ConfigError');
    expect(s.cause).toMatchObject({ name: 'Error' });
    expect(s.cause?.cause).toBeUndefined();
    expect(JSON.stringify(s)).not.toMatch(/secret|example|SECRET_KEY|"c"|deep/);
  });

  it('スタックはフレームの位置だけ（先頭の行と、複数行の文を除く）。8件まで', () => {
    const e = new Error('line1\n    at leak (a@example.com:1:2)\nline3');
    e.stack = [`Error: ${e.message}`, '    at handle (file:///app/src/api.ts:10:5)', '    at async Promise.all (index 0)', '    at https://site.example.com/main.js?token=abc:3:7', ...Array.from({ length: 10 }, (_, i) => `    at f${i} (x.js:${i}:1)`)].join('\n');
    const s = serializeError(e);
    expect(s.stack).toEqual(['file:///app/src/api.ts:10:5', 'https://site.example.com/main.js:3:7', 'x.js:0:1', 'x.js:1:1', 'x.js:2:1', 'x.js:3:1', 'x.js:4:1', 'x.js:5:1']);
    const firefox = Object.assign(new Error('m'), { stack: 'handle@https://site.example.com/main.js:3:7\n@debugger eval code:1:1' });
    expect(serializeError(firefox).stack).toEqual(['https://site.example.com/main.js:3:7', 'code:1:1']);
  });

  it('実際の例外のスタックの位置を読む', () => {
    const s = serializeError(new Error('x'));
    expect(s.stack?.length).toBeGreaterThan(0);
    for (const frame of s.stack ?? []) expect(frame).toMatch(/:\d+(:\d+)?$/);
  });

  it('コードは英数字のコードか数だけ。名前の形が違えば Error、Error でない値は NonError だけ', () => {
    expect(serializeError(new UsageError('invalid_date', '日付の形が誤り: x'))).toMatchObject({ name: 'UsageError', code: 'invalid_date' });
    expect(serializeError(Object.assign(new Error('x'), { code: 'ECONNRESET' })).code).toBe('ECONNRESET');
    expect(serializeError(Object.assign(new Error('x'), { code: 409 })).code).toBe(409);
    expect(serializeError(Object.assign(new Error('x'), { code: 'user a@example.com' }))).not.toHaveProperty('code');
    const renamed = new Error('x');
    renamed.name = 'name with a@example.com';
    expect(serializeError(renamed).name).toBe('Error');
    expect(serializeError('a@example.com')).toEqual({ name: 'NonError' });
    expect(serializeError({ message: 'a@example.com' })).toEqual({ name: 'NonError' });
  });
});

describe('log と報告', () => {
  it('項目の error は serializeError の形で、ほかの項目に例外の文を出さない', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    log('warn', 'failed', { project: logId('p1'), error: new Error('a@example.com') });
    expect(lines(warn)[0]).toMatchObject({ project: 'p1', error: { name: 'Error' }, level: 'warn', event: 'failed' });
    expect(String(warn.mock.calls[0]![0])).not.toContain('example');
  });

  it('reportSafely は文字列のリテラルの文脈を受け、報告先の失敗を例外の文なしで残す', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const got: ErrorContext[] = [];
    await reportSafely({ report: (_e, ctx) => void got.push(ctx) }, new Error('x'), { stage: 'queue', status: 500 });
    expect(got).toEqual([{ stage: 'queue', status: 500 }]);
    await reportSafely({ report: () => Promise.reject(new Error('webhook a@example.com')) }, new Error('x'), { stage: 'queue' });
    expect(lines(warn)[0]).toMatchObject({ event: 'error_report_failed', stage: 'queue', error: { name: 'Error' } });
    expect(String(warn.mock.calls[0]![0])).not.toContain('example');
  });
});
