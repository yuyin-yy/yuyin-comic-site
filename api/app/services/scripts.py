"""数据管线：把 tools/ 下的 Python 脚本包装成可调用任务（对应落点②）。

安全策略（默认保守）：
  - 只允许执行白名单里的脚本，路径写死在代码里，不接受前端传路径；
  - 标记为 dangerous 的脚本（会修改项目文件），在 ALLOW_WRITE_SCRIPTS=false 时
    只做 dry-run：返回将要执行的命令，不真正运行。
这样学习阶段可以放心点“执行”，不会把 site 的 data.js 改掉。
"""
import subprocess
import sys
from pathlib import Path

from ..core.config import PROJECT_ROOT, settings
from . import comics as comics_service


def _import_comics() -> str:
    """把 data/guazi_comics.json 导入 comics 表（写数据库，不写项目文件）。"""
    result = comics_service.import_from_json()
    return (
        f"导入完成：库内共 {result['total']} 部，新增 {result['inserted']}，"
        f"更新 {result['updated']}（来源 {result['source']}）"
    )


def _tools_demo() -> str:
    """只读示例：列出 tools/ 下的脚本。"""
    folder = PROJECT_ROOT / "tools"
    files = sorted(p.name for p in folder.glob("*.py"))
    return "tools/ 下的 Python 脚本（共 %d 个）：\n%s" % (
        len(files),
        "\n".join(f"- {name}" for name in files),
    )


# 白名单：name -> 说明 / 命令 / 是否危险
# 新增脚本时只需在这里加一条，接口与文档会自动出现
SCRIPTS = {
    "self-check": {
        "desc": "打印 Python 版本与运行环境（只读，安全）",
        "argv": [
            sys.executable,
            "-c",
            "import sys, platform; print('python', sys.version.split()[0]); "
            "print('platform', platform.platform())",
        ],
        "dangerous": False,
        "timeout": 20,
    },
    "list-tools": {
        "desc": "列出 tools/ 目录下的脚本清单（只读，安全）",
        "runner": _tools_demo,
        "dangerous": False,
        "timeout": 10,
    },
    "build-data": {
        "desc": "重建 public/js/data.js（会写项目文件，需 ALLOW_WRITE_SCRIPTS=true）",
        "argv": [sys.executable, str(PROJECT_ROOT / "tools" / "build_data.py")],
        "dangerous": True,
        "timeout": 180,
    },
    "import-comics": {
        "desc": "把 data/guazi_comics.json 导入 comics 表（写数据库，不写文件；幂等）",
        "runner": _import_comics,
        "dangerous": False,
        "timeout": 180,
    },
}


def describe() -> list:
    """给 /api/ops/scripts 用的清单。"""
    out = []
    for name, spec in SCRIPTS.items():
        will_run = (not spec["dangerous"]) or settings.allow_write_scripts
        out.append(
            {
                "name": name,
                "desc": spec["desc"],
                "dangerous": bool(spec["dangerous"]),
                "will_run": will_run,
            }
        )
    return out


def run(name: str) -> str:
    """执行脚本并返回输出；未知名字抛 KeyError，由路由层转 404。"""
    spec = SCRIPTS[name]

    # 纯 Python 实现（不起子进程）
    runner = spec.get("runner")
    if runner:
        return runner()

    argv = spec["argv"]
    command_text = " ".join(argv)

    if spec["dangerous"] and not settings.allow_write_scripts:
        return (
            "[dry-run] 未执行。\n"
            f"将要运行：{command_text}\n"
            "原因：该脚本会修改项目文件；需要时在 api/.env 里设置 ALLOW_WRITE_SCRIPTS=true 再重启服务。"
        )

    proc = subprocess.run(
        argv,
        cwd=str(PROJECT_ROOT),
        capture_output=True,
        text=True,
        timeout=spec["timeout"],
    )
    stdout = (proc.stdout or "")[-4000:]
    stderr = (proc.stderr or "")[-2000:]
    if proc.returncode != 0:
        raise RuntimeError(f"脚本退出码 {proc.returncode}\n{stdout}\n[stderr]\n{stderr}")
    return stdout or "(脚本无输出)"


def exists(name: str) -> bool:
    return name in SCRIPTS
