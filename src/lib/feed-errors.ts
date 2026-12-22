/**
 * 动态流错误 → 友好提示文案映射（按服务端错误码分类，不直接透传底层错误，
 * 避免泄露令牌/鉴权细节）。组件层用本模块把任意异常转为可 toast 的字符串。
 */
import { isFeedError, toFeedError, type FeedErrorCode } from '@/services/dynamic';
import { t } from '@/lib/i18n';

const CODE_MESSAGES: Record<FeedErrorCode, string> = {
  unauthorized: '请先配置虚拟身份或重新登录',
  forbidden: '没有权限执行该操作',
  read_only: '外部来源动态为只读，无法操作',
  not_found: '内容不存在或已删除',
  validation: '输入内容不符合要求',
  conflict: '操作冲突，请刷新后重试',
  network: '网络异常，请检查网络后重试',
  legacy_auth_failed: '旧来源访问凭据无效或已失效，请检查配置',
  legacy_unavailable: '旧来源服务暂不可用，请稍后重试',
  internal: '操作失败，请稍后重试',
};

/** 任意错误 → 用户可读中文提示（FeedError 按 code 映射；普通 Error 保留其安全文案） */
export function friendlyFeedError(error: unknown): string {
  if (isFeedError(error)) {
    if (error.code === 'validation' && error.message.trim()) return error.message;
    return t(CODE_MESSAGES[error.code] ?? CODE_MESSAGES.internal);
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === 'string' && error.trim()) return error;
  return t(CODE_MESSAGES.internal);
}

/** 是否为只读/无权限类错误（供调用方细分处理） */
export function isFeedPermissionError(error: unknown): boolean {
  const code = toFeedError(error).code;
  return code === 'read_only' || code === 'forbidden' || code === 'unauthorized';
}
