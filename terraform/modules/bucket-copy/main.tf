locals {
  # Copies each prefix in turn and fails the execution if any prefix fails.
  # --ignore-existing never overwrites an object, and copy never deletes one.
  script = <<-EOT
    status=0
    for prefix in $PREFIXES; do
      rclone copy "src:$SOURCE_BUCKET/$prefix" "dst:$DESTINATION_BUCKET/$DESTINATION_PREFIX$prefix" --ignore-existing --log-level INFO --stats 60s --stats-one-line || status=1
    done
    exit $status
  EOT

  list_role_id = "${replace(var.name, "-", "_")}_list"
  executions   = "resource.type=\"cloud_run_job\" AND resource.labels.job_name=\"${var.name}\" AND metric.type=\"run.googleapis.com/job/completed_execution_count\""
}

# Runs the copy. It can create objects in the destination and list their names, but not read, overwrite or delete them
resource "google_service_account" "copy" {
  project      = var.project_id
  account_id   = "${var.name}-cp"
  display_name = "${var.name} copy"
  description  = "Copies ${var.source_bucket} into gs://${var.destination_bucket} (create and list only)"
}

resource "google_storage_bucket_iam_member" "create" {
  bucket = var.destination_bucket
  role   = "roles/storage.objectCreator"
  member = google_service_account.copy.member
}

# Listing lets rclone skip objects that are already copied without reading them
resource "google_project_iam_custom_role" "list" {
  project     = var.project_id
  role_id     = local.list_role_id
  title       = "${var.name} list"
  permissions = ["storage.objects.list"]
}

resource "google_storage_bucket_iam_member" "list" {
  bucket = var.destination_bucket
  role   = google_project_iam_custom_role.list.id
  member = google_service_account.copy.member
}

resource "google_secret_manager_secret_iam_member" "source_key" {
  for_each  = toset([var.source_access_key_id_secret, var.source_secret_access_key_secret])
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.copy.member
}

resource "google_cloud_run_v2_job" "copy" {
  project             = var.project_id
  name                = var.name
  location            = var.region
  deletion_protection = false

  template {
    task_count = 1

    template {
      service_account = google_service_account.copy.email
      timeout         = var.timeout
      max_retries     = 1

      containers {
        image   = var.image
        command = ["/bin/sh", "-c"]
        args    = [local.script]

        env {
          name  = "PREFIXES"
          value = join(" ", var.source_prefixes)
        }
        env {
          name  = "SOURCE_BUCKET"
          value = var.source_bucket
        }
        env {
          name  = "DESTINATION_BUCKET"
          value = var.destination_bucket
        }
        env {
          name  = "DESTINATION_PREFIX"
          value = var.destination_prefix
        }
        env {
          name  = "RCLONE_CONFIG_SRC_TYPE"
          value = "s3"
        }
        env {
          name  = "RCLONE_CONFIG_SRC_PROVIDER"
          value = var.source_provider
        }
        env {
          name  = "RCLONE_CONFIG_SRC_ENDPOINT"
          value = var.source_endpoint
        }
        env {
          name = "RCLONE_CONFIG_SRC_ACCESS_KEY_ID"
          value_source {
            secret_key_ref {
              secret  = var.source_access_key_id_secret
              version = "latest"
            }
          }
        }
        env {
          name = "RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY"
          value_source {
            secret_key_ref {
              secret  = var.source_secret_access_key_secret
              version = "latest"
            }
          }
        }
        env {
          name  = "RCLONE_CONFIG_DST_TYPE"
          value = "google cloud storage"
        }
        env {
          name  = "RCLONE_CONFIG_DST_ENV_AUTH"
          value = "true"
        }
        env {
          name  = "RCLONE_CONFIG_DST_BUCKET_POLICY_ONLY"
          value = "true"
        }
        env {
          name  = "RCLONE_CONFIG_DST_NO_CHECK_BUCKET"
          value = "true"
        }
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.source_key]
}

# Starts the job on the schedule
resource "google_service_account" "scheduler" {
  project      = var.project_id
  account_id   = "${var.name}-sch"
  display_name = "${var.name} scheduler"
  description  = "Starts the Cloud Run job ${var.name}"
}

resource "google_cloud_run_v2_job_iam_member" "scheduler" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.copy.name
  role     = "roles/run.invoker"
  member   = google_service_account.scheduler.member
}

resource "google_cloud_scheduler_job" "copy" {
  project          = var.project_id
  name             = var.name
  region           = var.region
  schedule         = var.schedule
  time_zone        = var.time_zone
  attempt_deadline = "60s"

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.project_id}/locations/${var.region}/jobs/${google_cloud_run_v2_job.copy.name}:run"
    oauth_token {
      service_account_email = google_service_account.scheduler.email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }

  depends_on = [google_cloud_run_v2_job_iam_member.scheduler]
}

resource "google_monitoring_alert_policy" "stale" {
  project               = var.project_id
  display_name          = "${var.name} copy is stale"
  combiner              = "OR"
  notification_channels = var.notification_channels

  conditions {
    display_name = "no successful copy for ${var.freshness}"
    condition_absent {
      filter   = "${local.executions} AND metric.labels.result=\"succeeded\""
      duration = var.freshness
      aggregations {
        alignment_period   = "3600s"
        per_series_aligner = "ALIGN_SUM"
      }
    }
  }

  documentation {
    content   = "No execution of the Cloud Run job ${var.name} has succeeded for ${var.freshness}, so gs://${var.destination_bucket}/${var.destination_prefix} lacks recent objects of ${var.source_bucket}. Read the job's execution logs."
    mime_type = "text/markdown"
  }
}

resource "google_monitoring_alert_policy" "failed" {
  project               = var.project_id
  display_name          = "${var.name} copy failed"
  combiner              = "OR"
  notification_channels = var.notification_channels

  conditions {
    display_name = "a copy failed"
    condition_threshold {
      filter          = "${local.executions} AND metric.labels.result=\"failed\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"
      aggregations {
        alignment_period   = "300s"
        per_series_aligner = "ALIGN_SUM"
      }
    }
  }

  documentation {
    content   = "An execution of the Cloud Run job ${var.name} failed. Read its logs; the next scheduled run copies what is still missing."
    mime_type = "text/markdown"
  }
}
