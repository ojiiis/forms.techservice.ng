CREATE TABLE IF NOT EXISTS `sessions` (
  `token_hash` char(64) NOT NULL,
  `uid` varchar(64) NOT NULL,
  `expires` bigint NOT NULL,
  PRIMARY KEY (`token_hash`),
  KEY `idx_sessions_uid` (`uid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
