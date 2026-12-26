# Changelog

## 0.9.0

### Added

- `@ryusenkei/core/jobs`: long-running work as a sequence of steps (`step.do` with per-step retries, `step.sleep`). It exports `Step`, `StepWait`, `StepFailure`, `WorkflowDefinition`, `workflowTable`, `Within` (runs each resume inside the context built from the start input), the `Workflows` runner (`start` refuses a second start with the same ID, `cancel`, `status`), and `localWorkflows` for local runs and tests.
- `@ryusenkei/core/jobs/cloudflare`: the Cloudflare Workflows implementation (`runCloudflareWorkflow`, `cloudflareWorkflows`).

## 0.8.0

### Changed

- `traceRequest`: `http.path` is the first path segment only, because the rest of the path can hold IDs or personal data. The query was already left out.

### Migration

| Before (0.7) | After (0.8) |
| --- | --- |
| `http.path` of `/api/records/123` is `/api/records/123` | `/api` |
| `http.path` of `/` | `/` (unchanged) |

## 0.7.0

Log fields are typed, so personal data and secrets can't reach a log line by accident, and errors are logged without their messages.

### Added

- `LogId`, `LogCode`, and `LogTime` (branded strings) and `logId`, `logCode`, and `logTime` to make them. `logCode` replaces anything that isn't a code with `INVALID_LOG_CODE`; `logTime` returns `null` for an invalid time.
- `LogScalar`, `LogValue`, `LogFields`, `CheckedLogFields<F>`, and `CheckedLogCode<E>` (types).

### Changed

- `log(level, event, fields)` takes field values that are string literals, numbers, booleans, `null`, `LogId`, `LogCode`, `LogTime`, or arrays of these. A plain `string`, a template string with a `string` inside, a `Date`, and objects are type errors. The `event` is a string literal or a `LogCode`.
- Only the `error` field takes any value. Error values in other fields are no longer serialized.
- `serializeError` writes only `name`, `code` (a code-like string or a number), `stack` (an array of frame locations such as `index.js:12:5`, up to 8), and one level of `cause`. It no longer writes `message`, the first line of the stack, or the error's own fields (such as `ConfigError`'s `key` or `TransientError`'s `retryAfterSec`). A value that isn't an `Error` is `{ name: 'NonError' }`.
- `ErrorContext` is `LogFields` with `requestId?: LogId | null`, `stage?: LogCode`, `method?: LogCode`, `path?: LogId`, and `status?: number`.
- `reportSafely` and `withLogContext` check their fields like `log` does, so string literals can be passed as they are. `reportSafely` refuses an `error` field in the context; `withLogContext` refuses `error`.
- `LogContextProvider` returns `LogFields`.

### Migration

| Before (0.6) | After (0.7) |
| --- | --- |
| `log('info', 'x', { project: projectId })` with a `string` | `{ project: logId(projectId) }` |
| `log('warn', 'x', { reason: result.error })` with a `string` code | `{ reason: logCode(result.error) }`, or type the code as a union of literals |
| `log('info', 'x', { at: new Date().toISOString() })` | `{ at: logTime(Date.now()) }` |
| `log('info', 'x', { detail: { a, b } })` | Flatten into fields: `{ detailA: …, detailB: … }` |
| `log('info', 'x', { hostname, email, message })` with free text | Leave it out, or log an ID or a count instead |
| `log('warn', event)` with a `string` event | A string literal, or `logCode(event)` |
| ``reportSafely(r, e, { stage: `scheduled_${step}` })`` with `step: string` | Type `step` as a union of literals, or `logCode(...)` |
| `const ctx: ErrorContext = { stage: 'health', project: id }` | `{ stage: logCode('health'), project: logId(id) }`, or pass the literal object to `reportSafely` directly |
| `withLogContext({ requestId }, fn)` | `withLogContext({ requestId: logId(requestId) }, fn)` |
| `serializeError(e).message`, `.key`, `.retryAfterSec` | Not written. Log what you need as separate fields, for example `key: logCode(e.key)` for a `ConfigError` |
| `serializeError(e).stack` (a string) | An array of frame locations |

## 0.6.0

### Added

- `@ryusenkei/core/csv`: `encodeCsv`, `encodeCsvRow`, and `parseCsv`. RFC 4180 with a choice of delimiter, line break, and quoting, a BOM, a guard against spreadsheet formulas, and `excel: true` for files that open in Excel. Reading removes a BOM, accepts any line break, and reports the line of a broken quote.

## 0.5.0

Arguments now follow one rule: required arguments are positional, optional settings go in a trailing options object, clocks are `now: () => number`, and `fetch` replacements are named `fetch`.

### Added

- `UsageError` (`code`, snake_case) and `isUsageError` for mistakes by the caller. It is classified as `unknown`.
- `StartSpanOptions`, `WithSpanOptions` (types).

### Migration

| Before (0.4) | After (0.5) |
| --- | --- |
| `tracer.startSpan(name, attributes, parent)` | `tracer.startSpan(name, { attributes, parent })`. A custom `Tracer` implements the new signature |
| `withSpan(name, fn, attributes)` | `withSpan(name, fn, { attributes })` |
| `tracedFetch(url, init, { fetcher })` | `tracedFetch(url, init, { fetch })` |
| `serializeError(e, depth)` | `serializeError(e)` (the depth was internal) |

## 0.4.0 and earlier

0.4.0 added `@ryusenkei/core/trace`. 0.3.0 moved the HTTP parts (`failureResponse`, `withRequestId`) to `@ryusenkei/web`.
