-- Run once on existing FormFlow DB to add email/profile fields
ALTER TABLE `users`
  ADD COLUMN IF NOT EXISTS `email_notifications` tinyint(1) NOT NULL DEFAULT 1 AFTER `status`,
  ADD COLUMN IF NOT EXISTS `reset_token` varchar(128) DEFAULT NULL AFTER `email_notifications`,
  ADD COLUMN IF NOT EXISTS `reset_token_expires` bigint DEFAULT NULL AFTER `reset_token`;

-- MySQL 8.0.12+ supports IF NOT EXISTS on ADD COLUMN in some versions;
-- if your server rejects IF NOT EXISTS, use the plain version below instead:
-- ALTER TABLE `users`
--   ADD COLUMN `email_notifications` tinyint(1) NOT NULL DEFAULT 1 AFTER `status`,
--   ADD COLUMN `reset_token` varchar(128) DEFAULT NULL AFTER `email_notifications`,
--   ADD COLUMN `reset_token_expires` bigint DEFAULT NULL AFTER `reset_token`,
--   ADD KEY `idx_users_reset_token` (`reset_token`);
