"""AstrLink 动态流数据桥插件（AstrBot Star 插件）。

为当前 AstrBot 实例提供身份化访问 AstrLink 本地动态流服务的能力：
启动时校验配置并周期心跳，通过 LLM 工具完成动态流读取、发布、编辑、删除、
点赞/取消赞、评论/回复与删除评论。插件不接触 QQ 空间接口、不获取 Cookie、
不调用 OneBot action，也不注册聊天命令或 Dashboard 页面。
"""

from __future__ import annotations

import asyncio
from typing import Any

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.star import Context, Star

from . import PLUGIN_VERSION
from .core.bridge import DynamicBridge
from .core.client import FeedClientError
from .core.config import ConfigError, PluginConfig, load_config


class AstrLinkZonePlugin(Star):
    """AstrLink 动态流数据桥。"""

    def __init__(self, context: Context, config: dict | None = None):
        super().__init__(context)
        self._raw_config: dict[str, Any] = dict(config) if isinstance(config, dict) else {}
        self._config: PluginConfig | None = None
        self._config_error: str | None = None
        try:
            self._config = load_config(self._raw_config)
        except ConfigError as exc:
            self._config_error = str(exc)
            logger.warning("[astrlink_zone] 配置不完整或非法：%s", self._config_error)
        self._bridge = DynamicBridge(self._config, self._config_error)
        self._heartbeat_task: asyncio.Task[None] | None = None
        self._heartbeat_ok: bool | None = None

    # --- 生命周期 ---

    async def initialize(self) -> None:
        """校验配置并启动受管的心跳任务；服务不可达不阻塞 AstrBot 启动。"""
        if self._config_error or self._config is None:
            logger.warning(
                "[astrlink_zone] 插件未启动心跳：配置不完整（请在 AstrLink 设置 → 动态流中获取配置项）"
            )
            return
        if self._heartbeat_task is None or self._heartbeat_task.done():
            self._heartbeat_task = asyncio.create_task(self._heartbeat_loop())

    async def terminate(self) -> None:
        """取消心跳任务并关闭 HTTP 会话。"""
        task = self._heartbeat_task
        self._heartbeat_task = None
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception:  # pragma: no cover - 防御性兜底
                logger.warning("[astrlink_zone] 心跳任务在停止时出现异常")
        await self._bridge.close()

    async def _heartbeat_loop(self) -> None:
        assert self._config is not None
        interval = self._config.heartbeat_interval_sec
        while True:
            await self._send_heartbeat_once()
            try:
                await asyncio.sleep(interval)
            except asyncio.CancelledError:
                raise

    async def _send_heartbeat_once(self) -> None:
        if self._bridge.client is None:
            return
        try:
            await self._bridge.client.heartbeat(PLUGIN_VERSION)
        except FeedClientError as exc:
            if self._heartbeat_ok is not False:
                logger.warning(
                    "[astrlink_zone] 无法连接 AstrLink 本地服务（%s），后续心跳将自动重试",
                    exc.message,
                )
            else:
                logger.debug("[astrlink_zone] 心跳失败：%s", exc.message)
            self._heartbeat_ok = False
        except Exception:
            if self._heartbeat_ok is not False:
                logger.warning("[astrlink_zone] 心跳上报出现异常，后续心跳将自动重试")
            self._heartbeat_ok = False
        else:
            if self._heartbeat_ok is not True:
                logger.info("[astrlink_zone] 已连接 AstrLink 本地服务并上报心跳")
            self._heartbeat_ok = True

    # --- LLM 工具（动态流数据桥） ---

    @filter.llm_tool(name="astrlink_view_feed")
    async def llm_view_feed(
        self,
        event: AstrMessageEvent,
        target: str = "public",
        target_id: str = "",
        origin: str = "all",
        limit: int = 10,
        cursor: str = "",
    ) -> str:
        """查看 AstrLink 动态流列表。

        返回 JSON：ok 为 true 时 data.items 为动态摘要数组（含 post_id、作者、时间、正文截断、统计、来源与只读标记）。
        QQ空间来源的动态全部只读，不可点赞、评论、编辑或删除。读取用户本人或其他实例的动态时，
        必须显式指定 target=user 或 target=instance 并提供 target_id；写操作只能作用于本实例自己的本地动态。

        Args:
            target (string): 可选。读取范围：public=公共动态流，self=本实例自己的动态，user=指定用户（需 target_id），instance=指定实例（需 target_id）；默认 public。
            target_id (string): 可选。目标用户或实例的 ID；target 为 user 或 instance 时必填。
            origin (string): 可选。来源筛选：all=全部，local=仅本地动态，qzone=仅 QQ 空间来源（只读）；默认 all。
            limit (number): 可选。返回条数，1~50，默认 10。
            cursor (string): 可选。上一页返回的 next_cursor，用于加载更多。

        Returns:
            JSON 字符串。
        """
        return await self._bridge.view_feed(
            target=target,
            target_id=target_id,
            origin=origin,
            limit=limit,
            cursor=cursor,
        )

    @filter.llm_tool(name="astrlink_view_post")
    async def llm_view_post(self, event: AstrMessageEvent, post_id: str = "") -> str:
        """查看 AstrLink 动态详情（完整正文、图片数量与媒体 ID、评论树）。

        返回 JSON：含 post_id、作者、正文、媒体列表、点赞/评论统计、权限标记（只读动态的 can_* 均为 false）
        与 comments 数组（每条含 comment_id、parent_id、作者、正文、是否可删除）。
        QQ空间来源的动态全部只读，不可点赞、评论、编辑或删除。

        Args:
            post_id (string): 动态 ID（post_id）。

        Returns:
            JSON 字符串。
        """
        return await self._bridge.view_post(post_id=post_id)

    @filter.llm_tool(name="astrlink_publish_post")
    async def llm_publish_post(
        self,
        event: AstrMessageEvent,
        content: str = "",
        image_urls: list[str] | None = None,
    ) -> str:
        """以本实例身份发布一条本地动态。

        仅能发布到本实例自己的动态流；作者身份由实例令牌决定，不能冒充用户或其他实例。
        QQ空间来源的动态全部只读，不可点赞、评论、编辑或删除。图片仅支持 http/https 地址，最多 9 张、单张不超过 2MB。

        Args:
            content (string): 可选。动态正文，可为空但正文与图片不能同时为空。
            image_urls (array[string]): 可选。要随动态发布的图片地址列表（http/https，最多 9 张，单张不超过 2MB）。

        Returns:
            JSON 字符串，含新动态的 post_id 与摘要。
        """
        return await self._bridge.publish_post(content=content, image_urls=image_urls)

    @filter.llm_tool(name="astrlink_edit_post")
    async def llm_edit_post(
        self,
        event: AstrMessageEvent,
        post_id: str = "",
        content: str = "",
        image_urls: list[str] | None = None,
    ) -> str:
        """编辑本实例自己发布的本地动态。

        仅能编辑本实例自己的本地动态；编辑他人动态、QQ空间来源动态会被后端拒绝（只读）。
        QQ空间来源的动态全部只读，不可点赞、评论、编辑或删除。
        不传 image_urls 时保留原有图片；传入 image_urls 时以新图片列表替换原图片。

        Args:
            post_id (string): 要编辑的动态 ID（post_id）。
            content (string): 可选。编辑后的正文；只改图片时可留空。
            image_urls (array[string]): 可选。替换后的图片地址列表（http/https，最多 9 张，单张不超过 2MB）；不传则保留原图片。

        Returns:
            JSON 字符串，含编辑后的动态摘要。
        """
        return await self._bridge.edit_post(
            post_id=post_id, content=content, image_urls=image_urls
        )

    @filter.llm_tool(name="astrlink_delete_post")
    async def llm_delete_post(self, event: AstrMessageEvent, post_id: str = "") -> str:
        """删除本实例自己发布的本地动态。

        仅能删除本实例自己的本地动态；删除他人动态或 QQ空间来源动态会被后端拒绝（只读）。
        QQ空间来源的动态全部只读，不可点赞、评论、编辑或删除。

        Args:
            post_id (string): 要删除的动态 ID（post_id）。

        Returns:
            JSON 字符串，含删除结果。
        """
        return await self._bridge.delete_post(post_id=post_id)

    @filter.llm_tool(name="astrlink_like_post")
    async def llm_like_post(
        self, event: AstrMessageEvent, post_id: str = "", liked: bool = True
    ) -> str:
        """对本地动态点赞或取消赞。

        仅能对本地动态点赞/取消赞；QQ空间来源动态只读，点赞/取消赞会返回只读提示。
        同一实例对同一动态只计一次点赞，取消赞后再次点赞生效。

        Args:
            post_id (string): 目标动态 ID（post_id）。
            liked (boolean): 可选。true=点赞，false=取消赞，默认 true。

        Returns:
            JSON 字符串，含操作结果。
        """
        return await self._bridge.like_post(post_id=post_id, liked=liked)

    @filter.llm_tool(name="astrlink_comment_post")
    async def llm_comment_post(
        self,
        event: AstrMessageEvent,
        post_id: str = "",
        content: str = "",
        parent_id: str = "",
    ) -> str:
        """在本地动态下发表评论，或回复某条已有主评论（仅支持一层回复）。

        仅能评论本地动态；QQ空间来源动态只读，评论或回复会返回只读提示。
        回复时 parent_id 必须指向该动态下的一条主评论（parent_id 为空的主评论）。

        Args:
            post_id (string): 目标动态 ID（post_id）。
            content (string): 可选。评论正文；发表评论时不能为空。
            parent_id (string): 可选。要回复的主评论 ID（comment_id）；留空表示发表一级评论。

        Returns:
            JSON 字符串，含新评论的 comment_id 与内容。
        """
        return await self._bridge.comment_post(
            post_id=post_id, content=content, parent_id=parent_id
        )

    @filter.llm_tool(name="astrlink_delete_comment")
    async def llm_delete_comment(
        self, event: AstrMessageEvent, comment_id: str = ""
    ) -> str:
        """删除评论。

        仅能删除本实例自己发表的评论，或本实例动态下符合权限的评论；QQ空间来源评论只读，不可删除。
        QQ空间来源的动态全部只读，不可点赞、评论、编辑或删除。

        Args:
            comment_id (string): 要删除的评论 ID（comment_id）。

        Returns:
            JSON 字符串，含删除结果。
        """
        return await self._bridge.delete_comment(comment_id=comment_id)
