-- Webhooks: outbound HTTP callbacks fired when a form receives a submission.
-- Safe to run more than once.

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
