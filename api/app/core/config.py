"""全局配置：从 api/.env 读取，集中管理，避免 os.getenv 散落各处。

关键路径说明：
  __file__            = api/app/core/config.py
  parents[0] = core   parents[1] = app   parents[2] = api   parents[3] = 项目根
"""
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

API_ROOT = Path(__file__).resolve().parents[2]      # api/
PROJECT_ROOT = API_ROOT.parent                       # 余音的小破站AI版/


class Settings(BaseSettings):
    """所有可调项都有默认值，保证“零配置也能启动”（只是连不上库）。"""

    model_config = SettingsConfigDict(
        env_file=str(API_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "dev"
    app_version: str = "0.1.0"

    # 数据库：默认指向本机 3306，账号用程序账号 comic
    db_url: str = (
        "mysql+pymysql://comic:change-me@127.0.0.1:3306/yuyin_comic?charset=utf8mb4"
    )

    # 与线上 .env 保持相同即可复用现有 token
    jwt_secret: str = "dev-secret-change-me"
    jwt_expire_days: int = 7

    max_upload_mb: int = 5
    allow_write_scripts: bool = False
    enable_scheduler: bool = True
    require_admin: bool = False

    # 留空 = 不托管静态站点；填 public 绝对路径可整站预览
    static_dir: str = ""

    @property
    def upload_dir(self) -> Path:
        """上传文件根目录（api/storage/uploads）。"""
        return API_ROOT / "storage" / "uploads"


settings = Settings()
