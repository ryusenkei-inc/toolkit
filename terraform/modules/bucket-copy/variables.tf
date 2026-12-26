variable "name" {
  description = "Name of the Cloud Run job, the Cloud Scheduler job, the service accounts and the alerts (3-26 lowercase letters, digits and hyphens)"
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,24}[a-z0-9]$", var.name))
    error_message = "name must be 3-26 lowercase letters, digits or hyphens, starting with a letter."
  }
}

variable "project_id" {
  description = "Google Cloud project that runs the copy"
  type        = string
}

variable "region" {
  description = "Region of the Cloud Run job and the Cloud Scheduler job"
  type        = string
}

variable "source_endpoint" {
  description = "S3-compatible endpoint of the source, for example https://<account>.r2.cloudflarestorage.com"
  type        = string
}

variable "source_provider" {
  description = "rclone S3 provider of the source (Cloudflare for R2)"
  type        = string
  default     = "Cloudflare"
}

variable "source_bucket" {
  description = "Source bucket"
  type        = string
}

variable "source_prefixes" {
  description = "Prefixes to copy, each ending with / (for example daily/)"
  type        = list(string)

  validation {
    condition     = length(var.source_prefixes) > 0 && alltrue([for p in var.source_prefixes : can(regex("^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*/$", p))])
    error_message = "source_prefixes must be non-empty, and each prefix must end with / and contain no spaces."
  }
}

variable "source_access_key_id_secret" {
  description = "Secret Manager secret ID that holds the access key ID of a read-only key for the source"
  type        = string
}

variable "source_secret_access_key_secret" {
  description = "Secret Manager secret ID that holds the secret access key of a read-only key for the source"
  type        = string
}

variable "destination_bucket" {
  description = "Destination GCS bucket"
  type        = string
}

variable "destination_prefix" {
  description = "Prefix in the destination bucket under which the source prefixes are written (empty, or ending with /)"
  type        = string
  default     = ""

  validation {
    condition     = var.destination_prefix == "" || can(regex("^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*/$", var.destination_prefix))
    error_message = "destination_prefix must be empty or end with /."
  }
}

variable "schedule" {
  description = "Cron schedule of the copy. The copy only adds missing objects, so running it several times a day is cheap"
  type        = string
  default     = "15 */6 * * *"
}

variable "time_zone" {
  description = "Time zone of the schedule"
  type        = string
  default     = "Etc/UTC"
}

variable "freshness" {
  description = "Alert when no copy has succeeded for this long (a duration in seconds such as 82800s, at most 23.5 hours)"
  type        = string
  default     = "82800s"
}

variable "timeout" {
  description = "Time limit of one execution (a duration in seconds such as 3600s)"
  type        = string
  default     = "3600s"
}

variable "image" {
  description = "rclone container image"
  type        = string
  default     = "docker.io/rclone/rclone:1.69"
}

variable "notification_channels" {
  description = "Monitoring notification channel IDs for the alerts"
  type        = list(string)
  default     = []
}
