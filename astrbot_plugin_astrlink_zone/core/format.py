"""动态流数据的紧凑文本/JSON 格式化（供 LLM 推理，不含令牌与 base64 图片数据）。"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

MAX_CONTENT_PREVIEW = 200
MAX_DETAIL_CONTENT = 1200
MAX_COMMENT_PREVIEW = 300
MAX_COMMENTS = 100


def _as_int(value: object, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        try:
            return int(value)
        except ValueError:
            return default
    return default


def _as_bool(value: object, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    return default


def _as_str(value: object, default: str = "") -> str:
    return value.strip() if isinstance(value, str) else default


def _pick(data: dict[str, Any], *keys: str, default: object = None) -> object:
    """按候选键顺序取值（兼容 camelCase 与 snake_case 字段）。"""
    for key in keys:
        if key in data and data[key] is not None:
            return data[key]
    return default


def _truncate(text: str, limit: int) -> str:
    text = text or ""
    if len(text) <= limit:
        return text
    return text[:limit].rstrip() + "…（已截断）"


def _format_time(value: object) -> str:
    ts = _as_int(value, 0)
    if ts <= 0:
        return ""
    # 兼容毫秒时间戳
    if ts > 10_000_000_000:
        ts //= 1000
    try:
        return (
            datetime.fromtimestamp(ts, tz=UTC).astimezone().strftime("%Y-%m-%d %H:%M")
        )
    except (OverflowError, OSError, ValueError):
        return str(ts)


def _safe_author(author: object) -> dict[str, Any]:
    if not isinstance(author, dict):
        return {"kind": "unknown", "id": "", "nickname": "未知作者"}
    return {
        "kind": _as_str(author.get("kind"), "unknown"),
        "id": _as_str(author.get("id")),
        "nickname": _as_str(author.get("nickname"))
        or _as_str(author.get("id"))
        or "未知作者",
    }


def _safe_media(media: object) -> list[dict[str, Any]]:
    if not isinstance(media, list):
        return []
    result: list[dict[str, Any]] = []
    for item in media:
        if not isinstance(item, dict):
            continue
        entry: dict[str, Any] = {
            "id": _as_str(item.get("id")),
            "kind": _as_str(item.get("kind"), "image"),
        }
        if item.get("mime") is not None:
            entry["mime"] = _as_str(item.get("mime"))
        for key in ("width", "height", "size"):
            if item.get(key) is not None:
                entry[key] = _as_int(item.get(key))
        if entry["id"]:
            result.append(entry)
    return result


def _post_flags(post: dict[str, Any]) -> dict[str, Any]:
    origin = _as_str(post.get("origin"), "local")
    author = post.get("author") if isinstance(post.get("author"), dict) else {}
    read_only = origin == "qzone" or _as_str(author.get("kind")) == "qzone"
    return {
        "origin": origin,
        "read_only": read_only,
        "liked_by_me": _as_bool(_pick(post, "likedByMe", "liked_by_me")),
        "can_like": False
        if read_only
        else _as_bool(_pick(post, "canLike", "can_like")),
        "can_comment": False
        if read_only
        else _as_bool(_pick(post, "canComment", "can_comment")),
        "can_edit": False
        if read_only
        else _as_bool(_pick(post, "canEdit", "can_edit")),
        "can_delete": False
        if read_only
        else _as_bool(_pick(post, "canDelete", "can_delete")),
    }


def summarize_post(
    post: dict[str, Any], *, preview_limit: int = MAX_CONTENT_PREVIEW
) -> dict[str, Any]:
    """把 FeedPost 压缩为适合 LLM 读取的摘要字典。"""
    stats = post.get("stats") if isinstance(post.get("stats"), dict) else {}
    media = _safe_media(post.get("media"))
    summary: dict[str, Any] = {
        "post_id": _as_str(_pick(post, "id")),
        "origin": _as_str(post.get("origin"), "local"),
        "author": _safe_author(post.get("author")),
        "content": _truncate(_as_str(post.get("content")), preview_limit),
        "created_at": _format_time(_pick(post, "createdAt", "created_at")),
        "stats": {
            "likes": _as_int(stats.get("likes")),
            "comments": _as_int(stats.get("comments")),
        },
        "media_count": len(media),
        "media": media,
    }
    edited_at = _pick(post, "editedAt", "edited_at")
    if edited_at:
        summary["edited_at"] = _format_time(edited_at)
        summary["edited"] = True
    source_instance_id = _as_str(_pick(post, "sourceInstanceId", "source_instance_id"))
    if source_instance_id:
        summary["source_instance_id"] = source_instance_id
    summary.update(_post_flags(post))
    return summary


def summarize_comment(comment: dict[str, Any]) -> dict[str, Any]:
    return {
        "comment_id": _as_str(_pick(comment, "id")),
        "parent_id": _as_str(_pick(comment, "parentId", "parent_id")) or None,
        "author": _safe_author(comment.get("author")),
        "content": _truncate(_as_str(comment.get("content")), MAX_COMMENT_PREVIEW),
        "created_at": _format_time(_pick(comment, "createdAt", "created_at")),
        "origin": _as_str(comment.get("origin"), "local"),
        "can_delete": _as_bool(_pick(comment, "canDelete", "can_delete")),
    }


def summarize_post_detail(post: dict[str, Any]) -> dict[str, Any]:
    """把 FeedPostDetail 压缩为完整正文 + 评论树摘要。"""
    summary = summarize_post(post, preview_limit=MAX_DETAIL_CONTENT)
    raw_comments = post.get("comments")
    comments: list[dict[str, Any]] = []
    if isinstance(raw_comments, list):
        for item in raw_comments[:MAX_COMMENTS]:
            if isinstance(item, dict):
                comments.append(summarize_comment(item))
    summary["comments"] = comments
    summary["comment_total"] = (
        len(raw_comments) if isinstance(raw_comments, list) else len(comments)
    )
    return summary


def summarize_page(page: dict[str, Any]) -> dict[str, Any]:
    items = page.get("items") if isinstance(page.get("items"), list) else []
    return {
        "items": [summarize_post(item) for item in items if isinstance(item, dict)],
        "has_more": _as_bool(_pick(page, "hasMore", "has_more")),
        "next_cursor": _as_str(_pick(page, "nextCursor", "next_cursor")) or None,
    }
