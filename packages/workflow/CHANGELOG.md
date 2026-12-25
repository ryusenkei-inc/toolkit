# Changelog

## 0.1.0

- First version: the `Step` interface (`step.do` with per-step retries, `step.sleep`), `StepWait`, `StepFailure`, `workflowTable`, the `Workflows` runner (`start` refuses a second start with the same ID, `cancel`, `status`), `localWorkflows` for local runs and tests, and the Cloudflare Workflows implementation in `@ryusenkei/workflow/cloudflare` (`runCloudflareWorkflow`, `cloudflareWorkflows`).
