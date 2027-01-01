# @ryusenkei/core

The runtime-independent base of the RYUSENKEI packages: a `Result` type for business failures, typed errors for infrastructure failures and their classification, structured logging with per-request context, tracing with `traceparent`, an error-reporter hook, and long-running jobs written as steps. It runs anywhere JavaScript does (Cloudflare Workers, Node, Vercel, CLIs, queue consumers, scheduled jobs) and has no runtime dependencies. HTTP responses and the web parts live in [`@ryusenkei/web`](../web).

## Install

```sh
pnpm add @ryusenkei/core
```

| Import | Contents |
| --- | --- |
| `@ryusenkei/core` | `Result`, infrastructure errors and their classification, error reporting, logging, `traceparent` and the `Tracer` port |
| `@ryusenkei/core/context` | `withLogContext`, which adds fields to every log line inside a call (AsyncLocalStorage) |
| `@ryusenkei/core/trace` | Spans that follow the call (AsyncLocalStorage), and `tracedFetch` |
| `@ryusenkei/core/csv` | Writing and reading CSV, with an option for files that open in Excel |
| `@ryusenkei/core/jobs` | Long-running work as a sequence of steps, and the local and test runner |
| `@ryusenkei/core/jobs/cloudflare` | The same jobs on Cloudflare Workflows |

## Business failures: `Result` and `Problem`

Return expected failures (not found, duplicate, invalid input) as values with a code, instead of throwing:

```ts
import { err, ok, type Result } from '@ryusenkei/core';

function findUser(id: string): Result<User, 'not_found'> {
  const user = users.get(id);
  return user ? ok(user) : err('not_found');
}
```

Input problems are `{ path, code, params? }`. They carry no text; the UI looks the code up in its own dictionary and fills in `params` (for example, a maximum length).

## Infrastructure failures

| Error | Meaning |
| --- | --- |
| `TransientError` | May succeed on retry. `retryAfterSec` is optional; negative or non-finite values are ignored |
| `ConfigError` | A missing or wrong setting. `key` names it |
| `UsageError` | A mistake by the caller: a malformed argument, too much data, a request the other side refuses. `code` is a snake_case code such as `invalid_date`. It is classified as `unknown` |

`classifyFailure(e)` returns a kind, so queues and scheduled jobs can use it as well as HTTP handlers:

| Thrown value | Kind | Retry after |
| --- | --- | --- |
| `ConfigError` | `config` | — |
| `UsageError` | `unknown` | — |
| `TransientError` | `transient` | its `retryAfterSec`, or 5 seconds |
| Durable Object error with `overloaded: true` | `transient` | 10 seconds |
| Durable Object error with `retryable: true` | `transient` | 5 seconds |
| `TimeoutError` / `AbortError` (fetch timeouts and aborts) | `transient` | 5 seconds |
| anything else | `unknown` | — |

Errors are recognized by a `Symbol.for` brand, not by class identity, so `classifyFailure`, `isTransientError`, `isConfigError`, `isUsageError`, and `instanceof` still work when two copies of this package end up in one bundle. Errors from `@ryusenkei/core` 0.2.x and `@ryusenkei/web` 0.5.x and earlier carry no brand and are classified as `unknown`.

`asTransient(e, message)` wraps an unknown error as a `TransientError` with the original as `cause`, and returns typed errors unchanged.

## Error reporting

`ErrorReporter` is `{ report(error, context) }`. The default `jsonLogReporter` writes an `error_report` log line. `combineReporters` sends to several reporters, and `reportSafely` swallows a reporter's own failure (logged as `error_report_failed`) so reporting never breaks a response.

`ErrorContext` has `requestId` (a `LogId`, or `null` for work with no request such as a scheduled job), `stage`, `method`, `path`, and `status`, and takes other fields too (for example a tenant ID). Its values follow the same rules as log fields. `reportSafely` checks the context like `log` does, so string literals can be passed as they are.

## Logging

```ts
import { log, logId, logTime } from '@ryusenkei/core';

log('warn', 'rate_limit_fallback', { key: 'ip', project: logId(project.id), retries: 2, at: logTime(Date.now()), error: e });
// {"key":"ip","project":"p1","retries":2,"at":"2026-12-07T00:00:00.000Z","error":{"name":"TypeError","stack":["index.js:12:5"]},"level":"warn","event":"rate_limit_fallback"}
```

- One JSON line per event. The event is a code, not a sentence: a string literal or a `LogCode`.
- `level` and `event` always win over fields with the same name.
- Field values are typed, so personal data and secrets can't reach a log line by accident. A field takes a string literal (or a union of them), a number, a boolean, `null`, a branded string, or an array of these. A plain `string`, a template string with a `string` inside, a `Date`, and objects are type errors.

| Helper | Makes | For |
| --- | --- | --- |
| `logId(value)` | `LogId` | IDs (a project, a request, a trace). Never pass an email address or a name as an ID |
| `logCode(value)` | `LogCode` | Codes held in a variable, or from a library (`ECONNRESET`). Anything but letters, digits, and `_.:-` up to 64 characters becomes `invalid_code` |
| `logTime(value)` | `LogTime` | A `Date` or epoch milliseconds as ISO 8601. An invalid time is `null` |

- `LogFields` is the checked form that is passed around (`setLogContext`, `ErrorContext`). Its strings are branded values only.
- The `error` field takes any value and goes through `serializeError`, which writes only the name, the `code` (a code-like string or a number), the stack frame locations (file, line, and column, up to 8), and one level of `cause`. It never writes the message, the first line of the stack, or the error's own fields (such as `key` or `retryAfterSec`), because messages from libraries can contain values. A value that isn't an `Error` becomes `{ "name": "NonError" }`.

### Context on every line

`setLogContext(provider)` registers a function that returns fields to add to every line, such as the trace and span IDs of the running request. It is called for each line; fields passed to `log` win over it, and a provider that throws is ignored. There is one provider at a time, and `undefined` removes it.

For the common case, `withLogContext` from `@ryusenkei/core/context` keeps the fields in an `AsyncLocalStorage`, so they follow the call through `await`:

```ts
import { logId } from '@ryusenkei/core';
import { withLogContext } from '@ryusenkei/core/context';

export default {
  fetch: (request, env, ctx) => withLogContext({ requestId: logId(requestIdOf(request)) }, () => handle(request, env, ctx)),
};
```

- The fields follow the same rules as `log`, without `error`.
- Nested calls add to the outer fields; the inner value wins for the same name.
- Each call registers its own provider with `setLogContext`, replacing any other.
- It imports `node:async_hooks`. On Cloudflare Workers, enable the `nodejs_als` or `nodejs_compat` compatibility flag. The root import (`@ryusenkei/core`) doesn't need it.

## Tracing

W3C Trace Context (`traceparent`) and spans, so one request can be followed across your Workers and services in the logs. Spans go to a `Tracer`; the default `logTracer` writes each finished span as one log line.

```ts
import { log, logTracer, sampleRateOf } from '@ryusenkei/core';
import { tracedFetch, traceRequest, withSpan } from '@ryusenkei/core/trace';

const tracer = logTracer({ sampleRate: sampleRateOf(env.TRACE_SAMPLE_RATE) });

export default {
  fetch: (request, env) =>
    traceRequest(tracer, 'site.request', request, async () => {
      const data = await withSpan('load', () => tracedFetch('https://api.example.com/items', {}, { fetch: env.API.fetch.bind(env.API) }));
      log('info', 'loaded'); // carries traceId and spanId
      return render(await data.json());
    }),
};
```

From the root import (`@ryusenkei/core`, no AsyncLocalStorage):

| Export | Does |
| --- | --- |
| `parseTraceparent(value)` / `formatTraceparent(ctx)` | Reads and writes the header. A malformed value (version `ff`, all-zero IDs, upper case, extra fields on version `00`) is `null`; later versions are read by their first four fields |
| `TraceContext` | `{ traceId, spanId, sampled }` (32 and 16 hex digits) |
| `newTraceId()` / `newSpanId()` | Random IDs |
| `sampleRateOf(value)` | Reads a sample rate from an environment string. Missing, out-of-range, and non-numeric values give 1 |
| `Tracer`, `Span` | The port: `startSpan(name, { attributes?, parent? })`, then `setAttributes` and `end(status?)` |
| `logTracer({ sampleRate? })` | Writes `{"event":"span","traceId","spanId","parentSpanId","name","durationMs","status","attributes"}` at `info` when a span ends. New traces are sampled at `sampleRate`; children follow their parent |

From `@ryusenkei/core/trace` (AsyncLocalStorage, like `@ryusenkei/core/context`):

| Export | Does |
| --- | --- |
| `traceEntry(tracer, name, fn, { traceparent?, attributes?, statusOf? })` | Runs `fn` in an entry span (a request, a scheduled job, a queue consumer). The parent is the running span, or else `traceparent` |
| `traceRequest(tracer, name, request, handle)` | `traceEntry` for a `Request`: the parent comes from its `traceparent` header, the attributes are `http.method`, `http.path` (the first path segment only: `/api/records/123` is `/api`), and `http.status`, and a status of 500 or more is an error |
| `withSpan(name, fn, { attributes? })` | A child span for a step of the work |
| `tracedFetch(url, init?, { fetch?, propagate? })` | A `fetch` span with `http.method`, `http.host`, and `http.status`, which sends its `traceparent` so the callee's spans become its children. Pass `propagate: false` for third parties |
| `annotateSpan(attributes)` | Adds attributes to the running span |
| `currentTraceContext()` / `currentTraceparent()` / `withTraceparent(headers?)` | The running span, for passing it on by hand |

- Inside a span, every log line carries `traceId` and `spanId`, through `withLogContext`.
- A thrown error ends the span as `error` and is rethrown.
- Outside any span, `withSpan` and `tracedFetch` just run. Under an unsampled trace, they create no child spans, but `traceparent` is still sent (with the sampled flag off) and logs still carry the IDs.
- Attributes go to logs and aren't checked like log fields: keep out bodies, queries, and email addresses.
- On Workers, durations count only time spent waiting on I/O, because the clock doesn't advance during CPU work.

## CSV (`@ryusenkei/core/csv`)

```ts
import { encodeCsv, encodeCsvRow, parseCsv } from '@ryusenkei/core/csv';

const csv = encodeCsv([['ID', '名前', '更新日時'], ...rows.map((r) => [r.id, r.name, r.updatedAt])], { excel: true });
return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="members.csv"' } });

const parsed = parseCsv(await file.text());
if (!parsed.ok) return importError(parsed.error, parsed.line); // 'unterminated_quote' | 'invalid_quote'
const [header, ...records] = parsed.value;
```

Writing (`encodeCsv(rows, options)`, or `encodeCsvRow(row, options)` per line for a stream):

- The default is RFC 4180: `
` after every row, and quotes only around values with the delimiter, a quote, or a line break (`"` becomes `""`).
- Values are `string | number | boolean | null | undefined`. `null` and `undefined` are empty, booleans are `TRUE` and `FALSE`, and `NaN` and infinities are empty.
- `delimiter` (default `,`; one character, not a quote or line break), `newline` (`
` or `
`), `quote` (`needed` or `always`), and `bom`.
- `formulaGuard` puts `'` before strings that start with `=`, `+`, `-`, `@`, a tab, or a CR, so a spreadsheet doesn't run them as formulas. Numbers are left as they are.
- `excel: true` turns on `bom`, `quote: 'always'`, and `formulaGuard`, so a UTF-8 file with Japanese text opens correctly in Excel. Options you pass yourself win.

Reading (`parseCsv(text, { delimiter })`):

- A leading BOM is removed. Rows may end in `
`, `
`, or `
`, and the last one may have no line break.
- Quoted values give back delimiters, line breaks, and `""`. A `"` inside an unquoted value is kept, as spreadsheets do.
- An empty line is `['']`, and rows aren't padded to the same length; check the columns yourself.
- An unclosed quote (`unterminated_quote`) or text after a closing quote (`invalid_quote`) fails with the line number (from 1, counting line breaks inside quotes).
- It reads a string. Decode other encodings, such as Shift_JIS, with `TextDecoder` first.

A wrong `delimiter` throws `UsageError` (`invalid_delimiter`).

## Long-running jobs (`@ryusenkei/core/jobs`)

Long-running work written as a sequence of named steps. Each step's result is saved; when the work resumes, saved steps return their result without running again. A step that fails is retried on its own, and a second start with the same ID does not run the work twice.

The interface is independent of the runtime. `@ryusenkei/core/jobs/cloudflare` runs it on Cloudflare Workflows, and `localWorkflows` runs it in the same process for local development and tests.

| Import | Contents |
| --- | --- |
| `@ryusenkei/core/jobs` | `Step`, `WorkflowDefinition`, `workflowTable`, `Within`, `Workflows`, `StepWait`, `StepFailure`, and `localWorkflows` |
| `@ryusenkei/core/jobs/cloudflare` | `runCloudflareWorkflow` (call it from a `WorkflowEntrypoint`) and `cloudflareWorkflows` (start, cancel, and read instances through a Workflow binding) |

A step runs in the `AsyncLocalStorage` context of the `step.do` call (`withLogContext` and the spans of `@ryusenkei/core/trace`), not in the context Cloudflare runs it in. `@ryusenkei/core/jobs/cloudflare` imports `node:async_hooks`, so enable the `nodejs_als` or `nodejs_compat` compatibility flag.

### Writing a job

Use this shape for work that grows with the amount of data (reading every row, a full export, copying every file). Short work stays in a cron handler or a queue consumer.

```ts
import { StepFailure, type WorkflowDefinition } from '@ryusenkei/core/jobs';

type Context = { db: Db; bucket: Bucket };

export const exportAll: WorkflowDefinition<{ table: string }, Context> = {
  name: 'export-all',
  run: async (step, { table }, { db, bucket }) => {
    const upload = await step.do('open', () => bucket.openUpload(`${table}.jsonl`));
    for (let part = 1, cursor: string | null = ''; cursor !== null; part++) {
      cursor = await step.do(`part-${part}`, () => writePart(db, bucket, upload, part, cursor));
    }
    await step.do('close', () => bucket.closeUpload(upload));
  },
  failed: async ({ table }, { db }, code) => markFailed(db, table, code),
};
```

- Step names are unique within a run. A name used again returns the saved result.
- A step returns JSON (up to 1 MiB on Cloudflare): positions and counts, not the data itself.
- Code outside `step.do` runs again on every resume. Keep it deterministic.
- `within(input, run)` builds the context from the start input and calls `run` inside it (for example inside a request scope). The runtime calls it on every resume, and the context is never saved.

### Job failures

| Thrown in a step | Effect |
| --- | --- |
| `StepWait(ms)` | The step runs again after `ms`. It is not counted as a retry |
| `StepFailure(code)` | No retry. The run fails with `code` |
| `ConfigError` | No retry. The run fails with its code |
| anything else | The step is retried (`retries`, default 5 times from 10 seconds, doubling). When retries run out, the run fails |

The code of a failed run is the `StepFailure` code, else the error's `code`, else its message when it looks like a code (`snake_case`), else `workflow_step_failed`. `failed` is called once with that code.

```ts
await step.do('fetch', () => fetchDay(day), { retries: { limit: 3, delayMs: 1_000, backoff: 'linear' } });
```

### Runners

`Workflows` is `{ start, cancel, status }`. IDs are 1–100 characters of letters, digits, `_`, and `-`, and do not start with `-`. Build an ID from what makes the run unique (for example the job, the project, and the date) to start it once.

```ts
const result = await workflows.start({ id: `reindex-${project}-${date}`, name: 'reindex', payload: { project } });
// 'started' or 'exists'
```

#### Cloudflare Workflows

One `WorkflowEntrypoint` class takes every definition. The instance params are `{ name, payload }`.

```ts
import { WorkflowEntrypoint } from 'cloudflare:workers';
import { workflowTable } from '@ryusenkei/core/jobs';
import { cloudflareWorkflows, runCloudflareWorkflow, type CloudflareParams } from '@ryusenkei/core/jobs/cloudflare';

const table = workflowTable([exportAll]);

export class Workflows extends WorkflowEntrypoint<Env, CloudflareParams> {
  run(event: WorkflowEvent<CloudflareParams>, step: WorkflowStep) {
    return runCloudflareWorkflow(table, event, step, (_input, run) => run({ db: dbOf(this.env), bucket: bucketOf(this.env) }));
  }
}

const workflows = cloudflareWorkflows(env.WORKFLOWS);
```

```jsonc
// wrangler.jsonc
"workflows": [{ "name": "my-app-workflows", "binding": "WORKFLOWS", "class_name": "Workflows" }]
```

A step can call a Durable Object through its stub (RPC) and continue an R2 multipart upload that an earlier step created (`resumeMultipartUpload` with the saved `uploadId`).

#### Local and tests

`localWorkflows` runs each start in the same process and keeps the state in memory. Pass `wait` to skip the waits in tests, and await `settled()` to let every run finish.

```ts
const workflows = localWorkflows({ table, within: (_input, run) => run({ db, bucket }), wait: async () => {} });
await workflows.start({ id: 'run-1', name: 'export-all', payload: { table: 'posts' } });
await workflows.settled();
expect(await workflows.status('run-1')).toEqual({ state: 'completed', error: null });
```

## Conventions

- Required arguments are positional; optional settings go in a trailing options object.
- Injected clocks are `now: () => number` (milliseconds), and injected `fetch` functions are named `fetch`.

## Versioning

While the version is 0.x, a minor bump may break the API.

## License

MIT
