CREATE INDEX `session_active_organization_idx` ON `session` (`active_organization_id`) WHERE active_organization_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `account_provider_account_idx` ON `account` (`provider_id`,`account_id`);
--> statement-breakpoint
CREATE INDEX `invitation_lower_email_status_expires_idx` ON `invitation` (lower(email),`status`,`expires_at`);
--> statement-breakpoint
CREATE INDEX `invitation_org_status_expires_idx` ON `invitation` (`organization_id`,`status`,`expires_at`);
--> statement-breakpoint
CREATE INDEX `console_site_grants_project_active_idx` ON `console_site_grants` (`project_id`,`expires_at`) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE INDEX `console_site_links_project_kind_active_idx` ON `console_site_links` (`project_id`,`kind`,`expires_at`) WHERE revoked_at IS NULL;
