/**
 * PM2 配置：把 FastAPI（api/）跑成常驻服务。
 *
 * 部署位置：/var/www/comic/deploy/ecosystem-api.config.js
 * 启动：cd /var/www/comic && pm2 start deploy/ecosystem-api.config.js
 *
 * 说明：
 *  - 只监听 127.0.0.1:8001，外网访问不到（ufw 也没开这个口）
 *  - 线上浏览器访问的是 Node 的 3000 端口，Node 把 /api/comics、/api/meta
 *    反代到这里，所以不用改 NAT 规则
 *  - Node 那边用 COMIC_API 指定上游，默认就是 http://127.0.0.1:8001
 */
module.exports = {
  apps: [
    {
      name: 'comic-api',
      script: '/var/www/comic/api/.venv/bin/python',
      args: '-m uvicorn app.main:app --host 127.0.0.1 --port 8001 --workers 1',
      cwd: '/var/www/comic/api',
      interpreter: 'none',
      autorestart: true,
      max_memory_restart: '320M',
      out_file: '/var/www/comic/logs/api-out.log',
      error_file: '/var/www/comic/logs/api-err.log',
      merge_logs: true,
      time: true,
      env: {
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        // 任务时间戳按北京时间记录（服务器系统时区是 UTC）
        TZ: 'Asia/Shanghai'
      }
    }
  ]
};
