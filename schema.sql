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
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  UNIQUE KEY `uq_users_uid` (`uid`),
  UNIQUE KEY `uq_users_public_key` (`public_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `forms` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `owner_id` varchar(64) NOT NULL,
  `form_id` varchar(32) NOT NULL,
  `form_label` varchar(100) NOT NULL,
  `last_active` varchar(32) NOT NULL DEFAULT '0',
  `redirect_url` text DEFAULT NULL,
  `success_message` varchar(200) DEFAULT 'Your form has been submitted successfully.',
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

-- Optional: migrate existing plaintext passwords on first login (handled in app).
-- If upgrading from v1, add missing indexes:
-- ALTER TABLE users ADD UNIQUE KEY uq_users_email (email), ADD UNIQUE KEY uq_users_uid (uid), ADD UNIQUE KEY uq_users_public_key (public_key);
-- ALTER TABLE forms ADD UNIQUE KEY uq_forms_form_id (form_id), ADD KEY idx_forms_owner (owner_id);
-- ALTER TABLE form_submission ADD KEY idx_sub_owner (owner_id), ADD KEY idx_sub_form (form_id), ADD KEY idx_sub_owner_form (owner_id, form_id);
