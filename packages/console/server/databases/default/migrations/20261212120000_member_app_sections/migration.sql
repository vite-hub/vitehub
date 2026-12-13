-- A member or an invitation can limit the Console sections in some apps of its list. Rows that exist keep every section.
ALTER TABLE `console_member_apps` ADD `project_sections` text;--> statement-breakpoint
ALTER TABLE `console_invitation_apps` ADD `project_sections` text;
