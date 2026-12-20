/**
 * 事件/响应序列化单测：lifecycle/heartbeat/私聊消息事件构造与 wire 序列化、
 * notice 透传、serializeActionResponse echo 回填、okResponse/failResponse 形态。
 */
import { describe, expect, it } from 'vitest';

import {
  buildGroupMessageEvent,
  buildHeartbeatEvent,
  buildLifecycleConnectEvent,
  buildNoticeEvent,
  buildPrivateMessageEvent,
  failResponse,
  okResponse,
  serializeActionResponse,
  serializeEvent,
} from '@/services/onebot';
import { silentFallbackResponse } from '@/types';

describe('元事件构造与序列化', () => {
  it('lifecycle.connect：self_id 正确，wire 字段齐全', () => {
    const event = buildLifecycleConnectEvent('100001', 1700000000);
    expect(event).toEqual({
      postType: 'meta_event',
      metaEventType: 'lifecycle',
      subType: 'connect',
      selfId: '100001',
      time: 1700000000,
    });
    const wire = serializeEvent(event);
    expect(wire).toEqual({
      post_type: 'meta_event',
      meta_event_type: 'lifecycle',
      sub_type: 'connect',
      self_id: '100001',
      time: 1700000000,
    });
  });

  it('lifecycle.connect：time 缺省取当前 Unix 秒', () => {
    const before = Math.floor(Date.now() / 1000);
    const event = buildLifecycleConnectEvent('100001');
    const after = Math.floor(Date.now() / 1000);
    expect(event.time).toBeGreaterThanOrEqual(before);
    expect(event.time).toBeLessThanOrEqual(after);
  });

  it('heartbeat：interval 为毫秒协议字段，status 与 get_status 同口径（全 true）', () => {
    const event = buildHeartbeatEvent('100001', 15000, 1700000000);
    expect(event.postType).toBe('meta_event');
    expect(event.metaEventType).toBe('heartbeat');
    expect(event.interval).toBe(15000);
    expect(event.status).toEqual({
      online: true,
      good: true,
      app_initialized: true,
      app_enabled: true,
      plugins_good: true,
    });
    const wire = serializeEvent(event);
    expect(wire).toEqual({
      post_type: 'meta_event',
      meta_event_type: 'heartbeat',
      self_id: '100001',
      time: 1700000000,
      status: {
        online: true,
        good: true,
        app_initialized: true,
        app_enabled: true,
        plugins_good: true,
      },
      interval: 15000,
    });
  });
});

describe('消息事件构造与序列化', () => {
  it('私聊消息事件：wire 数组段 + raw_message + sender', () => {
    const event = buildPrivateMessageEvent({
      selfId: '100001',
      messageId: '1700000000001',
      userId: '10000',
      segments: [
        { type: 'text', data: { text: '你好' } },
        { type: 'face', data: { id: '1' } },
      ],
      sender: { userId: '10000', nickname: 'AstrBot' },
      time: 1700000000,
    });
    expect(event.postType).toBe('message');
    expect(event.messageType).toBe('private');
    expect(event.subType).toBe('friend'); // 缺省 friend
    const wire = serializeEvent(event);
    expect(wire).toEqual({
      post_type: 'message',
      message_type: 'private',
      sub_type: 'friend',
      user_id: '10000',
      time: 1700000000,
      self_id: '100001',
      message_id: '1700000000001',
      message: [
        { type: 'text', data: { text: '你好' } },
        { type: 'face', data: { id: '1' } },
      ],
      raw_message: '你好[CQ:face,id=1]',
      font: 0,
      sender: { user_id: '10000', nickname: 'AstrBot' },
    });
  });

  it('群聊消息事件：group_id/anonymous null/sub_type normal；sender.role 有值时输出', () => {
    const event = buildGroupMessageEvent({
      selfId: '100001',
      messageId: '1700000000002',
      groupId: '30001',
      userId: '20002',
      segments: [{ type: 'text', data: { text: '群消息' } }],
      sender: { userId: '20002', nickname: '成员A', card: '名片A', role: 'admin' },
      time: 1700000000,
    });
    expect(event.subType).toBe('normal');
    const wire = serializeEvent(event);
    expect(wire.message_type).toBe('group');
    expect(wire.group_id).toBe('30001');
    expect(wire.user_id).toBe('20002');
    expect(wire.anonymous).toBeNull();
    expect(wire.sub_type).toBe('normal');
    expect(wire.sender).toEqual({ user_id: '20002', nickname: '成员A', card: '名片A', role: 'admin' });
  });

  it('群聊消息事件：sender 无 role 时 wire 不输出 role 键', () => {
    const event = buildGroupMessageEvent({
      selfId: '100001',
      messageId: '1700000000003',
      groupId: '30001',
      userId: '20002',
      segments: [{ type: 'text', data: { text: '无角色' } }],
      sender: { userId: '20002', nickname: '成员A' },
      time: 1700000000,
    });
    const wire = serializeEvent(event);
    expect(wire.sender).toEqual({ user_id: '20002', nickname: '成员A' });
    expect((wire.sender as Record<string, unknown>).role).toBeUndefined();
  });

  it('私聊消息事件：即使 sender 携带 role，wire 也强制不输出', () => {
    const event = buildPrivateMessageEvent({
      selfId: '100001',
      messageId: '1700000000004',
      userId: '10000',
      segments: [{ type: 'text', data: { text: '私聊' } }],
      sender: { userId: '10000', nickname: 'AstrBot', role: 'owner' },
      time: 1700000000,
    });
    const wire = serializeEvent(event);
    expect(wire.message_type).toBe('private');
    expect(wire.sender).toEqual({ user_id: '10000', nickname: 'AstrBot' });
    expect((wire.sender as Record<string, unknown>).role).toBeUndefined();
  });

  it('message 为 CQ 码字符串时兼容归一化后序列化', () => {
    const event = buildPrivateMessageEvent({
      selfId: '100001',
      messageId: 'm-3',
      userId: '10000',
      segments: [],
      sender: { userId: '10000', nickname: 'AstrBot' },
    });
    const withCq = { ...event, message: 'hi[CQ:face,id=2]' };
    const wire = serializeEvent(withCq);
    expect(wire.message).toEqual([
      { type: 'text', data: { text: 'hi' } },
      { type: 'face', data: { id: '2' } },
    ]);
    expect(wire.raw_message).toBe('hi[CQ:face,id=2]');
  });
});

describe('通知事件构造与序列化', () => {
  it('friend_recall：extra.message_id 透传 wire', () => {
    const event = buildNoticeEvent({
      selfId: '100001',
      noticeType: 'friend_recall',
      userId: '100001',
      time: 1700000000,
      extra: { message_id: '1700000000001' },
    });
    expect(event.postType).toBe('notice');
    const wire = serializeEvent(event);
    expect(wire).toEqual({
      post_type: 'notice',
      notice_type: 'friend_recall',
      self_id: '100001',
      time: 1700000000,
      user_id: '100001',
      message_id: '1700000000001',
    });
  });

  it('group_ban：group_id/operator_id/duration 全部按 wire 命名下发', () => {
    const event = buildNoticeEvent({
      selfId: '100001',
      noticeType: 'group_ban',
      subType: 'ban',
      groupId: '30001',
      userId: '20002',
      operatorId: '100001',
      time: 1700000000,
      extra: { duration: 60 },
    });
    const wire = serializeEvent(event);
    expect(wire.notice_type).toBe('group_ban');
    expect(wire.sub_type).toBe('ban');
    expect(wire.group_id).toBe('30001');
    expect(wire.user_id).toBe('20002');
    expect(wire.operator_id).toBe('100001');
    expect(wire.duration).toBe(60);
  });
});

describe('action 响应序列化', () => {
  it('serializeActionResponse：echo 原样回填，msg 仅在有值时下发', () => {
    const wire = serializeActionResponse({ status: 'ok', retcode: 0, data: { message_id: 'm1' }, echo: 'req-9' });
    expect(wire).toEqual({ status: 'ok', retcode: 0, data: { message_id: 'm1' }, echo: 'req-9' });
    const noEcho = serializeActionResponse({ status: 'ok', retcode: 0, data: {} });
    expect('echo' in noEcho).toBe(false);
    const failed = serializeActionResponse({ status: 'failed', retcode: 1200, data: {}, msg: '消息不存在' });
    expect(failed).toEqual({ status: 'failed', retcode: 1200, data: {}, msg: '消息不存在' });
    expect('echo' in failed).toBe(false);
  });

  it('okResponse：静默兜底形态 {status:ok, retcode:0, data:{}}', () => {
    const resp = okResponse({});
    expect(resp).toEqual({ status: 'ok', retcode: 0, data: {} });
    expect(resp).toEqual(silentFallbackResponse());
    // data 也可为数组/对象（真实档装配）
    expect(okResponse([])).toEqual({ status: 'ok', retcode: 0, data: [] });
  });

  it('failResponse：data 恒为空对象，msg/retcode 保留', () => {
    expect(failResponse('目标数据不存在', 1200)).toEqual({ status: 'failed', retcode: 1200, msg: '目标数据不存在', data: {} });
  });
});

describe('base64 媒体帧 raw_message 省略', () => {
  it('含 base64:// 段 → raw_message 为空串（字段位保留）；普通文本维持 CQ 原样', () => {
    const event = buildPrivateMessageEvent({
      selfId: '100001',
      messageId: '1700000000010',
      userId: '10000',
      segments: [{ type: 'image', data: { file: 'base64://iVBORw0KGgo=' } }],
      sender: { userId: '10000', nickname: 'AstrBot' },
      time: 1700000000,
    });
    const wire = serializeEvent(event);
    expect('raw_message' in wire).toBe(true);
    expect(wire.raw_message).toBe('');
    expect((wire.message as Array<Record<string, unknown>>)[0].type).toBe('image');

    const replyWithBase64 = buildPrivateMessageEvent({
      selfId: '100001',
      messageId: '1700000000011',
      userId: '10000',
      segments: [
        { type: 'reply', data: { id: '12345' } },
        { type: 'record', data: { file: 'base64://UklGRg==' } },
      ],
      sender: { userId: '10000', nickname: 'AstrBot' },
      time: 1700000000,
    });
    expect(serializeEvent(replyWithBase64).raw_message).toBe('');
  });
});
