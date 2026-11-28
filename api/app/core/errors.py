"""统一错误响应：保持 `{success, message}` 与现有前端兼容。

FastAPI 默认的校验错误结构是 `{"detail": [...]}`，前端拿不到 message 字段，
所以这里统一改写，并保留 `errors` 明细供调试。
"""
import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

log = logging.getLogger("api.errors")


def install(app: FastAPI) -> None:
    """在应用上注册三个异常处理器。"""

    @app.exception_handler(HTTPException)
    async def _http_error(request: Request, exc: HTTPException):
        return JSONResponse(
            status_code=exc.status_code,
            content={"success": False, "message": str(exc.detail)},
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError):
        errors = exc.errors()
        first = errors[0] if errors else {}
        # 定位到具体字段，例如 username / body.password
        loc = ".".join(str(x) for x in first.get("loc", []) if x not in ("body", "query", "path"))
        msg = first.get("msg", "参数不合法")
        return JSONResponse(
            status_code=422,
            content={
                "success": False,
                "message": f"参数校验失败：{loc} {msg}".strip(),
                "errors": jsonable_encoder(errors),
            },
        )

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception):
        log.exception("未处理异常：%s %s", request.method, request.url.path)
        return JSONResponse(status_code=500, content={"success": False, "message": "服务器内部错误"})
