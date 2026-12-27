CREATE INDEX `vitehub_comment_messages_attachments` ON `vitehub_comment_messages` (`id`,`thread_id`,`attachments`) WHERE attachments <> '[]';
