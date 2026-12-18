"""AutoTest 回环 HTTP 客户端：URL 校验、错误映射、非幂等写结果不明保护。"""

from __future__ import annotations

import os
from typing import Any
from urllib.parse import urlparse

import httpx

from .errors import (
    AgentError,
    backend_protocol_error,
    backend_unreachable,
    result_unknown,
)
from .shaping import redact_details, truncate_text

DEFAULT_URL = "http://127.0.0.1:8787"
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
DEFAULT_TIMEOUT_S = 30.0
CONNECT_TIMEOUT_S = 3.0


def resolve_base_url(raw: str | None = None) -> str:
    """解析并校验后端地址：只接受回环地址，拒绝凭据/路径/查询/跨主机。"""
    value = str(raw).strip() if raw is not None else str(os.environ.get("AUTOTEST_URL") or "").strip()
    if not value:
        value = DEFAULT_URL
    parsed = urlparse(value)
    if parsed.scheme not in ("http", "https"):
        raise backend_unreachable(
            f"AUTOTEST_URL 协议不支持：{value}（只允许 http/https 回环地址）",
            {"url": value},
        )
    if parsed.username or parsed.password:
        raise backend_unreachable(
            "AUTOTEST_URL 不能包含用户名或密码",
            {"url": value},
        )
    host = (parsed.hostname or "").lower()
    if host not in LOOPBACK_HOSTS:
        raise backend_unreachable(
            f"AUTOTEST_URL 只接受回环地址（127.0.0.1 / localhost / [::1]），收到：{value}",
            {"url": value, "host": host or None},
        )
    if parsed.query or parsed.fragment or parsed.path not in ("", "/"):
        raise backend_unreachable(
            "AUTOTEST_URL 只接受后端根地址（不要带路径/查询/片段）",
            {"url": value},
        )
    # 规范化：去掉末尾斜杠，IPv6 保留方括号由 urlparse/httpx 处理。
    normalized = value.rstrip("/")
    return normalized


class AutoTestClient:
    """同步 HTTP 客户端；CLI 与 MCP 共用。"""

    def __init__(
        self,
        base_url: str | None = None,
        *,
        transport: httpx.BaseTransport | None = None,
        timeout_s: float = DEFAULT_TIMEOUT_S,
        connect_timeout_s: float = CONNECT_TIMEOUT_S,
    ) -> None:
        self.base_url = resolve_base_url(base_url)
        self._client = httpx.Client(
            base_url=self.base_url,
            follow_redirects=False,
            timeout=httpx.Timeout(timeout_s, connect=connect_timeout_s),
            transport=transport,
        )

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> AutoTestClient:
        return self

    def __exit__(self, *exc_info: Any) -> None:
        self.close()

    def console_url(self, path: str = "/console") -> str:
        suffix = path if path.startswith("/") else f"/{path}"
        return f"{self.base_url}{suffix}"

    # ------------------------------------------------------------ 底层请求
    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: Any = None,
        raw: bool = False,
        non_idempotent: bool | None = None,
        unknown_hint: str = "请先查询确认结果，再决定是否重试；不要自动重复提交",
    ) -> Any:
        write = non_idempotent if non_idempotent is not None else method.upper() not in ("GET", "HEAD")
        try:
            response = self._client.request(method, path, params=params, json=json_body)
        except httpx.ConnectError as exc:
            raise backend_unreachable(
                f"AutoTest 后端不可达：{self.base_url}（请确认后端已启动，本工具不会自动启动后端）",
                {"url": self.base_url, "error": str(exc)},
            ) from exc
        except httpx.ConnectTimeout as exc:
            raise backend_unreachable(
                f"连接 AutoTest 后端超时：{self.base_url}",
                {"url": self.base_url, "error": str(exc)},
            ) from exc
        except httpx.TimeoutException as exc:
            if write:
                raise result_unknown(
                    f"请求 {method} {path} 已发出但等待响应超时，结果不明",
                    {
                        "method": method,
                        "path": path,
                        "url": self.base_url,
                        "hint": unknown_hint,
                    },
                ) from exc
            raise backend_unreachable(
                f"请求 AutoTest 后端超时：{method} {path}",
                {"url": self.base_url, "method": method, "path": path},
            ) from exc
        except httpx.RequestError as exc:
            if write:
                raise result_unknown(
                    f"请求 {method} {path} 后连接中断，结果不明",
                    {
                        "method": method,
                        "path": path,
                        "url": self.base_url,
                        "hint": unknown_hint,
                        "error": str(exc),
                    },
                ) from exc
            raise backend_unreachable(
                f"连接 AutoTest 后端失败：{method} {path}（{exc}）",
                {"url": self.base_url, "method": method, "path": path},
            ) from exc

        status = int(response.status_code)
        if 300 <= status < 400:
            raise backend_protocol_error(
                "AutoTest 后端返回重定向，已拒绝跟随（不跟随跨主机跳转）",
                {"status": status, "location": response.headers.get("location"), "path": path},
            )
        if status >= 400:
            self._raise_http_error(response, path)
        if raw:
            return response.content
        if not response.content:
            return {}
        try:
            return response.json()
        except ValueError as exc:
            preview, _, _ = truncate_text(response.text, 500)
            raise backend_protocol_error(
                "AutoTest 后端返回了非 JSON 响应",
                {"status": status, "path": path, "body_preview": preview},
            ) from exc

    def _raise_http_error(self, response: httpx.Response, path: str) -> None:
        status = int(response.status_code)
        try:
            body = response.json()
        except ValueError:
            body = None
        if isinstance(body, dict) and isinstance(body.get("error"), dict):
            error = body["error"]
            code = str(error.get("code") or "BACKEND_ERROR")
            message = str(error.get("message") or f"AutoTest 后端返回错误（HTTP {status}）")
            details = redact_details(error.get("details"))
            raise AgentError(code, message, details, exit_code=1, http_status=status)
        preview, _, _ = truncate_text(response.text or "", 500)
        raise backend_protocol_error(
            f"AutoTest 后端返回了非预期错误响应（HTTP {status}）",
            {"status": status, "path": path, "body_preview": preview},
        )

    # ------------------------------------------------------------ 常用方法
    def get_json(self, path: str, params: dict[str, Any] | None = None) -> Any:
        return self._request("GET", path, params=params)

    def post_json(
        self,
        path: str,
        body: Any = None,
        *,
        non_idempotent: bool = True,
        unknown_hint: str = "请先查询确认结果，再决定是否重试；不要自动重复提交",
    ) -> Any:
        return self._request(
            "POST",
            path,
            json_body=body,
            non_idempotent=non_idempotent,
            unknown_hint=unknown_hint,
        )

    def put_json(
        self,
        path: str,
        body: Any = None,
        *,
        unknown_hint: str = "请先读取脚本确认当前版本，再决定是否重试；不要自动覆盖",
    ) -> Any:
        return self._request("PUT", path, json_body=body, non_idempotent=True, unknown_hint=unknown_hint)

    def get_bytes(self, path: str) -> bytes:
        data = self._request("GET", path, raw=True)
        return bytes(data or b"")
