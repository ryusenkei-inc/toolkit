# Terraform modules

Small modules for putting a product on Cloudflare: DNS records, a Turnstile widget, an Access application, a www redirect for a product with its own domain, and the Search Console verification record. They need Terraform 1.10 or later and the `cloudflare/cloudflare` provider 5.28 or later (5.x).

`bucket-copy` runs on Google Cloud instead and needs the `hashicorp/google` provider 6.x or 7.x.

## Use

Reference a module by Git with a tag, so updates are deliberate:

```hcl
module "turnstile" {
  source     = "git::https://github.com/ryusenkei-inc/toolkit.git//terraform/modules/turnstile-widget?ref=terraform-v0.3.0"
  account_id = var.account_id
  name       = "example contact"
  domains    = ["example.ryusenkei.co.jp"]
}
```

Tags for the modules are `terraform-v<version>`. They don't contain `@`, so the npm publish workflow ignores them. The [CHANGELOG](CHANGELOG.md) lists what each tag changed.

| Module | Creates | Outputs |
| --- | --- | --- |
| `dns-records` | DNS records from a list. Each key is the record's `key`, or else the type, name, and a hash of the content, so several records can share a name and type and reordering never recreates them. Without `key`, changing a record's content recreates that record; give it a `key` to update it in place (move an existing record to its new key with a `moved` block) | `record_ids` |
| `turnstile-widget` | A Turnstile widget for the listed hostnames (`managed` by default) | `sitekey`, `secret` (sensitive) |
| `access-app` | An Access application that admits the listed emails with a one-time code, plus bypass applications for paths such as `/healthz` | `aud` (for `accessAuthenticator` in `@ryusenkei/web/access`), `application_id` |
| `www-redirect` | `www` → apex with a 301, keeping the path and query. With `strip_trailing_slash = true`, also `/path/` → `/path` with a 301 (`/` stays; `trailing_slash_exclude` lists path prefixes, each starting with `/`, to leave alone), and `www` drops the slash in the same hop. `extra_rules` adds your own redirects to the same ruleset, since the phase allows one ruleset per zone. `ruleset_name` keeps the name of a ruleset you import (the default is `<domain> の www の転送`), so it is not replaced. Without these arguments, the plan is the same as in `terraform-v0.1.0` | `ruleset_id` |
| `bucket-copy` | A Cloud Run job that copies the listed prefixes of an S3-compatible bucket (such as R2) into a GCS bucket with `rclone copy --ignore-existing`, so it never overwrites or deletes an object, and a Cloud Scheduler job that runs it. The copy reads the source with a read-only key from two Secret Manager secrets you create (`source_access_key_id_secret`, `source_secret_access_key_secret`), and its service account can only create and list objects in the destination. Two alerts: no successful copy within `freshness`, and a failed execution | `job_name`, `service_account_email` |
| `search-console-verification` | The `google-site-verification=...` TXT records for a Search Console Domain property (`tokens`, one per verifying account; the prefix is optional) | `record_ids` |

## How responsibilities are split

- **Worker custom domains and routes:** wrangler (`routes: [{ pattern, custom_domain: true }]`), not Terraform. Terraform would have to wait for the Worker to exist, and keeping them in wrangler keeps the Worker's config in one place.
- **Shared zone settings** (`always_use_https`, Email Sending, DMARC on the company zone): set once in the company's zone stack. A product under `<code>.<company domain>` must not change them.
- **`www-redirect`:** only for a product's own zone. Its ruleset phase allows one ruleset per zone, so it would collide on a shared zone.
- **Turnstile secret:** pass `secret` from the output straight into the Worker's secrets during deploy instead of copying it into `.env`.
- **State:** use a partial backend (`backend "s3" {}`) and let `node scripts/env.ts tf` from `@ryusenkei/scripts` fill in the bucket, key, and R2 credentials. It also turns on state locking.

## Bucket copy

1. Create a read-only key for the source bucket and store its two halves in the Secret Manager secrets the module names.
2. Apply the module. The first copy runs on the schedule; run it now with `gcloud run jobs execute <job_name> --region <region>`.
3. To restore, copy back from GCS with `gcloud storage cp` or `rclone copy`. Objects are never overwritten, so a changed source object keeps its first copy; give such objects new keys, such as dated ones.

## Search Console

1. Get the verification value from Search Console (Domain property) or with `npx ryusenkei-search-console token example.com` from `@ryusenkei/scripts`.
2. Apply `search-console-verification` with that value.
3. Run `npx ryusenkei-search-console verify example.com` to verify and add `sc-domain:example.com`, then `npx ryusenkei-search-console submit sc-domain:example.com https://example.com/sitemap.xml`.

The [scripts README](../packages/scripts/README.md#search-console) covers the credentials.
