-- FormFlow production schema (MariaDB / MySQL 8+)
-- Import after creating database: CREATE DATABASE doksummz_form CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS `users` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `email` varchar(320) NOT NULL,
  `password` varchar(255) NOT NULL,
  `fullname` varchar(200) NOT NULL,
  `uid` varchar(64) NOT NULL,
  `public_key` varchar(64) NOT NULL,
  `date` varchar(32) NOT NULL,
  `status` enum('active','disabled') NOT NULL DEFAULT 'active',
  `email_notifications` tinyint(1) NOT NULL DEFAULT 1,
  `reset_token` varchar(128) DEFAULT NULL,
  `reset_token_expires` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  UNIQUE KEY `uq_users_uid` (`uid`),
  UNIQUE KEY `uq_users_public_key` (`public_key`),
  KEY `idx_users_reset_token` (`reset_token`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `forms` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `owner_id` varchar(64) NOT NULL,
  `form_id` varchar(32) NOT NULL,
  `form_label` varchar(100) NOT NULL,
  `last_active` varchar(32) NOT NULL DEFAULT '0',
  `redirect_url` text DEFAULT NULL,
  `success_message` varchar(200) DEFAULT 'Your form has been submitted successfully.',
  `fields` longtext DEFAULT NULL,
  `date` varchar(32) NOT NULL,
  `status` enum('active','inactive') NOT NULL DEFAULT 'active',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_forms_form_id` (`form_id`),
  KEY `idx_forms_owner` (`owner_id`),
  KEY `idx_forms_owner_status` (`owner_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `form_submission` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `form_id` varchar(32) NOT NULL,
  `owner_id` varchar(64) NOT NULL,
  `data` longtext NOT NULL,
  `view` tinyint(1) NOT NULL DEFAULT 0,
  `date` varchar(32) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sub_owner` (`owner_id`),
  KEY `idx_sub_form` (`form_id`),
  KEY `idx_sub_owner_form` (`owner_id`,`form_id`),
  KEY `idx_sub_owner_id` (`owner_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Upgrade from v2.0 (run if table already exists without new columns):
-- ALTER TABLE `users`
--   ADD COLUMN `email_notifications` tinyint(1) NOT NULL DEFAULT 1 AFTER `status`,
--   ADD COLUMN `reset_token` varchar(128) DEFAULT NULL AFTER `email_notifications`,
--   ADD COLUMN `reset_token_expires` bigint DEFAULT NULL AFTER `reset_token`,
--   ADD KEY `idx_users_reset_token` (`reset_token`);

CREATE TABLE IF NOT EXISTS `sessions` (
  `token_hash` char(64) NOT NULL,
  `uid` varchar(64) NOT NULL,
  `expires` bigint NOT NULL,
  PRIMARY KEY (`token_hash`),
  KEY `idx_sessions_uid` (`uid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Webhooks (see migrate_webhooks.sql) ──
CREATE TABLE IF NOT EXISTS `webhooks` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `webhook_id` varchar(32) NOT NULL,
  `owner_id` varchar(64) NOT NULL,
  `form_id` varchar(32) DEFAULT NULL COMMENT 'NULL = every form owned by owner_id',
  `name` varchar(100) NOT NULL,
  `url` text NOT NULL,
  `secret` varchar(80) NOT NULL,
  `headers` longtext DEFAULT NULL COMMENT 'JSON object of custom request headers',
  `status` enum('active','disabled') NOT NULL DEFAULT 'active',
  `failure_count` int unsigned NOT NULL DEFAULT 0 COMMENT 'consecutive deliveries that exhausted all retries',
  `disabled_reason` varchar(255) DEFAULT NULL,
  `last_delivery_at` bigint DEFAULT NULL,
  `last_status` varchar(16) DEFAULT NULL,
  `created_at` bigint NOT NULL,
  `updated_at` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_webhooks_webhook_id` (`webhook_id`),
  KEY `idx_webhooks_owner` (`owner_id`),
  KEY `idx_webhooks_dispatch` (`owner_id`,`status`,`form_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `webhook_deliveries` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `delivery_id` char(36) NOT NULL,
  `event_id` char(40) NOT NULL,
  `webhook_id` varchar(32) NOT NULL,
  `owner_id` varchar(64) NOT NULL,
  `form_id` varchar(32) DEFAULT NULL,
  `submission_id` int unsigned DEFAULT NULL,
  `event` varchar(64) NOT NULL,
  `payload` longtext NOT NULL,
  `status` enum('pending','sending','retrying','success','failed') NOT NULL DEFAULT 'pending',
  `attempts` tinyint unsigned NOT NULL DEFAULT 0,
  `next_attempt_at` bigint NOT NULL,
  `response_status` smallint DEFAULT NULL,
  `response_body` text DEFAULT NULL,
  `error` varchar(500) DEFAULT NULL,
  `duration_ms` int unsigned DEFAULT NULL,
  `created_at` bigint NOT NULL,
  `delivered_at` bigint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wd_delivery_id` (`delivery_id`),
  KEY `idx_wd_due` (`status`,`next_attempt_at`),
  KEY `idx_wd_webhook` (`webhook_id`,`id`),
  KEY `idx_wd_owner` (`owner_id`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
