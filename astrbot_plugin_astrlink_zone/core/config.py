"""插件配置解析与校验。"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from urllib.parse import urlsplit

DEFAULT_BASE_URL = "http://127.0.0.1:18765"
DEFAULT_HEARTBEAT_INTERVAL = 60
DEFAULT_REQUEST_TIMEOUT = 15

MIN_HEARTBEAT_INTERVAL = 10
MIN_REQUEST_TIMEOUT = 3
MAX_REQUEST_TIMEOUT = 60


class ConfigError(ValueError):
    """配置缺失或非法；错误信息不包含任何令牌值。"""


@dataclass(frozen=True)
class PluginConfig:
    astrlink_base_url: str
    instance_id: str
    instance_token: str
    heartbeat_interval_sec: int
    request_timeout_sec: int


def _as_text(value: object) -> str:
    if isinstance(value, str):
        return value.strip()
    if value is None:
        return ""
    return str(value).strip()


def _as_int(value: object, default: int) -> int | None:
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return default
        try:
            return int(text)
        except ValueError:
            return None
    return None


def normalize_base_url(raw: str) -> str:
    """校验并规范化 AstrLink 本地服务基址（仅 http/https，去掉末尾斜杠）。"""
    text = _as_text(raw)
    if not text:
        raise ConfigError("astrlink_base_url 未配置")
    if any(ch.isspace() or ord(ch) < 0x20 for ch in text):
        raise ConfigError("astrlink_base_url 含有空白或控制字符")
    parts = urlsplit(text)
    if parts.scheme not in ("http", "https"):
        raise ConfigError("astrlink_base_url 必须以 http:// 或 https:// 开头")
    if not parts.hostname:
        raise ConfigError("astrlink_base_url 缺少主机名")
    if parts.username is not None or parts.password is not None:
        raise ConfigError("astrlink_base_url 不能包含用户名或密码")
    if parts.query or parts.fragment:
        raise ConfigError("astrlink_base_url 不能包含查询参数或片段")
    try:
        _ = parts.port
    except ValueError as exc:
        raise ConfigError("astrlink_base_url 端口不合法") from exc
    normalized = text.rstrip("/")
    return normalized


def load_config(raw: Mapping[str, object] | None) -> PluginConfig:
    """从 AstrBot 配置字典读取并校验插件配置；失败抛 ConfigError。"""
    data: Mapping[str, object] = raw if isinstance(raw, Mapping) else {}

    base_url = normalize_base_url(
        _as_text(data.get("astrlink_base_url")) or DEFAULT_BASE_URL
    )

    instance_id = _as_text(data.get("instance_id"))
    if not instance_id:
        raise ConfigError(
            "instance_id 未配置，请在 AstrLink 设置 → 动态流中获取实例 ID"
        )

    instance_token = _as_text(data.get("instance_token"))
    if not instance_token:
        raise ConfigError(
            "instance_token 未配置，请在 AstrLink 设置 → 动态流中获取实例令牌"
        )

    heartbeat = _as_int(data.get("heartbeat_interval_sec"), DEFAULT_HEARTBEAT_INTERVAL)
    if heartbeat is None:
        raise ConfigError("heartbeat_interval_sec 必须是整数")
    if heartbeat < MIN_HEARTBEAT_INTERVAL:
        raise ConfigError(
            f"heartbeat_interval_sec 不能小于 {MIN_HEARTBEAT_INTERVAL} 秒"
        )

    timeout = _as_int(data.get("request_timeout_sec"), DEFAULT_REQUEST_TIMEOUT)
    if timeout is None:
        raise ConfigError("request_timeout_sec 必须是整数")
    if not MIN_REQUEST_TIMEOUT <= timeout <= MAX_REQUEST_TIMEOUT:
        raise ConfigError(
            f"request_timeout_sec 必须在 {MIN_REQUEST_TIMEOUT}~{MAX_REQUEST_TIMEOUT} 秒之间"
        )

    return PluginConfig(
        astrlink_base_url=base_url,
        instance_id=instance_id,
        instance_token=instance_token,
        heartbeat_interval_sec=heartbeat,
        request_timeout_sec=timeout,
    )
