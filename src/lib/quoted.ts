/**
 * 引用消息（QuoteBar）解析结果类型（src/lib/quoted.ts）。
 * 解析器由聊天窗注入（本地已加载消息 → 跨实例 findMessageByMessageId 回查）。
 */
export interface QuotedInfo {
  /** 被引消息发送者展示名 */
  name: string;
  /** 被引消息文本预览（截断 40 字） */
  prevew: string;
  /** 原消息已撤回 */
  recalled?: boolean;
  /** 引用消息不可用（未找到/非法 ID/无解析器） */
  unavailable?: boolean;
}

/** 引用解析器签名 */
export type QuotedResolver = (quotedMessageId: string) => Promise<QuotedInfo | null> | QuotedInfo | null;
