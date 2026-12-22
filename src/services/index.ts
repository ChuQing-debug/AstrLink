/**
 * 服务层工厂与聚合出口（UI 层唯一依赖面：`import { getServices } from '@/services'`）。
 *
 * 双适配器（ARCH D4）：mock=内存假数据（浏览器可跑，不引用任何 Tauri API）；
 * tauri=真实实现（阶段二接入）。切换：构建期 `VITE_MOCK=1` 强制 mock；否则运行时探测
 * Tauri IPC 可用性——纯浏览器开发环境自动落 mock，无需手工配置。
 */
import type { IConnectionService } from './connection';
import type { IContactService } from './contacts';
import type { IDataService } from './data';
import type { IDynamicService } from './dynamic';
import type { IInstanceService } from './instance';
import type { IMediaService } from './media';
import type { ISessionService } from './session';
import type { IUpdateService } from './update';
import { createMockServices as createMockServicesInternal } from './adapters/mock';
import { createTauriServices } from './adapters/tauri';

/** 服务聚合对象（全部业务数据读写经此，store 不得绕过） */
export interface Services {
  connection: IConnectionService;
  session: ISessionService;
  contacts: IContactService;
  instance: IInstanceService;
  media: IMediaService;
  /** 本地数据管理（设置页删除数据/重置应用） */
  data: IDataService;
  /** 应用内更新（检查/下载/安装） */
  update: IUpdateService;
  /** 动态流（本地动态 + 只读外部来源） */
  dynamic: IDynamicService;
}

/** 适配器模式 */
export type ServicesMode = 'mock' | 'tauri';

/** 按模式装配服务（tauri 分支静态 import：插件 JS 包装层无 import 副作用，浏览器构建安全；
 *  createTauriServices 内部对 DB/WS 依赖做惰性打开，保持 getServices 同步契约不变） */
export function createServices(mode: ServicesMode): Services {
  if (mode === 'tauri') {
    return createTauriServices();
  }
  return createMockServicesInternal();
}

/** 进程级单例 */
let singleton: Services | null = null;

/** 获取服务单例（首次调用时按环境解析模式并装配） */
export function getServices(): Services {
  if (!singleton) {
    singleton = createServices(resolveMode());
  }
  return singleton;
}

/** 运行时探测 Tauri IPC 是否可用 */
function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** 解析适配器模式：VITE_MOCK=1 强制 mock；Tauri 运行时走 tauri；纯浏览器开发自动 mock */
function resolveMode(): ServicesMode {
  const forced = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_MOCK : undefined;
  if (forced === '1') return 'mock';
  return isTauriRuntime() ? 'tauri' : 'mock';
}

export type { Unsubscribe, EventContext, ActionHandler, CallActionOptions } from './connection';
export { RECONNECT_INITIAL_DELAY_MS, RECONNECT_MAX_DELAY_MS, RECONNECT_BACKOFF_FACTOR } from './connection';
export type { GetMessagesOptions } from './session';
export type { ConnectionTestResult } from './instance';
export type { ResolvedMedia, MediaKind } from './media';
export type { DataStats, IDataService, LocalDataCategory } from './data';
export type { IDynamicService, FeedErrorCode } from './dynamic';
export { FeedError, isFeedError, toFeedError } from './dynamic';
export type {
  DownloadedUpdate,
  DownloadProgress,
  IUpdateService,
  UpdateChannel,
  UpdateCheckResult,
  UpdateUnsubscribe,
} from './update';
