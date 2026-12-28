"""AstrLink 本地动态流 HTTP 客户端与图片下载。"""

from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import socket
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urljoin, urlsplit

import aiohttp

from .config import PluginConfig

MAX_IMAGE_COUNT = 9
MAX_IMAGE_BYTES = 2 * 1024 * 1024
MAX_API_BODY_BYTES = 2 * 1024 * 1024
REDIRECT_LIMIT = 3

_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")
_BLOCKED_HOST_SUFFIXES = (".localhost", ".local")


def _is_restricted_ip(
    addr: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> bool:
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped
    if (
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
    ):
        return True
    return isinstance(addr, ipaddress.IPv4Address) and addr in _CGNAT_NET


def _check_image_url_host(url: str) -> tuple[str, int]:
    try:
        parts = urlsplit(url)
        hostname = parts.hostname
        username = parts.username
        password = parts.password
        port = parts.port
    except ValueError as exc:
        raise FeedClientError("validation", "图片地址格式无效") from exc
    if parts.scheme not in ("http", "https") or not hostname:
        raise FeedClientError(
            "validation", "image_urls 仅支持 http:// 或 https:// 开头的图片地址"
        )
    if username is not None or password is not None:
        raise FeedClientError("validation", "图片地址不允许包含凭据信息")
    host = hostname.strip().lower().rstrip(".")
    if not host or host == "localhost" or host.endswith(_BLOCKED_HOST_SUFFIXES):
        raise FeedClientError("validation", "图片地址不允许访问本机或内网主机")
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None and _is_restricted_ip(literal):
        raise FeedClientError("validation", "图片地址不允许访问本机、内网或保留地址")
    if port is None:
        port = 443 if parts.scheme == "https" else 80
    return host, port


async def _ensure_public_image_url(url: str) -> None:
    host, port = _check_image_url_host(url)
    try:
        ipaddress.ip_address(host)
        return
    except ValueError:
        pass
    loop = asyncio.get_running_loop()
    try:
        infos = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise FeedClientError(
            "validation", "无法解析图片主机地址，请检查图片 URL"
        ) from exc
    if not infos:
        raise FeedClientError("validation", "无法解析图片主机地址")
    for info in infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        ip_text = sockaddr[0]
        try:
            addr = ipaddress.ip_address(ip_text)
        except ValueError as exc:
            raise FeedClientError("validation", "图片主机解析结果无效") from exc
        if _is_restricted_ip(addr):
            raise FeedClientError(
                "validation", "图片地址不允许访问本机、内网或保留地址"
            )


class FeedClientError(Exception):
    """客户端错误：携带稳定的错误码与可直接展示给工具调用方的中文提示。"""

    def __init__(self, code: str, message: str, status: int | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


@dataclass(frozen=True)
class FeedListPage:
    items: list[dict[str, Any]]
    next_cursor: str | None
    has_more: bool


def _redact(text: str, token: str) -> str:
    if token and token in text:
        return text.replace(token, "******")
    return text


def _safe_message(raw: object, fallback: str) -> str:
    if isinstance(raw, str):
        text = raw.strip()
        if text:
            return text[:300]
    if isinstance(raw, dict):
        for key in ("message", "error", "detail"):
            value = raw.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()[:300]
            if isinstance(value, dict):
                nested = _safe_message(value, "")
                if nested:
                    return nested
    return fallback


def _extract_error(payload: object) -> tuple[str | None, str | None]:
    """从错误响应体中提取 (code, message)；兼容多种封装形状与纯文本 body。"""
    if not isinstance(payload, dict):
        return None, None
    code: str | None = None
    message: str | None = None
    for key in ("code", "error_code", "errorCode"):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            code = value.strip()
            break
    err = payload.get("error")
    if isinstance(err, dict):
        for key in ("code", "error_code", "errorCode", "type"):
            value = err.get(key)
            if isinstance(value, str) and value.strip():
                code = code or value.strip()
                break
        nested = _safe_message(err, "")
        if nested:
            message = nested
    elif isinstance(err, str) and err.strip() and code is None:
        code = err.strip()
    if message is None:
        message = _safe_message(payload, "") or None
    if code is None and message:
        # 纯文本 body 可能形如 "read_only: 动态只读" 或仅错误码本身
        head, sep, rest = message.partition(":")
        candidate = head.strip().lower()
        if sep and candidate.replace("_", "").isalnum() and len(candidate) <= 32:
            code = candidate
            message = rest.strip() or None
        elif (
            message.strip().lower().replace("_", "").isalpha()
            and len(message.strip()) <= 32
        ):
            code = message.strip().lower()
            message = None
    return code, message


def _unwrap(payload: object) -> object:
    """兼容 `{ok:true,data:...}` 封套与直接返回的数据体。"""
    if isinstance(payload, dict):
        if (
            "data" in payload
            and ("ok" in payload or "success" in payload)
            and (payload.get("ok") is True or payload.get("success") is True)
        ):
            return payload.get("data")
        if payload.get("ok") is False or payload.get("success") is False:
            code, message = _extract_error(payload)
            raise FeedClientError(
                code or "internal", message or "AstrLink 返回了失败结果"
            )
    return payload


def _is_read_only(code: str | None, detail: str) -> bool:
    normalized = (code or "").lower().replace("-", "_")
    if normalized in ("read_only", "readonly"):
        return True
    lowered = (detail or "").lower()
    return "read_only" in lowered or "只读" in (detail or "")


def _format_http_error(status: int, payload: object, token: str) -> FeedClientError:
    code, message = _extract_error(payload)
    detail = _redact(message or "", token)
    normalized = (code or "").lower()

    if status == 401 or normalized == "unauthorized":
        return FeedClientError(
            "unauthorized",
            "实例令牌无效或已失效（401），请在 AstrLink 设置 → 动态流中重新复制该实例的实例令牌并更新插件配置",
            status,
        )
    if _is_read_only(code, detail):
        return FeedClientError(
            "read_only",
            "QQ 空间来源的动态为只读内容，不支持点赞、评论、编辑或删除",
            status,
        )
    if status == 403 or normalized == "forbidden":
        text = detail or "没有权限执行该操作（只能修改或删除本实例自己发布的本地动态）"
        return FeedClientError("forbidden", text, status)
    if status == 404 or normalized == "not_found":
        text = detail or "目标动态或评论不存在，可能已被删除"
        return FeedClientError("not_found", text, status)
    if status == 409 or normalized == "conflict":
        text = detail or "操作冲突，请刷新后重试"
        return FeedClientError("conflict", text, status)
    if status in (400, 422) or normalized == "validation":
        text = detail or f"请求参数不合法（HTTP {status}）"
        return FeedClientError("validation", text, status)
    if status == 503 or normalized in ("network", "legacy_unavailable"):
        text = detail or "AstrLink 本地服务暂时不可用，请稍后重试"
        return FeedClientError("network", text, status)
    if normalized == "legacy_auth_failed":
        text = detail or "外部来源凭据无效，请在 AstrLink 设置 → 动态流中重新配置"
        return FeedClientError("legacy_auth_failed", text, status)
    if status >= 500:
        text = detail or f"AstrLink 本地服务内部错误（HTTP {status}），请稍后重试"
        return FeedClientError("internal", text, status)
    text = detail or f"AstrLink 请求失败（HTTP {status}）"
    return FeedClientError(normalized or "internal", text, status)


def validate_image_urls(image_urls: object) -> list[str]:
    """校验 image_urls 参数：最多 9 张、仅 http/https。"""
    if image_urls is None:
        return []
    if isinstance(image_urls, str):
        urls = [image_urls.strip()] if image_urls.strip() else []
    elif isinstance(image_urls, (list, tuple)):
        urls = []
        for item in image_urls:
            if not isinstance(item, str) or not item.strip():
                raise FeedClientError(
                    "validation", "image_urls 只能包含非空的 http/https 图片地址"
                )
            urls.append(item.strip())
    else:
        raise FeedClientError("validation", "image_urls 必须是图片地址列表")
    if len(urls) > MAX_IMAGE_COUNT:
        raise FeedClientError("validation", f"一次最多发布 {MAX_IMAGE_COUNT} 张图片")
    for url in urls:
        _check_image_url_host(url)
    return urls


def _sniff_image_mime(data: bytes, _header_mime: str = "") -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[4:8] == b"ftyp" and data[8:12] in (b"avif", b"avis"):
        return "image/avif"
    if data[:2] == b"BM":
        return "image/bmp"
    raise FeedClientError("validation", "下载到的内容不是受支持的图片格式")


class AstrLinkClient:
    """AstrLink 本地服务客户端；所有请求只发往配置的 astrlink_base_url。"""

    def __init__(
        self, config: PluginConfig, session: aiohttp.ClientSession | None = None
    ):
        self.config = config
        self._session = session
        self._owns_session = session is None

    async def _get_session(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            timeout = aiohttp.ClientTimeout(total=self.config.request_timeout_sec)
            self._session = aiohttp.ClientSession(timeout=timeout)
            self._owns_session = True
        return self._session

    async def close(self) -> None:
        if (
            self._owns_session
            and self._session is not None
            and not self._session.closed
        ):
            await self._session.close()
        self._session = None

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.config.instance_token}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    async def request(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        auth: bool = True,
    ) -> Any:
        """向 AstrLink 发送请求，返回解包后的 JSON；失败统一抛 FeedClientError。"""
        url = f"{self.config.astrlink_base_url}{path}"
        params = {}
        if query:
            for key, value in query.items():
                if value is None:
                    continue
                if isinstance(value, bool):
                    params[key] = "true" if value else "false"
                else:
                    params[key] = str(value)

        session = await self._get_session()
        headers = self._headers() if auth else {"Accept": "application/json"}
        try:
            async with session.request(
                method,
                url,
                params=params or None,
                json=json_body,
                headers=headers,
                allow_redirects=False,
            ) as response:
                if response.status in (301, 302, 303, 307, 308):
                    raise FeedClientError(
                        "network", "AstrLink 返回了重定向，已按安全策略拒绝跟随"
                    )
                raw = await response.content.read(MAX_API_BODY_BYTES + 1)
                if len(raw) > MAX_API_BODY_BYTES:
                    raise FeedClientError("internal", "AstrLink 响应体过大，已中止读取")
                payload: object = None
                if raw:
                    try:
                        payload = json.loads(raw.decode("utf-8"))
                    except Exception:  # noqa: BLE001 - 非 JSON body 按纯文本消息处理
                        text = raw.decode("utf-8", errors="replace").strip()
                        payload = {"message": text} if text else None
                if response.status >= 400:
                    raise _format_http_error(
                        response.status, payload, self.config.instance_token
                    )
                try:
                    return _unwrap(payload)
                except FeedClientError as exc:
                    exc.message = _redact(exc.message, self.config.instance_token)
                    raise
        except FeedClientError:
            raise
        except aiohttp.ClientResponseError as exc:
            raise FeedClientError(
                "network", f"AstrLink 响应异常（HTTP {exc.status}），请稍后重试"
            ) from exc
        except (TimeoutError, aiohttp.ServerTimeoutError) as exc:
            raise FeedClientError(
                "network",
                f"请求 AstrLink 本地服务超时（{self.config.request_timeout_sec} 秒），请确认服务已启动且地址正确",
            ) from exc
        except aiohttp.ClientError as exc:
            raise FeedClientError(
                "network",
                "无法连接 AstrLink 本地服务，请确认 AstrLink 正在运行且 astrlink_base_url 配置正确",
            ) from exc
        except OSError as exc:
            raise FeedClientError(
                "network",
                "无法连接 AstrLink 本地服务，请确认 AstrLink 正在运行且 astrlink_base_url 配置正确",
            ) from exc

    # --- 端点封装 ---

    async def health(self) -> dict[str, Any]:
        data = await self.request("GET", "/v1/health", auth=False)
        return data if isinstance(data, dict) else {}

    async def heartbeat(self, plugin_version: str) -> dict[str, Any]:
        # 同时携带 camelCase 与 snake_case 字段，兼容后端 DTO 命名约定
        body = {"pluginVersion": plugin_version, "plugin_version": plugin_version}
        data = await self.request("POST", "/v1/plugin/heartbeat", json_body=body)
        return data if isinstance(data, dict) else {}

    async def get_status(self) -> dict[str, Any]:
        data = await self.request("GET", "/v1/status")
        return data if isinstance(data, dict) else {}

    async def list_feed(
        self,
        *,
        view: str,
        actor_kind: str | None = None,
        actor_id: str | None = None,
        origin: str | None = None,
        cursor: str | None = None,
        limit: int | None = None,
    ) -> FeedListPage:
        query: dict[str, Any] = {
            "view": view,
            "origin": origin,
            "cursor": cursor,
            "limit": limit,
        }
        if actor_kind is not None:
            # 同时携带 camelCase 与 snake_case 别名，兼容后端 DTO 字段命名约定
            query["actorKind"] = actor_kind
            query["actor_kind"] = actor_kind
        if actor_id is not None:
            query["actorId"] = actor_id
            query["actor_id"] = actor_id
        data = await self.request("GET", "/v1/feed", query=query)
        return _parse_page(data)

    async def get_post(self, post_id: str) -> dict[str, Any]:
        data = await self.request("GET", f"/v1/feed/{quote(post_id, safe='')}")
        if not isinstance(data, dict):
            raise FeedClientError("internal", "AstrLink 返回的动态详情格式不正确")
        return data

    async def publish_post(
        self, content: str, media: list[dict[str, str]] | None = None
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"content": content}
        if media:
            body["media"] = media
        data = await self.request("POST", "/v1/feed", json_body=body)
        if not isinstance(data, dict):
            raise FeedClientError("internal", "AstrLink 返回的发布结果格式不正确")
        return data

    async def edit_post(
        self, post_id: str, content: str, media: list[dict[str, str]] | None = None
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"content": content}
        if media is not None:
            body["media"] = media
        data = await self.request(
            "PATCH", f"/v1/feed/{quote(post_id, safe='')}", json_body=body
        )
        if not isinstance(data, dict):
            raise FeedClientError("internal", "AstrLink 返回的编辑结果格式不正确")
        return data

    async def delete_post(self, post_id: str) -> None:
        await self.request("DELETE", f"/v1/feed/{quote(post_id, safe='')}")

    async def like_post(self, post_id: str) -> None:
        await self.request("POST", f"/v1/feed/{quote(post_id, safe='')}/like")

    async def unlike_post(self, post_id: str) -> None:
        await self.request("DELETE", f"/v1/feed/{quote(post_id, safe='')}/like")

    async def create_comment(
        self, post_id: str, content: str, parent_id: str | None = None
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"content": content}
        if parent_id:
            body["parentId"] = parent_id
        data = await self.request(
            "POST", f"/v1/feed/{quote(post_id, safe='')}/comments", json_body=body
        )
        if not isinstance(data, dict):
            raise FeedClientError("internal", "AstrLink 返回的评论结果格式不正确")
        return data

    async def delete_comment(self, comment_id: str) -> None:
        await self.request("DELETE", f"/v1/comments/{quote(comment_id, safe='')}")

    async def get_media(self, media_id: str) -> tuple[bytes, str]:
        """读取媒体字节与 MIME 类型（用于详情/图片展示）。"""
        url = f"{self.config.astrlink_base_url}/v1/media/{quote(media_id, safe='')}"
        session = await self._get_session()
        headers = {"Authorization": f"Bearer {self.config.instance_token}"}
        try:
            async with session.get(
                url, headers=headers, allow_redirects=False
            ) as response:
                raw = await response.content.read(MAX_IMAGE_BYTES + 1)
                if response.status >= 400:
                    raise FeedClientError(
                        "not_found" if response.status == 404 else "internal",
                        "媒体文件不可用"
                        if response.status == 404
                        else f"读取媒体失败（HTTP {response.status}）",
                        response.status,
                    )
                if len(raw) > MAX_IMAGE_BYTES:
                    raise FeedClientError("validation", "媒体文件超过 2MB 上限")
                mime = (
                    (response.headers.get("Content-Type") or "image/png")
                    .split(";")[0]
                    .strip()
                )
                return raw, mime
        except FeedClientError:
            raise
        except (TimeoutError, aiohttp.ClientError, OSError) as exc:
            raise FeedClientError(
                "network", "读取 AstrLink 媒体文件失败，请确认本地服务正在运行"
            ) from exc

    async def download_image_as_data_url(self, url: str) -> str:
        """下载单张 http/https 图片并转为 data URL；不落盘、不超 2MB。"""
        await _ensure_public_image_url(url)
        timeout = aiohttp.ClientTimeout(total=max(self.config.request_timeout_sec, 10))
        session = await self._get_session()
        current = url
        try:
            for _ in range(REDIRECT_LIMIT + 1):
                async with session.get(
                    current,
                    timeout=timeout,
                    allow_redirects=False,
                    headers={"Accept": "image/*"},
                ) as response:
                    if response.status in (301, 302, 303, 307, 308):
                        location = response.headers.get("Location")
                        if not location:
                            raise FeedClientError(
                                "validation", "图片地址返回了无效重定向"
                            )
                        next_url = urljoin(current, location)
                        await _ensure_public_image_url(next_url)
                        current = str(next_url)
                        continue
                    if response.status >= 400:
                        raise FeedClientError(
                            "validation",
                            f"下载图片失败（HTTP {response.status}）",
                            response.status,
                        )
                    header_mime = (
                        (response.headers.get("Content-Type") or "")
                        .split(";")[0]
                        .strip()
                        .lower()
                    )
                    declared = response.headers.get("Content-Length")
                    if (
                        declared
                        and declared.isdigit()
                        and int(declared) > MAX_IMAGE_BYTES
                    ):
                        raise FeedClientError("validation", "单张图片超过 2MB 上限")
                    chunks: list[bytes] = []
                    total = 0
                    async for chunk in response.content.iter_chunked(64 * 1024):
                        total += len(chunk)
                        if total > MAX_IMAGE_BYTES:
                            raise FeedClientError("validation", "单张图片超过 2MB 上限")
                        chunks.append(chunk)
                    data = b"".join(chunks)
                    if not data:
                        raise FeedClientError("validation", "下载到的图片为空")
                    mime = _sniff_image_mime(data, header_mime)
                    encoded = base64.b64encode(data).decode("ascii")
                    return f"data:{mime};base64,{encoded}"
            raise FeedClientError("validation", "图片地址重定向次数过多")
        except FeedClientError:
            raise
        except (TimeoutError, aiohttp.ClientError, OSError) as exc:
            raise FeedClientError(
                "validation", "下载图片失败，请检查图片地址是否可访问"
            ) from exc


def _parse_page(data: object) -> FeedListPage:
    if not isinstance(data, dict):
        raise FeedClientError("internal", "AstrLink 返回的动态列表格式不正确")
    items = data.get("items")
    if not isinstance(items, list):
        items = []
    items = [item for item in items if isinstance(item, dict)]
    next_cursor = data.get("nextCursor", data.get("next_cursor"))
    if not isinstance(next_cursor, str) or not next_cursor:
        next_cursor = None
    has_more = bool(data.get("hasMore", data.get("has_more", next_cursor is not None)))
    return FeedListPage(items=items, next_cursor=next_cursor, has_more=has_more)
