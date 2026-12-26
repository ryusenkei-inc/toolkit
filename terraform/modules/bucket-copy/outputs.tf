output "job_name" {
  description = "Name of the Cloud Run job (run it by hand with gcloud run jobs execute)"
  value       = google_cloud_run_v2_job.copy.name
}

output "service_account_email" {
  description = "Service account that runs the copy"
  value       = google_service_account.copy.email
}
