import { writeLog, type CheckedLogFields, type LogCode, type LogFields, type LogId } from './log.ts';

/**
 * 報告に添える文脈（相関の ID、処理の段階、リクエストのメソッドとパス、レスポンスの状態）
 * - 値はログの項目と同じ型（`LogFields`）に限る。ほかの項目（テナントの ID など）も足せる
 * - `requestId` の `null` は相関の ID のない処理（定期の処理など）
 * - `path` はルートの形かクエリを除いたパスで、`logId` で作る
 */
export type ErrorContext = LogFields & Readonly<{ requestId?: LogId | null; stage?: LogCode; method?: LogCode; path?: LogId; status?: number }>;

/** 想定外の失敗の報告先（ログ、通知の webhook など） */
export type ErrorReporter = Readonly<{ report(error: unknown, context: ErrorContext): void | Promise<void> }>;

/** 報告先の既定: 1行の JSON のログ（例外は `serializeError` の形） */
export const jsonLogReporter: ErrorReporter = {
  report: (error, context) => writeLog('error', 'error_report', { ...context, error }),
};

/** 複数の報告先へ送る。1つの失敗はほかに影響しない */
export const combineReporters = (...reporters: ErrorReporter[]): ErrorReporter => ({
  report: async (error, context) => {
    await Promise.all(reporters.map((r) => reportSafely(r, error, context)));
  },
});

/**
 * 報告する。報告先の失敗は飲み込んでログに残す（報告の失敗でレスポンスを壊さないため）
 * - 文脈は `log` の項目と同じ規則で検査する（文字列のリテラルはそのまま書ける）
 */
export async function reportSafely<const C extends object>(reporter: ErrorReporter, error: unknown, context: C & CheckedLogFields<C> & ReportContextOf<C>): Promise<void> {
  const ctx = context as unknown as ErrorContext;
  try {
    await reporter.report(error, ctx);
  } catch (e) {
    writeLog('warn', 'error_report_failed', { ...ctx, error: e });
  }
}

// `error` は報告の文脈に入れない（報告する例外は引数で渡す）
type ReportContextOf<C> = 'error' extends keyof C ? { readonly error?: never } : unknown;
