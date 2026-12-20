/**
 * sessionStore 引用发送单测：reply 段前置 + replyToMessageId 落库/乐观渲染；
 * 已有 reply 段不重复前置；非法 replyToMessageId 不前置。
 */
import { describe, expect, it } from 'vitest';

import { useSessionStore } from '@/stores/sessionStore';
import { useInstanceStore } from '@/stores/instanceStore';
import { getServices } from '@/services';
import { MOCK_INSTANCE_ID } from '@/services/adapters/mock/world';

const SESSION_ID = 'sess-inst-mock-1-private-20001';

function seedStore(): void {
  useSessionStore.setState({
    sessions: [
      {
        id: SESSION_ID,
        instanceId: MOCK_INSTANCE_ID,
        type: 'private',
        peerId: '20001',
        title: '星野',
        unread: 0,
        lastMessagePreview: '',
        updatedAt: 1,
      },
    ],
    messagesBySession: { [SESSION_ID]: [] },
    activeSessionId: SESSION_ID,
    hydratedSessions: { [SESSION_ID]: true },
  });
}

describe('sessionStore 引用发送', () => {
  it('sendMessage 带 replyToMessageId → 前置 reply 段 + msg.replyToMessageId + 落库 reply_to', async () => {
    seedStore();
    const quotedId = '123456789012345';
    const before = (await getServices().session.getMessages(SESSION_ID)).length;
    await useSessionStore.getState().sendMessage(SESSION_ID, [{ type: 'text', data: { text: '引用发送' } }], {
      replyToMessageId: quotedId,
    });
    const sent = useSessionStore.getState().messagesBySession[SESSION_ID]!;
    const msg = sent[sent.length - 1];
    expect(msg.segments[0]).toEqual({ type: 'reply', data: { id: quotedId } });
    expect(msg.segments[1]).toEqual({ type: 'text', data: { text: '引用发送' } });
    expect(msg.replyToMessageId).toBe(quotedId);
    expect(msg.instanceId).toBe(MOCK_INSTANCE_ID);
    const stored = await getServices().session.getMessages(SESSION_ID);
    expect(stored.length).toBe(before + 1);
    const last = stored[stored.length - 1];
    expect(last.replyToMessageId).toBe(quotedId);
    expect(last.segments[0]).toEqual({ type: 'reply', data: { id: quotedId } });
  });

  it('已有 reply 段不重复前置；非法 replyToMessageId 不前置', async () => {
    seedStore();
    const quotedId = '223456789012345';
    await useSessionStore.getState().sendMessage(
      SESSION_ID,
      [
        { type: 'reply', data: { id: quotedId } },
        { type: 'text', data: { text: '已带引用' } },
      ],
      { replyToMessageId: quotedId },
    );
    let sent = useSessionStore.getState().messagesBySession[SESSION_ID]!;
    let msg = sent[sent.length - 1];
    expect(msg.segments.filter((s) => s.type === 'reply')).toHaveLength(1);
    expect(msg.segments[0]).toEqual({ type: 'reply', data: { id: quotedId } });
    expect(msg.replyToMessageId).toBe(quotedId);

    await useSessionStore.getState().sendMessage(SESSION_ID, [{ type: 'text', data: { text: '非法引用' } }], {
      replyToMessageId: 'nope',
    });
    sent = useSessionStore.getState().messagesBySession[SESSION_ID]!;
    msg = sent[sent.length - 1];
    expect(msg.segments).toEqual([{ type: 'text', data: { text: '非法引用' } }]);
    expect(msg.replyToMessageId).toBeUndefined();
  });

  it('图片段消息（base64://）通过 sendMessage 原样落库', async () => {
    seedStore();
    const b64 = 'iVBORw0KGgoAAAAAckJHRggAAAANIUJBRRwAAAAAA';
    await useSessionStore.getState().sendMessage(SESSION_ID, [
      { type: 'image', data: { file: `base64://${b64}` } },
    ]);
    const stored = await getServices().session.getMessages(SESSION_ID);
    const last = stored[stored.length - 1];
    expect(last.segments).toEqual([{ type: 'image', data: { file: `base64://${b64}` } }]);
  });
});
