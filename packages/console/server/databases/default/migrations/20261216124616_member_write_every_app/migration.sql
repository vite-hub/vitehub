-- A member or an invitation without a row reads every app and changes nothing. A row with write_every_app writes every app. Rows that exist keep their apps and sections.
ALTER TABLE `console_invitation_apps` ADD `write_every_app` integer;--> statement-breakpoint
ALTER TABLE `console_member_apps` ADD `write_every_app` integer;