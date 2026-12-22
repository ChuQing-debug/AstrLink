"""pytest 公共夹具：加载插件包（带 astrbot 桩）并提供 mock AstrLink 服务。"""

from __future__ import annotations

import importlib
import importlib.util
import logging
import sys
import types
from pathlib import Path

import pytest
import pytest_asyncio

PLUGIN_DIR = Path(__file__).resolve().parents[1]
PACKAGE_NAME = PLUGIN_DIR.name
INSTANCE_ID = "inst-test-001"
INSTANCE_TOKEN = "tok-super-secret-value-9f3a7c"


def _install_astrbot_stubs() -> None:
    """安装最小 astrbot 模块桩，避免测试依赖完整 AstrBot 运行时。"""
    if "astrbot" in sys.modules and getattr(sys.modules["astrbot"], "_is_stub", False):
        return

    astrbot = types.ModuleType("astrbot")
    astrbot._is_stub = True
    api = types.ModuleType("astrbot.api")
    api.logger = logging.getLogger("astrbot.test")
    api.AstrBotConfig = dict
    api_event = types.ModuleType("astrbot.api.event")

    class AstrMessageEvent:
        """最小事件桩。"""

    class _Filter:
        @staticmethod
        def llm_tool(name=None, **kwargs):
            def decorator(fn):
                fn._llm_tool_name = name or fn.__name__
                fn._llm_tool_kwargs = kwargs
                return fn

            return decorator

    api_event.AstrMessageEvent = AstrMessageEvent
    api_event.filter = _Filter

    api_star = types.ModuleType("astrbot.api.star")

    class Context:
        def __init__(self):
            self.sent = []

    class Star:
        def __init__(self, context, config=None):
            self.context = context
            self.logger = logging.getLogger("astrbot.test.plugin")

    api_star.Context = Context
    api_star.Star = Star

    sys.modules["astrbot"] = astrbot
    sys.modules["astrbot.api"] = api
    sys.modules["astrbot.api.event"] = api_event
    sys.modules["astrbot.api.star"] = api_star


def load_plugin_package():
    """把 astrbot_plugin_astrlink_zone 目录作为包加载（包名与 metadata.name 一致）。"""
    _install_astrbot_stubs()
    if PACKAGE_NAME in sys.modules:
        return sys.modules[PACKAGE_NAME]
    spec = importlib.util.spec_from_file_location(
        PACKAGE_NAME,
        PLUGIN_DIR / "__init__.py",
        submodule_search_locations=[str(PLUGIN_DIR)],
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[PACKAGE_NAME] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="session")
def plugin_modules():
    load_plugin_package()
    main = importlib.import_module(f"{PACKAGE_NAME}.main")
    bridge = importlib.import_module(f"{PACKAGE_NAME}.core.bridge")
    client = importlib.import_module(f"{PACKAGE_NAME}.core.client")
    config = importlib.import_module(f"{PACKAGE_NAME}.core.config")
    fmt = importlib.import_module(f"{PACKAGE_NAME}.core.format")
    return types.SimpleNamespace(
        main=main, bridge=bridge, client=client, config=config, fmt=fmt
    )


@pytest.fixture
def base_config():
    return {
        "astrlink_base_url": "http://127.0.0.1:18765",
        "instance_id": INSTANCE_ID,
        "instance_token": INSTANCE_TOKEN,
        "heartbeat_interval_sec": 60,
        "request_timeout_sec": 5,
    }


@pytest.fixture
def plugin_config(plugin_modules, base_config):
    return plugin_modules.config.load_config(base_config)


# ---------------------------------------------------------------------------
# mock AstrLink 服务
# ---------------------------------------------------------------------------


class MockAstrLinkState:
    """内存中的 AstrLink 动态流后端，用于集成测试。"""

    def __init__(self, instance_id: str = INSTANCE_ID, token: str = INSTANCE_TOKEN):
        self.instance_id = instance_id
        self.token = token
        self.requests: list[dict] = []
        self.heartbeats: list[dict] = []
        self.posts: dict[str, dict] = {}
        self.comments: dict[str, dict] = {}
        self.likes: set[tuple[str, str, str]] = set()
        self.next_id = 1
        self.server_error_mode: str | None = None
        self.redirect_target: str | None = None

    def new_id(self, prefix: str) -> str:
        value = f"{prefix}-{self.next_id}"
        self.next_id += 1
        return value

    def add_post(
        self,
        *,
        origin: str = "local",
        author_kind: str = "instance",
        author_id: str = INSTANCE_ID,
        content: str = "hello",
        created_at: int = 1700000000,
        source_instance_id: str | None = None,
        media: list | None = None,
        remote_ref: str | None = None,
    ) -> dict:
        post_id = self.new_id("post")
        post = {
            "id": post_id,
            "origin": origin,
            "author": {
                "kind": author_kind,
                "id": author_id,
                "nickname": "测试实例" if author_kind == "instance" else "测试用户",
            },
            "content": content,
            "media": media or [],
            "createdAt": created_at,
            "stats": {"likes": 0, "comments": 0},
            "likedByMe": False,
            "canEdit": origin == "local"
            and author_kind == "instance"
            and author_id == INSTANCE_ID,
            "canDelete": origin == "local"
            and author_kind == "instance"
            and author_id == INSTANCE_ID,
            "canLike": origin == "local",
            "canComment": origin == "local",
            "sourceInstanceId": source_instance_id
            or (INSTANCE_ID if author_kind == "instance" else None),
        }
        self.posts[post_id] = post
        return post

    def to_dto(
        self, post: dict, *, viewer_kind: str = "instance", viewer_id: str = INSTANCE_ID
    ) -> dict:
        origin = post["origin"]
        local = origin == "local"
        author = post["author"]
        liked = (post["id"], viewer_kind, viewer_id) in self.likes
        likes_count = sum(1 for (pid, _, _) in self.likes if pid == post["id"])
        comments_count = sum(
            1 for c in self.comments.values() if c["postId"] == post["id"]
        )
        is_author = (
            local and author["kind"] == viewer_kind and author["id"] == viewer_id
        )
        dto = dict(post)
        dto["stats"] = {"likes": likes_count, "comments": comments_count}
        dto["likedByMe"] = liked if local else False
        dto["canEdit"] = bool(local and is_author)
        dto["canDelete"] = bool(local and is_author)
        dto["canLike"] = bool(local)
        dto["canComment"] = bool(local)
        return dto


def create_app(state: MockAstrLinkState):
    from aiohttp import web

    def auth(request: web.Request) -> str | None:
        header = request.headers.get("Authorization", "")
        if header == f"Bearer {state.token}":
            return state.instance_id
        if request.headers.get("X-Instance-Token") == state.token:
            return state.instance_id
        return None

    def unauthorized() -> web.Response:
        return web.json_response(
            {"ok": False, "code": "unauthorized", "message": "invalid token"},
            status=401,
        )

    def record(request: web.Request, body=None) -> None:
        state.requests.append(
            {
                "method": request.method,
                "path": request.path,
                "query": dict(request.query),
                "headers": dict(request.headers),
                "body": body,
            }
        )

    async def health(request: web.Request):
        return web.json_response(
            {"ok": True, "data": {"version": "0.1.0", "port": request.url.port}}
        )

    async def heartbeat(request: web.Request):
        if not auth(request):
            return unauthorized()
        body = await request.json()
        record(request, body)
        state.heartbeats.append(body)
        return web.json_response(
            {
                "instanceId": state.instance_id,
                "service": {"running": True},
                "ok": True,
            }
        )

    async def status(request: web.Request):
        if not auth(request):
            return unauthorized()
        record(request)
        return web.json_response(
            {"instanceId": state.instance_id, "service": {"running": True}}
        )

    async def feed_list(request: web.Request):
        viewer_id = auth(request)
        if not viewer_id:
            return unauthorized()
        record(request)
        view = request.query.get("view", "public")
        actor_kind = request.query.get("actorKind") or request.query.get("actor_kind")
        actor_id = request.query.get("actorId") or request.query.get("actor_id")
        origin = request.query.get("origin", "all")
        limit = int(request.query.get("limit", "10"))
        items = []
        for post in state.posts.values():
            if view == "actor":
                if (
                    post["author"]["kind"] != actor_kind
                    or post["author"]["id"] != actor_id
                ):
                    continue
                if origin == "local" and post["origin"] != "local":
                    continue
                if origin == "qzone" and post["origin"] != "qzone":
                    continue
            else:
                if origin == "local" and post["origin"] != "local":
                    continue
                if origin == "qzone" and post["origin"] != "qzone":
                    continue
            items.append(state.to_dto(post, viewer_id=viewer_id))
        items.sort(key=lambda p: p["createdAt"], reverse=True)
        cursor = request.query.get("cursor")
        start = int(cursor.split(":")[-1]) if cursor else 0
        page = items[start : start + limit]
        has_more = start + limit < len(items)
        next_cursor = f"idx:{start + limit}" if has_more else None
        return web.json_response(
            {"items": page, "nextCursor": next_cursor, "hasMore": has_more}
        )

    async def feed_get(request: web.Request):
        viewer_id = auth(request)
        if not viewer_id:
            return unauthorized()
        record(request)
        post = state.posts.get(request.match_info["post_id"])
        if not post:
            return web.json_response(
                {"code": "not_found", "message": "动态不存在"}, status=404
            )
        dto = state.to_dto(post, viewer_id=viewer_id)
        dto["comments"] = [
            {
                **c,
                "canDelete": c["author"]["id"] == viewer_id
                or post["author"]["id"] == viewer_id,
            }
            for c in state.comments.values()
            if c["postId"] == post["id"]
        ]
        return web.json_response(dto)

    async def feed_create(request: web.Request):
        viewer_id = auth(request)
        if not viewer_id:
            return unauthorized()
        body = await request.json()
        record(request, body)
        post = state.add_post(
            origin="local",
            author_kind="instance",
            author_id=viewer_id,
            content=body.get("content", ""),
            media=[
                {"id": state.new_id("media"), "kind": "image", "mime": "image/png"}
                for _ in body.get("media", [])
            ],
        )
        return web.json_response(state.to_dto(post), status=201)

    async def feed_edit(request: web.Request):
        viewer_id = auth(request)
        if not viewer_id:
            return unauthorized()
        body = await request.json()
        record(request, body)
        post = state.posts.get(request.match_info["post_id"])
        if not post:
            return web.json_response(
                {"code": "not_found", "message": "动态不存在"}, status=404
            )
        if post["origin"] == "qzone":
            return web.json_response(
                {"code": "read_only", "message": "QQ 空间来源动态只读"}, status=403
            )
        if post["author"]["kind"] != "instance" or post["author"]["id"] != viewer_id:
            return web.json_response(
                {"code": "forbidden", "message": "只能编辑自己的动态"}, status=403
            )
        post["content"] = body.get("content", post["content"])
        post["editedAt"] = 1700000100
        return web.json_response(state.to_dto(post, viewer_id=viewer_id))

    async def feed_delete(request: web.Request):
        viewer_id = auth(request)
        if not viewer_id:
            return unauthorized()
        record(request)
        post = state.posts.get(request.match_info["post_id"])
        if not post:
            return web.json_response(
                {"code": "not_found", "message": "动态不存在"}, status=404
            )
        if post["origin"] == "qzone":
            return web.json_response(
                {"code": "read_only", "message": "只读"}, status=403
            )
        if post["author"]["kind"] != "instance" or post["author"]["id"] != viewer_id:
            return web.json_response(
                {"code": "forbidden", "message": "只能删除自己的动态"}, status=403
            )
        state.posts.pop(post["id"], None)
        return web.json_response({"ok": True})

    async def like(request: web.Request):
        viewer_id = auth(request)
        if not viewer_id:
            return unauthorized()
        record(request)
        post = state.posts.get(request.match_info["post_id"])
        if not post:
            return web.json_response(
                {"code": "not_found", "message": "动态不存在"}, status=404
            )
        if post["origin"] == "qzone":
            return web.json_response(
                {"code": "read_only", "message": "只读"}, status=403
            )
        state.likes.add((post["id"], "instance", viewer_id))
        return web.json_response({"ok": True})

    async def unlike(request: web.Request):
        viewer_id = auth(request)
        if not viewer_id:
            return unauthorized()
        record(request)
        post = state.posts.get(request.match_info["post_id"])
        if not post:
            return web.json_response(
                {"code": "not_found", "message": "动态不存在"}, status=404
            )
        if post["origin"] == "qzone":
            return web.json_response(
                {"code": "read_only", "message": "只读"}, status=403
            )
        state.likes.discard((post["id"], "instance", viewer_id))
        return web.json_response({"ok": True})

    async def comment_create(request: web.Request):
        viewer_id = auth(request)
        if not viewer_id:
            return unauthorized()
        body = await request.json()
        record(request, body)
        post = state.posts.get(request.match_info["post_id"])
        if not post:
            return web.json_response(
                {"code": "not_found", "message": "动态不存在"}, status=404
            )
        if post["origin"] == "qzone":
            return web.json_response(
                {"code": "read_only", "message": "只读"}, status=403
            )
        if not body.get("content"):
            return web.json_response(
                {"code": "validation", "message": "评论内容不能为空"}, status=400
            )
        cid = state.new_id("comment")
        comment = {
            "id": cid,
            "postId": post["id"],
            "parentId": body.get("parentId"),
            "origin": "local",
            "author": {"kind": "instance", "id": viewer_id, "nickname": "测试实例"},
            "content": body["content"],
            "createdAt": 1700000200,
        }
        state.comments[cid] = comment
        return web.json_response(comment, status=201)

    async def comment_delete(request: web.Request):
        viewer_id = auth(request)
        if not viewer_id:
            return unauthorized()
        record(request)
        cid = request.match_info["comment_id"]
        comment = state.comments.get(cid)
        if not comment:
            return web.json_response(
                {"code": "not_found", "message": "评论不存在"}, status=404
            )
        post = state.posts.get(comment["postId"])
        if comment["origin"] == "qzone":
            return web.json_response(
                {"code": "read_only", "message": "只读"}, status=403
            )
        if comment["author"]["id"] != viewer_id and (
            not post or post["author"]["id"] != viewer_id
        ):
            return web.json_response(
                {"code": "forbidden", "message": "无权删除该评论"}, status=403
            )
        state.comments.pop(cid, None)
        return web.json_response({"ok": True})

    async def media_get(request: web.Request):
        if not auth(request):
            return unauthorized()
        record(request)
        if request.match_info["media_id"] == "missing":
            return web.Response(status=404)
        return web.Response(body=b"\x89PNG\r\n\x1a\nfake-png", content_type="image/png")

    async def image_png(request: web.Request):
        return web.Response(
            body=b"\x89PNG\r\n\x1a\nfake-png-bytes", content_type="image/png"
        )

    async def image_big(request: web.Request):
        return web.Response(
            body=b"x" * (2 * 1024 * 1024 + 10), content_type="image/png"
        )

    async def image_redirect(request: web.Request):
        raise web.HTTPFound("/images/png")

    async def image_error(request: web.Request):
        return web.Response(status=500)

    async def legacy_status(request: web.Request):
        return web.json_response(
            {"ok": False, "code": "unauthorized", "message": "token 123456 无效"},
            status=401,
        )

    async def plain_read_only(request: web.Request):
        return web.Response(
            status=403, text="read_only: 该动态只读", content_type="text/plain"
        )

    async def plain_code_only(request: web.Request):
        return web.Response(status=403, text="read_only", content_type="text/plain")

    async def plain_text_forbidden(request: web.Request):
        return web.Response(status=403, text="无权操作", content_type="text/plain")

    async def nested_error(request: web.Request):
        return web.json_response(
            {"ok": False, "error": {"code": "read_only", "message": "只读"}}, status=403
        )

    async def error_500(request: web.Request):
        return web.Response(status=500, text="boom", content_type="text/plain")

    async def redirect_api(request: web.Request):
        raise web.HTTPFound("/v1/health")

    app = web.Application()
    app.router.add_get("/v1/health", health)
    app.router.add_post("/v1/plugin/heartbeat", heartbeat)
    app.router.add_get("/v1/status", status)
    app.router.add_get("/v1/feed", feed_list)
    app.router.add_post("/v1/feed", feed_create)
    app.router.add_get("/v1/feed/{post_id}", feed_get)
    app.router.add_patch("/v1/feed/{post_id}", feed_edit)
    app.router.add_delete("/v1/feed/{post_id}", feed_delete)
    app.router.add_post("/v1/feed/{post_id}/like", like)
    app.router.add_delete("/v1/feed/{post_id}/like", unlike)
    app.router.add_post("/v1/feed/{post_id}/comments", comment_create)
    app.router.add_delete("/v1/comments/{comment_id}", comment_delete)
    app.router.add_get("/v1/media/{media_id}", media_get)
    app.router.add_get("/images/png", image_png)
    app.router.add_get("/images/big", image_big)
    app.router.add_get("/images/redirect", image_redirect)
    app.router.add_get("/images/error", image_error)
    app.router.add_get("/legacy/status", legacy_status)
    app.router.add_get("/plain/read-only", plain_read_only)
    app.router.add_get("/plain/code-only", plain_code_only)
    app.router.add_get("/plain/forbidden", plain_text_forbidden)
    app.router.add_get("/nested/error", nested_error)
    app.router.add_get("/error/500", error_500)
    app.router.add_get("/redirect-api", redirect_api)
    return app


@pytest_asyncio.fixture
async def mock_server():
    from aiohttp import web

    state = MockAstrLinkState()
    app = create_app(state)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]  # type: ignore[union-attr]
    try:
        yield state, f"http://127.0.0.1:{port}", port
    finally:
        await runner.cleanup()
