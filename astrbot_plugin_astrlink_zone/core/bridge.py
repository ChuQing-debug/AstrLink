"""动态流数据桥业务层：把 LLM 工具参数转换为 AstrLink 本地服务调用与紧凑输出。"""

from __future__ import annotations

import json
from typing import Any

from .client import (
    AstrLinkClient,
    FeedClientError,
    validate_image_urls,
)
from .config import ConfigError, PluginConfig
from .format import summarize_page, summarize_post, summarize_post_detail

ALLOWED_TARGETS = ("public", "self", "user", "instance")
ALLOWED_ORIGINS = ("all", "local", "qzone")
DEFAULT_LIMIT = 10
MIN_LIMIT = 1
MAX_LIMIT = 50

TARGET_LABELS = {
    "public": "公共动态流",
    "self": "本实例动态",
    "user": "用户动态",
    "instance": "指定实例动态",
}


def _dumps(payload: dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def _error_payload(exc: FeedClientError) -> dict[str, Any]:
    return {"ok": False, "error": {"code": exc.code, "message": exc.message}}


def _config_error_payload(exc: ConfigError) -> dict[str, Any]:
    return {"ok": False, "error": {"code": "config", "message": str(exc)}}


def _coerce_limit(value: object) -> int:
    if value is None or value == "":
        return DEFAULT_LIMIT
    if isinstance(value, bool):
        raise FeedClientError("validation", "limit 必须是正整数")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return DEFAULT_LIMIT
        try:
            value = int(text)
        except ValueError as exc:
            raise FeedClientError("validation", "limit 必须是正整数") from exc
    if not isinstance(value, int) or value < MIN_LIMIT:
        raise FeedClientError("validation", "limit 必须是大于等于 1 的整数")
    return min(value, MAX_LIMIT)


def _require_text(value: object, field: str, *, max_len: int = 5000) -> str:
    if not isinstance(value, str):
        raise FeedClientError("validation", f"{field} 必须是字符串")
    text = value.strip()
    if not text:
        raise FeedClientError("validation", f"{field} 不能为空")
    if len(text) > max_len:
        raise FeedClientError("validation", f"{field} 超过 {max_len} 字符上限")
    return text


class DynamicBridge:
    """以当前实例身份访问 AstrLink 本地动态流。"""

    def __init__(self, config: PluginConfig | None, config_error: str | None = None):
        self.config = config
        self.config_error = config_error
        self.client: AstrLinkClient | None = (
            AstrLinkClient(config) if config is not None else None
        )
        # 服务端令牌解析出的当前实例 ID（target=self 以服务端身份为准，不信任手动配置）
        self._self_instance_id: str | None = None

    async def _resolve_self_instance_id(self, client: AstrLinkClient) -> str:
        if self._self_instance_id:
            return self._self_instance_id
        status = await client.get_status()
        raw = status.get("instanceId") or status.get("instance_id")
        instance_id = raw.strip() if isinstance(raw, str) else ""
        if not instance_id:
            raise FeedClientError(
                "internal", "AstrLink 未返回当前实例身份，无法读取本实例动态"
            )
        self._self_instance_id = instance_id
        return instance_id

    async def close(self) -> None:
        if self.client is not None:
            await self.client.close()

    def _require_client(self) -> AstrLinkClient:
        if self.config_error:
            raise ConfigError(self.config_error)
        if self.client is None or self.config is None:
            raise ConfigError("插件配置不可用，请检查 AstrLink 动态流插件配置")
        return self.client

    async def _run(self, handler) -> str:
        try:
            data = await handler()
            return _dumps({"ok": True, "data": data})
        except ConfigError as exc:
            return _dumps(_config_error_payload(exc))
        except FeedClientError as exc:
            return _dumps(_error_payload(exc))
        except Exception:  # noqa: BLE001 - 兜底：不把异常原文回显给 LLM，避免意外携带凭据或内部细节
            return _dumps(
                {
                    "ok": False,
                    "error": {
                        "code": "internal",
                        "message": "工具执行失败，请稍后重试或检查 AstrLink 本地服务状态",
                    },
                }
            )

    # --- 工具实现 ---

    async def view_feed(
        self,
        target: str = "public",
        target_id: str | None = None,
        origin: str = "all",
        limit: object = None,
        cursor: str | None = None,
    ) -> str:
        async def handler() -> dict[str, Any]:
            client = self._require_client()
            assert self.config is not None
            target_name = (target or "").strip().lower() or "public"
            if target_name not in ALLOWED_TARGETS:
                raise FeedClientError(
                    "validation", "target 只能是 public、self、user 或 instance"
                )
            origin_name = (origin or "all").strip().lower() or "all"
            if origin_name not in ALLOWED_ORIGINS:
                raise FeedClientError("validation", "origin 只能是 all、local 或 qzone")
            page_limit = _coerce_limit(limit)

            view = "public"
            actor_kind: str | None = None
            actor_id: str | None = None
            if target_name == "self":
                view, actor_kind, actor_id = (
                    "actor",
                    "instance",
                    await self._resolve_self_instance_id(client),
                )
            elif target_name in ("user", "instance"):
                actor_id = (target_id or "").strip()
                if not actor_id:
                    raise FeedClientError(
                        "validation",
                        f"读取 target={target_name} 时必须显式提供 target_id",
                    )
                view, actor_kind = "actor", target_name
            elif target_name == "public" and (target_id or "").strip():
                raise FeedClientError(
                    "validation", "读取公共动态流时不需要提供 target_id"
                )

            page = await client.list_feed(
                view=view,
                actor_kind=actor_kind,
                actor_id=actor_id,
                origin=origin_name,
                cursor=(cursor or "").strip() or None,
                limit=page_limit,
            )
            payload = {
                "target": target_name,
                "target_label": TARGET_LABELS[target_name],
                "target_id": actor_id,
                "origin": origin_name,
                "limit": page_limit,
                **summarize_page(
                    {
                        "items": page.items,
                        "hasMore": page.has_more,
                        "nextCursor": page.next_cursor,
                    }
                ),
            }
            return payload

        return await self._run(handler)

    async def view_post(self, post_id: str) -> str:
        async def handler() -> dict[str, Any]:
            client = self._require_client()
            pid = _require_text(post_id, "post_id")
            detail = await client.get_post(pid)
            return summarize_post_detail(detail)

        return await self._run(handler)

    async def _build_media(
        self, client: AstrLinkClient, image_urls: object
    ) -> list[dict[str, str]]:
        urls = validate_image_urls(image_urls)
        media: list[dict[str, str]] = []
        for url in urls:
            data_url = await client.download_image_as_data_url(url)
            media.append({"dataUrl": data_url})
        return media

    async def publish_post(self, content: str = "", image_urls: object = None) -> str:
        async def handler() -> dict[str, Any]:
            client = self._require_client()
            text = content.strip() if isinstance(content, str) else ""
            urls = validate_image_urls(image_urls)
            if not text and not urls:
                raise FeedClientError("validation", "动态正文与图片不能同时为空")
            if len(text) > 5000:
                raise FeedClientError("validation", "动态正文不能超过 5000 字符")
            media = await self._build_media(client, urls) if urls else []
            post = await client.publish_post(text, media or None)
            return {
                "published": True,
                "post": summarize_post(post),
            }

        return await self._run(handler)

    async def edit_post(
        self, post_id: str, content: str = "", image_urls: object = None
    ) -> str:
        async def handler() -> dict[str, Any]:
            client = self._require_client()
            pid = _require_text(post_id, "post_id")
            text = content.strip() if isinstance(content, str) else ""
            if not isinstance(content, str):
                raise FeedClientError("validation", "content 必须是字符串")
            if len(text) > 5000:
                raise FeedClientError("validation", "动态正文不能超过 5000 字符")
            raw_urls = image_urls
            if isinstance(raw_urls, str) and not raw_urls.strip():
                # 空字符串视为未提供，避免误清空原图片
                raw_urls = None
            urls = validate_image_urls(raw_urls) if raw_urls is not None else None
            if urls is not None:
                media: list[dict[str, str]] | None = (
                    await self._build_media(client, urls) if urls else []
                )
            else:
                media = None
            if not text and urls is not None and not urls:
                raise FeedClientError(
                    "validation", "编辑后的动态正文与图片不能同时为空"
                )
            post = await client.edit_post(pid, text, media)
            return {"edited": True, "post": summarize_post(post)}

        return await self._run(handler)

    async def delete_post(self, post_id: str) -> str:
        async def handler() -> dict[str, Any]:
            client = self._require_client()
            pid = _require_text(post_id, "post_id")
            await client.delete_post(pid)
            return {"deleted": True, "post_id": pid}

        return await self._run(handler)

    async def like_post(self, post_id: str, liked: bool = True) -> str:
        async def handler() -> dict[str, Any]:
            client = self._require_client()
            pid = _require_text(post_id, "post_id")
            if isinstance(liked, str):
                lowered = liked.strip().lower()
                if lowered in ("true", "1", "yes", "on"):
                    liked_value = True
                elif lowered in ("false", "0", "no", "off"):
                    liked_value = False
                else:
                    raise FeedClientError("validation", "liked 必须是布尔值")
            elif isinstance(liked, bool):
                liked_value = liked
            else:
                raise FeedClientError("validation", "liked 必须是布尔值")
            if liked_value:
                await client.like_post(pid)
            else:
                await client.unlike_post(pid)
            return {"post_id": pid, "liked": liked_value}

        return await self._run(handler)

    async def comment_post(
        self, post_id: str, content: str = "", parent_id: str | None = None
    ) -> str:
        async def handler() -> dict[str, Any]:
            client = self._require_client()
            pid = _require_text(post_id, "post_id")
            text = _require_text(content, "content", max_len=1000)
            parent = (parent_id or "").strip() or None
            comment = await client.create_comment(pid, text, parent)
            return {
                "post_id": pid,
                "comment": {
                    "comment_id": str(comment.get("id") or ""),
                    "parent_id": comment.get("parentId") or parent,
                    "content": text,
                    "created_at": comment.get("createdAt"),
                },
            }

        return await self._run(handler)

    async def delete_comment(self, comment_id: str) -> str:
        async def handler() -> dict[str, Any]:
            client = self._require_client()
            cid = _require_text(comment_id, "comment_id")
            await client.delete_comment(cid)
            return {"deleted": True, "comment_id": cid}

        return await self._run(handler)
