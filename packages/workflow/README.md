# @ryusenkei/workflow

Long-running work written as a sequence of named steps. Each step's result is saved; when the work resumes, saved steps return their result without running again. A step that fails is retried on its own, and a second start with the same ID does not run the work twice.

The interface is independent of the runtime. `@ryusenkei/workflow/cloudflare` runs it on Cloudflare Workflows, and `localWorkflows` runs it in the same process for local development and tests.

## Install

```sh
pnpm add @ryusenkei/workflow
```

| Import | Contents |
| --- | --- |
| `@ryusenkei/workflow` | `Step`, `WorkflowDefinition`, `workflowTable`, `Within`, `Workflows`, `StepWait`, `StepFailure`, and `localWorkflows` |
| `@ryusenkei/workflow/cloudflare` | `runCloudflareWorkflow` (call it from a `WorkflowEntrypoint`) and `cloudflareWorkflows` (start, cancel, and read instances through a Workflow binding) |

## Writing a workflow

Use this shape for work that grows with the amount of data (reading every row, a full export, copying every file). Short work stays in a cron handler or a queue consumer.

```ts
import { StepFailure, type WorkflowDefinition } from '@ryusenkei/workflow';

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

## Failures

| Thrown in a step | Effect |
| --- | --- |
| `StepWait(ms)` | The step runs again after `ms`. It is not counted as a retry |
| `StepFailure(code)` | No retry. The run fails with `code` |
| `ConfigError` (`@ryusenkei/core`) | No retry. The run fails with its code |
| anything else | The step is retried (`retries`, default 5 times from 10 seconds, doubling). When retries run out, the run fails |

The code of a failed run is the `StepFailure` code, else the error's `code`, else its message when it looks like a code (`snake_case`), else `workflow_step_failed`. `failed` is called once with that code.

```ts
await step.do('fetch', () => fetchDay(day), { retries: { limit: 3, delayMs: 1_000, backoff: 'linear' } });
```

## Runners

`Workflows` is `{ start, cancel, status }`. IDs are 1–100 characters of letters, digits, `_`, and `-`, and do not start with `-`. Build an ID from what makes the run unique (for example the job, the project, and the date) to start it once.

```ts
const result = await workflows.start({ id: `reindex-${project}-${date}`, name: 'reindex', payload: { project } });
// 'started' or 'exists'
```

### Cloudflare Workflows

One `WorkflowEntrypoint` class takes every definition. The instance params are `{ name, payload }`.

```ts
import { WorkflowEntrypoint } from 'cloudflare:workers';
import { workflowTable } from '@ryusenkei/workflow';
import { cloudflareWorkflows, runCloudflareWorkflow, type CloudflareParams } from '@ryusenkei/workflow/cloudflare';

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

### Local and tests

`localWorkflows` runs each start in the same process and keeps the state in memory. Pass `wait` to skip the waits in tests, and await `settled()` to let every run finish.

```ts
const workflows = localWorkflows({ table, within: (_input, run) => run({ db, bucket }), wait: async () => {} });
await workflows.start({ id: 'run-1', name: 'export-all', payload: { table: 'posts' } });
await workflows.settled();
expect(await workflows.status('run-1')).toEqual({ state: 'completed', error: null });
```
