/**
 * 聊天输入草稿（chat-drafts）单测：
 * - parseChatDrafts：持久化脏值容错（非对象/坏条目丢弃、字段校验）；
 * - useChatDraftsStore：文本/@提及/引用 localStorage 持久化与空草稿自动移除、附件仅内存态、
 *   clearDraft/clearAll/removeDrafts/removeInstanceDrafts 清理语义（实例前缀精确隔离）；
 * - 恢复函数：restoreDraftInput / draftQuoteFromMessage / draftReplyTarget；
 * - sessionStore 联动：clearAllSessions/removeSessions/removeInstanceSessions 同步清草稿。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CHAT_DRAFTS_STORAGE_KEY,
  draftQuoteFromMessage,
  draftReplyTarget,
  parseChatDrafts,
  restoreDraftInput,
  useChatDraftsStore,
} from '@/lib/chat-drafts';
import { useSessionStore } from '@/stores/sessionStore';
import type { PendingAttachment } from '@/lib/chat-attachments';

/** 内存版 Storage（node 环境无可用 localStorage） */
function installStorage(initial: Record<string, string> = {}): Map<string, string> {
  const data = new Map<string, string>(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  });
  return data;
}

const attachment: PendingAttachment = {
  kind: 'image',
  base64: 'AAAA',
  mime: 'image/png',
  fileName: 'a.png',
  size: 3,
  previewUrl: 'data:image/png;base64,AAAA',
};

const quote = { messageId: '123456', name: '星野', prevew: '你好' };

beforeEach(() => {
  useChatDraftsStore.setState({ drafts: {}, attachmentsBySession: {} });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseChatDrafts（持久化容错）', () => {
  it('空值/非法 JSON/非对象 → 空表', () => {
    expect(parseChatDrafts(null)).toEqual({});
    expect(parseChatDrafts('')).toEqual({});
    expect(parseChatDrafts('{')).toEqual({});
    expect(parseChatDrafts('[]')).toEqual({});
    expect(parseChatDrafts('"str"')).toEqual({});
    expect(parseChatDrafts('123')).toEqual({});
  });

  it('逐条校验字段：坏条目丢弃，空文本+无提及+无引用不留条目', () => {
    const raw = JSON.stringify({
      ok: { text: 'hi', mentions: [{ name: 'A', userId: '1' }], quoted: quote },
      badQuote: { text: 'x', mentions: [], quoted: { messageId: '' } },
      badMention: { text: 'y', mentions: [{ name: 'A' }] },
      empty: { text: '', mentions: [], quoted: null },
      nonObject: 'oops',
      nullItem: null,
      arrayItem: [],
      fallbackTypes: { text: 5, mentions: 'x', quoted: [] },
    });
    expect(parseChatDrafts(raw)).toEqual({
      ok: { text: 'hi', mentions: [{ name: 'A', userId: '1' }], quoted: quote },
      badQuote: { text: 'x', mentions: [], quoted: null },
      badMention: { text: 'y', mentions: [], quoted: null },
    });
  });
});

describe('useChatDraftsStore', () => {
  it('文本/@提及/引用持久化到 localStorage；空草稿移除条目与存储键', () => {
    const storage = installStorage();
    const store = useChatDraftsStore.getState();
    store.setTextAndMentions('s1', '你好 @星野 ', [{ name: '星野', userId: '20001' }]);
    expect(useChatDraftsStore.getState().drafts.s1).toEqual({
      text: '你好 @星野 ',
      mentions: [{ name: '星野', userId: '20001' }],
      quoted: null,
    });
    const saved = JSON.parse(storage.get(CHAT_DRAFTS_STORAGE_KEY) ?? '{}');
    expect(saved.s1.text).toBe('你好 @星野 ');

    store.setQuoted('s1', quote);
    expect(useChatDraftsStore.getState().drafts.s1).toEqual({
      text: '你好 @星野 ',
      mentions: [{ name: '星野', userId: '20001' }],
      quoted: quote,
    });

    // 取消引用：文本/提及保留
    store.setQuoted('s1', null);
    expect(useChatDraftsStore.getState().drafts.s1.quoted).toBeNull();

    // 清空文本与提及 → 无引用 → 条目删除、存储键移除
    store.setTextAndMentions('s1', '', []);
    expect(useChatDraftsStore.getState().drafts.s1).toBeUndefined();
    expect(storage.has(CHAT_DRAFTS_STORAGE_KEY)).toBe(false);
  });

  it('仅有引用时也持久化；仅清空文本不影响引用，空文本时提及映射一并清空', () => {
    const storage = installStorage();
    const store = useChatDraftsStore.getState();
    store.setQuoted('s1', quote);
    expect(JSON.parse(storage.get(CHAT_DRAFTS_STORAGE_KEY) ?? '{}').s1.quoted).toEqual(quote);

    store.setTextAndMentions('s1', '', []);
    expect(useChatDraftsStore.getState().drafts.s1).toEqual({ text: '', mentions: [], quoted: quote });

    // 空文本 + 仅有提及映射（无引用）→ 无意义，草稿不保留
    store.setTextAndMentions('s2', '', [{ name: 'A', userId: '1' }]);
    expect(useChatDraftsStore.getState().drafts.s2).toBeUndefined();
  });

  it('待发附件仅内存态：不写入 localStorage；clearDraft 同时清持久化与附件', () => {
    const storage = installStorage();
    const store = useChatDraftsStore.getState();
    store.setTextAndMentions('s1', 'hi', []);
    store.setAttachments('s1', [attachment]);
    expect(useChatDraftsStore.getState().attachmentsBySession.s1).toEqual([attachment]);
    expect(storage.get(CHAT_DRAFTS_STORAGE_KEY) ?? '').not.toContain('base64');
    expect(store.getDraft('s1').attachments).toEqual([attachment]);

    store.clearDraft('s1');
    expect(useChatDraftsStore.getState().drafts.s1).toBeUndefined();
    expect(useChatDraftsStore.getState().attachmentsBySession.s1).toBeUndefined();
    expect(storage.has(CHAT_DRAFTS_STORAGE_KEY)).toBe(false);
    expect(store.getDraft('s1')).toEqual({ text: '', mentions: [], quoted: null, attachments: [] });
  });

  it('clearAll 清空全部草稿与附件并移除存储键', () => {
    const storage = installStorage();
    const store = useChatDraftsStore.getState();
    store.setTextAndMentions('s1', 'a', []);
    store.setTextAndMentions('s2', 'b', []);
    store.setAttachments('s2', [attachment]);
    store.clearAll();
    expect(useChatDraftsStore.getState().drafts).toEqual({});
    expect(useChatDraftsStore.getState().attachmentsBySession).toEqual({});
    expect(storage.has(CHAT_DRAFTS_STORAGE_KEY)).toBe(false);
  });

  it('removeDrafts 按会话精确清理；removeInstanceDrafts 精确匹配实例前缀（inst-1 不误伤 inst-10）', () => {
    installStorage();
    const store = useChatDraftsStore.getState();
    store.setTextAndMentions('sess-inst-1-private-20001', 'a', []);
    store.setTextAndMentions('sess-inst-10-private-20001', 'b', []);
    store.setTextAndMentions('sess-inst-1-group-30001', 'c', []);
    store.setAttachments('sess-inst-1-private-20001', [attachment]);

    store.removeDrafts(['sess-inst-1-group-30001']);
    expect(useChatDraftsStore.getState().drafts['sess-inst-1-group-30001']).toBeUndefined();
    expect(useChatDraftsStore.getState().drafts['sess-inst-1-private-20001']?.text).toBe('a');

    store.removeInstanceDrafts('inst-1');
    expect(useChatDraftsStore.getState().drafts['sess-inst-1-private-20001']).toBeUndefined();
    expect(useChatDraftsStore.getState().attachmentsBySession['sess-inst-1-private-20001']).toBeUndefined();
    expect(useChatDraftsStore.getState().drafts['sess-inst-10-private-20001']?.text).toBe('b');
  });

  it('模块加载时从 localStorage 恢复持久化草稿（附件为空）', async () => {
    installStorage({
      [CHAT_DRAFTS_STORAGE_KEY]: JSON.stringify({
        s1: { text: '已保存', mentions: [{ name: 'A', userId: '1' }], quoted: quote },
      }),
    });
    vi.resetModules();
    const mod = await import('@/lib/chat-drafts');
    expect(mod.useChatDraftsStore.getState().getDraft('s1')).toEqual({
      text: '已保存',
      mentions: [{ name: 'A', userId: '1' }],
      quoted: quote,
      attachments: [],
    });
  });
});

describe('草稿纯函数', () => {
  it('restoreDraftInput：空草稿回落空文本；有草稿时还原文本与提及映射副本', () => {
    expect(restoreDraftInput(undefined)).toEqual({ text: '', mentions: [] });
    expect(restoreDraftInput(null)).toEqual({ text: '', mentions: [] });
    const draft = { text: 'hi @A', mentions: [{ name: 'A', userId: '1' }], quoted: null };
    const restored = restoreDraftInput(draft);
    expect(restored).toEqual({ text: 'hi @A', mentions: [{ name: 'A', userId: '1' }] });
    restored.mentions.push({ name: 'B', userId: '2' });
    expect(draft.mentions).toHaveLength(1);
  });

  it('draftQuoteFromMessage：无 messageId 返回 null；有则裁剪为快照', () => {
    expect(draftQuoteFromMessage({}, '星野', '预览')).toBeNull();
    expect(draftQuoteFromMessage({ messageId: '100' }, '星野', '预览')).toEqual({
      messageId: '100',
      name: '星野',
      prevew: '预览',
    });
  });

  it('draftReplyTarget：取引用快照 messageId；无引用返回 null', () => {
    expect(draftReplyTarget({ quoted: quote })).toBe('123456');
    expect(draftReplyTarget({ quoted: null })).toBeNull();
    expect(draftReplyTarget(undefined)).toBeNull();
  });
});

describe('Composer 草稿恢复与回写（逻辑路径）', () => {
  it('restoreDraftInput 恢复的提及映射可驱动 @ 提及 → at 段拆分口径（与页面内编辑一致）', () => {
    // 页面切换前已插入 @星野：草稿持久化了文本与映射；切回后恢复应保留映射
    const draft = {
      text: '你好 @星野 在吗',
      mentions: [{ name: '星野', userId: '20001' }],
      quoted: null,
    };
    const restored = restoreDraftInput(draft);
    expect(restored.text).toBe('你好 @星野 在吗');
    expect(restored.mentions).toEqual([{ name: '星野', userId: '20001' }]);
    // 提及被删改：映射仍在草稿，但 buildSegments 口径只按文本包含判断 → 不产生 at 段
    const edited = restoreDraftInput({ ...draft, text: '你好 在吗' });
    expect(edited.mentions.some((m) => edited.text.includes(`@${m.name}`))).toBe(false);
  });

  it('引用快照在页面切换后仍可还原为引用条与发送 reply 目标', () => {
    const quote = draftQuoteFromMessage({ messageId: '90001' }, '星野', '原文预览');
    expect(quote).not.toBeNull();
    useChatDraftsStore.getState().setQuoted('s1', quote);
    const restored = useChatDraftsStore.getState().getDraft('s1');
    expect(restored.quoted).toEqual({ messageId: '90001', name: '星野', prevew: '原文预览' });
    expect(draftReplyTarget(restored)).toBe('90001');
  });
});

describe('sessionStore 草稿清理联动', () => {
  it('clearAllSessions / removeSessions / removeInstanceSessions 同步清理对应草稿', () => {
    installStorage();
    const store = useChatDraftsStore.getState();
    store.setTextAndMentions('sess-inst-a-private-20001', 'a', []);
    store.setTextAndMentions('sess-inst-a-group-30001', 'b', []);
    store.setAttachments('sess-inst-a-private-20001', [attachment]);

    useSessionStore.setState({
      sessions: [
        {
          id: 'sess-inst-a-group-30001',
          instanceId: 'inst-a',
          type: 'group',
          peerId: '30001',
          title: '群',
          unread: 0,
          lastMessagePreview: '',
          updatedAt: 1,
        },
      ],
    });
    useSessionStore.getState().removeSessions(['sess-inst-a-group-30001']);
    expect(useChatDraftsStore.getState().drafts['sess-inst-a-group-30001']).toBeUndefined();
    expect(useChatDraftsStore.getState().drafts['sess-inst-a-private-20001']?.text).toBe('a');

    useSessionStore.getState().removeInstanceSessions('inst-a');
    expect(useChatDraftsStore.getState().drafts['sess-inst-a-private-20001']).toBeUndefined();
    expect(useChatDraftsStore.getState().attachmentsBySession['sess-inst-a-private-20001']).toBeUndefined();

    store.setTextAndMentions('sess-inst-b-private-20002', 'keep', []);
    useSessionStore.getState().clearAllSessions();
    expect(useChatDraftsStore.getState().drafts).toEqual({});
  });
});
