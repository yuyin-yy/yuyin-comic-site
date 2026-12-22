-- ============================================================
-- 余音的小破站 · 建表脚本
-- 用法一（Docker）：放在 docker-entrypoint-initdb.d 下，首次启动自动执行
-- 用法二（裸机）：mysql -uroot -p < deploy/users.sql
-- ============================================================

CREATE DATABASE IF NOT EXISTS `yuyin_comic`
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_general_ci;

USE `yuyin_comic`;

-- 账号表：只存用户名与 bcrypt 哈希，不存明文密码
-- 三个唯一标识的分工：
--   username = 登录名，可修改但不可重复
--   email    = 登录/找回凭证，注册必填，全局唯一
CREATE TABLE IF NOT EXISTS `users` (
  `id`         INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `username`   VARCHAR(20)  NOT NULL                COMMENT '登录名，2-20 位中英文数字下划线',
  `email`      VARCHAR(120) NULL                    COMMENT '邮箱，唯一；管理员账号必填',
  `avatar`     VARCHAR(160) NULL                    COMMENT '头像路径，空则用站内默认头像',
  `bio`        VARCHAR(160) NULL                    COMMENT '一句话简介，应用层限 50 字（列宽留余量）',
  `birthday`   DATE         NULL                    COMMENT '生日，个人资料页用滚轮选择',
  `password`   VARCHAR(100) NOT NULL                COMMENT 'bcrypt 哈希，固定 60 字符，留余量',
  `is_admin`   TINYINT(1)   NOT NULL DEFAULT 0      COMMENT '是否管理员',
  `created_at` TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '注册时间',
  `last_login` TIMESTAMP    NULL     DEFAULT NULL   COMMENT '最后登录时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_username` (`username`),
  UNIQUE KEY `uk_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  COMMENT='站点账号';

-- id 序列表（已停用，仅保留以兼容已有数据库）
-- 早期为「删除用户后 id 也不回退」引入；站长确认不会随意删用户，
-- 用户 id 已改回 MAX(id) + 1（末尾加），代码不再读写本表。
-- 若将来想恢复「号段永不回退」，把 lib/users.js 的 nextUserId 改回读这里即可。
CREATE TABLE IF NOT EXISTS `id_seq` (
  `name` VARCHAR(24) NOT NULL PRIMARY KEY COMMENT '序列名，如 user',
  `val`  INT UNSIGNED NOT NULL            COMMENT '已分配到的最大值'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  COMMENT='单调递增的 id 序列（已停用）';

INSERT INTO `id_seq` (`name`, `val`) VALUES ('user', 0)
  ON DUPLICATE KEY UPDATE `val` = `val`;

-- 给应用账号授权（Docker 里 MYSQL_USER 会自动授权，裸机部署需要手动执行）
-- CREATE USER IF NOT EXISTS 'comic'@'localhost' IDENTIFIED BY '改成你的密码';
-- GRANT SELECT, INSERT, UPDATE ON yuyin_comic.* TO 'comic'@'localhost';
-- FLUSH PRIVILEGES;

-- ============================================================
-- 账号安全（2026-12-22 新增）：邮箱验证状态与一次性令牌
-- 应用启动时也会 CREATE TABLE IF NOT EXISTS；手动建库时一并执行更稳妥。
-- ============================================================
CREATE TABLE IF NOT EXISTS `user_security` (
  `user_id`           INT UNSIGNED NOT NULL COMMENT '用户 id（对应 users.id）',
  `email_verified`    TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '邮箱是否已验证',
  `email_verified_at` DATETIME     NULL DEFAULT NULL COMMENT '验证时间',
  PRIMARY KEY (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  COMMENT='账号安全状态';

CREATE TABLE IF NOT EXISTS `account_tokens` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `user_id`    INT UNSIGNED    NOT NULL COMMENT '用户 id',
  `kind`       VARCHAR(16)     NOT NULL COMMENT 'verify=邮箱验证 / reset=找回密码',
  `token_hash` CHAR(64)        NOT NULL COMMENT '令牌 SHA-256，不存明文',
  `expires_at` DATETIME        NOT NULL COMMENT '过期时间',
  `used_at`    DATETIME        NULL DEFAULT NULL COMMENT '使用时间，非空表示已用',
  `created_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_token_hash` (`token_hash`),
  KEY `idx_user_kind` (`user_id`, `kind`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  COMMENT='邮箱验证与重置密码一次性令牌';
