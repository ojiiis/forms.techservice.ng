-- Optional one-shot migration (also auto-created by traffic-logger.mjs on first hit)
CREATE TABLE IF NOT EXISTS `traffic` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `url` varchar(200) NOT NULL,
  `url_referal` varchar(200) NOT NULL DEFAULT '',
  `ip_addr` varchar(45) NOT NULL,
  `user_agent` text DEFAULT NULL,
  `date_time` datetime NOT NULL DEFAULT current_timestamp(),
  `date_int` int(11) NOT NULL,
  `date` date NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_traffic_date_int` (`date_int`),
  KEY `idx_traffic_ip` (`ip_addr`),
  KEY `idx_traffic_date` (`date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
