"""Agent 层错误类型与稳定错误码。"""

from __future__ import annotations

from typing import Any

BACKEND_UNREACHABLE = "BACKEND_UNREACHABLE"
BACKEND_PROTOCOL_ERROR = "BACKEND_PROTOCOL_ERROR"
RESULT_UNKNOWN = "RESULT_UNKNOWN"
USAGE_ERROR = "USAGE_ERROR"
INTERNAL_ERROR = "INTERNAL_ERROR"


class AgentError(Exception):
    """携带稳定错误码、详情与 CLI 退出码的异常。

    退出码约定：1 后端明确拒绝；2 参数/用法/本地输入错误；3 后端不可达/协议异常/非幂等写结果不明。
    """

    def __init__(
        self,
        code: str,
        message: str,
        details: Any = None,
        *,
        exit_code: int = 1,
        http_status: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details
        self.exit_code = int(exit_code)
        self.http_status = http_status

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.details is not None:
            payload["details"] = self.details
        else:
            payload["details"] = {}
        return payload


def usage_error(message: str, details: Any = None) -> AgentError:
    return AgentError(USAGE_ERROR, message, details, exit_code=2)


def backend_unreachable(message: str, details: Any = None) -> AgentError:
    return AgentError(BACKEND_UNREACHABLE, message, details, exit_code=3)


def backend_protocol_error(message: str, details: Any = None) -> AgentError:
    return AgentError(BACKEND_PROTOCOL_ERROR, message, details, exit_code=3)


def result_unknown(message: str, details: Any = None) -> AgentError:
    return AgentError(RESULT_UNKNOWN, message, details, exit_code=3)


def internal_error(message: str, details: Any = None) -> AgentError:
    return AgentError(INTERNAL_ERROR, message, details, exit_code=1)
