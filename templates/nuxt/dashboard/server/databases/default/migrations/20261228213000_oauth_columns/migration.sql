ALTER TABLE `oauth_client` ADD `id_token_signed_response_alg` text;
--> statement-breakpoint
ALTER TABLE `oauth_client` ADD `sector_identifier` text;
--> statement-breakpoint
ALTER TABLE `oauth_client` ADD `expires_at` integer;
--> statement-breakpoint
ALTER TABLE `oauth_client` ADD `frontchannel_logout_uri` text;
--> statement-breakpoint
ALTER TABLE `oauth_client` ADD `frontchannel_logout_session_required` integer;
--> statement-breakpoint
ALTER TABLE `oauth_client` ADD `require_pushed_authorization_requests` integer DEFAULT false;
--> statement-breakpoint
ALTER TABLE `oauth_resource` ADD `access_token_format` text;
--> statement-breakpoint
ALTER TABLE `oauth_refresh_token` ADD `grant_id` text;
--> statement-breakpoint
ALTER TABLE `oauth_refresh_token` ADD `acr` text;
--> statement-breakpoint
ALTER TABLE `oauth_refresh_token` ADD `amr` text;
--> statement-breakpoint
ALTER TABLE `oauth_access_token` ADD `grant_id` text;
--> statement-breakpoint
ALTER TABLE `oauth_access_token` ADD `act` text;
--> statement-breakpoint
ALTER TABLE `oauth_access_token` ADD `access_token_claims` text;
--> statement-breakpoint
CREATE INDEX `oauthAccessToken_grantId_idx` ON `oauth_access_token` (`grant_id`);
