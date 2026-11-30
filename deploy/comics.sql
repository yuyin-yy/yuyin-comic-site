-- ============================================================
-- 余音的小破站 · 漫画数据表（全局共享，不跟用户走）
-- 用法：mysql < deploy/comics.sql
-- 说明：src_id 唯一（源站 id），应用内 id 自增且保持稳定，
--       收藏表 favorites.comic_id 引用的就是这里的 id。
-- ============================================================

CREATE TABLE IF NOT EXISTS `comics` (
  `id`         INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '应用内 id（稳定）',
  `src_id`     INT UNSIGNED NOT NULL                COMMENT '源站漫画 id',
  `title`      VARCHAR(200) NOT NULL                COMMENT '标题',
  `author`     VARCHAR(120) NOT NULL DEFAULT ''     COMMENT '作者',
  `cover`      VARCHAR(255) NOT NULL DEFAULT ''     COMMENT '封面相对路径',
  `tags`       JSON NULL                            COMMENT '题材数组',
  `region`     VARCHAR(32)  NOT NULL DEFAULT ''     COMMENT '地区（国漫/日漫…）',
  `audience`   VARCHAR(32)  NOT NULL DEFAULT ''     COMMENT '受众（男频/女频）',
  `rating`     DECIMAL(3,1) NOT NULL DEFAULT 0      COMMENT '评分，0 表示无评分',
  `status`     VARCHAR(16)  NOT NULL DEFAULT ''     COMMENT '连载状态',
  `chapter`    VARCHAR(200) NOT NULL DEFAULT ''     COMMENT '最新章节标题',
  `total`      INT UNSIGNED NOT NULL DEFAULT 0      COMMENT '总话数',
  `heat`       BIGINT UNSIGNED NOT NULL DEFAULT 0   COMMENT '热度',
  `updated`    DATE NULL                            COMMENT '最近更新日期',
  `desc`       TEXT NULL                            COMMENT '简介',
  `read_url`   VARCHAR(255) NOT NULL DEFAULT ''     COMMENT '源站阅读地址',
  `detail_url` VARCHAR(255) NOT NULL DEFAULT ''     COMMENT '源站详情地址',
  `has_chs`    TINYINT(1) NOT NULL DEFAULT 0        COMMENT '是否有章节目录',
  `pending`    TINYINT(1) NOT NULL DEFAULT 0        COMMENT '详情是否待补抓',
  `archived`   TINYINT(1) NOT NULL DEFAULT 0        COMMENT '已归档：前台不展示，保留数据可恢复',
  `chapters`   JSON NULL                            COMMENT '章节数组 [[id,标题,日期],…]',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_src` (`src_id`),
  KEY `idx_status` (`status`),
  KEY `idx_heat` (`heat`),
  KEY `idx_updated` (`updated`),
  KEY `idx_region` (`region`),
  KEY `idx_archived` (`archived`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  COMMENT='漫画元数据（全站共享）';

-- 应用账号需要读写这张表（只给 comic 账号补这些权限）
-- GRANT SELECT, INSERT, UPDATE, DELETE ON yuyin_comic.comics TO 'comic'@'localhost';
-- FLUSH PRIVILEGES;
