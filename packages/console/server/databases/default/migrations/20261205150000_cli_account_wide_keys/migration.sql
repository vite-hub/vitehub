-- A key from the CLI device login acts in every team of the person. Keys that exist keep acting in their one team.
ALTER TABLE `console_api_keys` ADD `account_wide` integer DEFAULT false NOT NULL;