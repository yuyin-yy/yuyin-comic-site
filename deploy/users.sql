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
--   nickname = 显示名，可重复、可留空（留空则界面回落到 username）
CREATE TABLE IF NOT EXISTS `users` (
  `id`         INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键',
  `username`   VARCHAR(20)  NOT NULL                COMMENT '登录名，2-20 位中英文数字下划线',
  `email`      VARCHAR(120) NULL                    COMMENT '邮箱，唯一；管理员账号必填',
  `nickname`   VARCHAR(32)  NULL                    COMMENT '显示名，可重复，留空回落 username',
  `avatar`     VARCHAR(160) NULL                    COMMENT '头像路径，空则用站内默认头像',
  `bio`        VARCHAR(160) NULL                    COMMENT '一句话简介',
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

-- 单调递增的 id 序列
-- 为什么单独建表：users.id 用 MAX(id)+1 分配时，删掉末尾几个用户会让新用户
-- 拿到被删的号；而 JWT 里带着旧 id 且 2 小时内不失效，复用 id 等于把旧 token
-- 指向新用户。这张表只增不减，删除用户后号段也不会回退。
CREATE TABLE IF NOT EXISTS `id_seq` (
  `name` VARCHAR(24) NOT NULL PRIMARY KEY COMMENT '序列名，如 user',
  `val`  INT UNSIGNED NOT NULL            COMMENT '已分配到的最大值'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
  COMMENT='单调递增的 id 序列';

INSERT INTO `id_seq` (`name`, `val`) VALUES ('user', 0)
  ON DUPLICATE KEY UPDATE `val` = `val`;

-- 给应用账号授权（Docker 里 MYSQL_USER 会自动授权，裸机部署需要手动执行）
-- CREATE USER IF NOT EXISTS 'comic'@'localhost' IDENTIFIED BY '改成你的密码';
-- GRANT SELECT, INSERT, UPDATE ON yuyin_comic.* TO 'comic'@'localhost';
-- FLUSH PRIVILEGES;
