/**
 * TauriDynamicService：动态 Tauri 适配器（全部动作经 `dynamic_*` IPC 命令）。
 *
 * 错误映射：后端返回 `Result<T, String>`，错误串统一为可识别 code（`unauthorized` 等）；
 * 适配器包装为 FeedError（不泄露任何凭据）。
 */
import { invoke } from '@tauri-apps/api/core';
import type { IDynamicService } from '@/services/dynamic';
import { FeedError, type FeedErrorCode } from '@/services/dynamic';
import type {
  FeedComment,
  FeedInstanceCredentials,
  FeedLegacySource,
  FeedLegacySourceInput,
  FeedListPage,
  FeedListQuery,
  FeedPost,
  FeedPostDetail,
  FeedPostInput,
  FeedStatus,
} from '@/types';

const ERROR_CODES: readonly FeedErrorCode[] = [
  'unauthorized',
  'forbidden',
  'read_only',
  'not_found',
  'validation',
  'conflict',
  'network',
  'legacy_auth_failed',
  'legacy_unavailable',
  'internal',
];

function isErrorCode(value: string): value is FeedErrorCode {
  return (ERROR_CODES as readonly string[]).includes(value);
}

/** IPC 错误串 → FeedError（后端错误格式可能为 `code: message` 或纯 code） */
function mapError(raw: unknown): FeedError {
  const text = typeof raw === 'string' ? raw.trim() : raw instanceof Error ? raw.message : '';
  const match = /^([a-z_]+)(?::\s*(.*))?$/s.exec(text);
  if (match && isErrorCode(match[1])) {
    return new FeedError(match[1], match[2]?.trim() || match[1]);
  }
  return new FeedError('internal', text || 'internal');
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw mapError(err);
  }
}

export class TauriDynamicService implements IDynamicService {
  async getStatus(): Promise<FeedStatus> {
    return call<FeedStatus>('dynamic_get_status');
  }

  async listFeed(query: FeedListQuery): Promise<FeedListPage> {
    return call<FeedListPage>('dynamic_list_feed', { query });
  }

  async getPostDetail(postId: string): Promise<FeedPostDetail> {
    return call<FeedPostDetail>('dynamic_get_post', { postId });
  }

  async publishPost(input: FeedPostInput): Promise<FeedPost> {
    return call<FeedPost>('dynamic_publish_post', { input });
  }

  async editPost(postId: string, input: FeedPostInput): Promise<FeedPost> {
    return call<FeedPost>('dynamic_edit_post', { postId, input });
  }

  async deletePost(postId: string): Promise<void> {
    await call<void>('dynamic_delete_post', { postId });
  }

  async likePost(postId: string): Promise<void> {
    await call<void>('dynamic_like_post', { postId });
  }

  async unlikePost(postId: string): Promise<void> {
    await call<void>('dynamic_unlike_post', { postId });
  }

  async createComment(postId: string, content: string, parentId?: string): Promise<FeedComment> {
    return call<FeedComment>('dynamic_create_comment', {
      postId,
      content,
      ...(parentId ? { parentId } : {}),
    });
  }

  async deleteComment(commentId: string): Promise<void> {
    await call<void>('dynamic_delete_comment', { commentId });
  }

  async resolveMedia(mediaId: string): Promise<{ dataUrl: string }> {
    return call<{ dataUrl: string }>('dynamic_resolve_media', { mediaId });
  }

  async getLegacySourceSettings(): Promise<FeedLegacySource[]> {
    return call<FeedLegacySource[]>('dynamic_get_legacy_sources');
  }

  async setLegacySource(input: FeedLegacySourceInput): Promise<FeedLegacySource[]> {
    return call<FeedLegacySource[]>('dynamic_set_legacy_source', { input });
  }

  async removeLegacySource(instanceId: string): Promise<void> {
    await call<void>('dynamic_remove_legacy_source', { instanceId });
  }

  async syncLegacySource(instanceId?: string): Promise<FeedStatus> {
    return call<FeedStatus>('dynamic_sync_legacy_source', {
      ...(instanceId ? { instanceId } : {}),
    });
  }

  async getInstanceCredentials(instanceId: string): Promise<FeedInstanceCredentials> {
    return call<FeedInstanceCredentials>('dynamic_get_instance_credentials', { instanceId });
  }

  async resetInstanceToken(instanceId: string): Promise<FeedInstanceCredentials> {
    return call<FeedInstanceCredentials>('dynamic_reset_instance_token', { instanceId });
  }

  async setServicePort(port: number): Promise<FeedStatus['service']> {
    return call<FeedStatus['service']>('dynamic_set_service_port', { port });
  }
}
