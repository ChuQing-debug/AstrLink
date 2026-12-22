/**
 * Tauri 适配器装配工厂（阶段二）：注入 plugin-sql/plugin-fs/plugin-websocket 依赖，
 * 返回聚合 Services。测试可整体替换传输层（wsFactory）与存储驱动（db）做协议冒烟。
 *
 * 数据库惰性打开：createTauriServices 同步返回服务对象，库连接 Promise 缓存在各服务内部，
 * 任一持久化方法首次调用时完成打开+迁移；打开失败时全部方法以同一错误失败。
 */

import type { Services } from '@/services';
import type { IMediaService } from '@/services/media';
import { TauriConnectionService, type TauriConnectionDeps } from './connection';
import { TauriContactService } from './contacts';
import { TauriDataService } from './data';
import { TauriDynamicService } from './dynamic';
import { openAstrLinkDb, type SqlDriver } from './db';
import { TauriInstanceService } from './instance';
import { TauriMediaService, type MediaInvoke } from './media';
import { createDefaultSecretStore, createMemorySecretStore, type SecretStore } from './secrets';
import { TauriSessionService } from './session';
import { createTauriWSFactory, type WSFactory } from './transport';
import { TauriUpdateService } from './update';

/** Tauri 聚合服务（含各实现的调度层扩展方法） */
export interface TauriServices extends Services {
  connection: TauriConnectionService;
  session: TauriSessionService;
  contacts: TauriContactService;
  instance: TauriInstanceService;
  media: IMediaService;
  data: TauriDataService;
  update: TauriUpdateService;
  dynamic: TauriDynamicService;
}

/** 装配覆盖项（测试注入点；缺省走真实 Tauri 插件） */
export interface TauriServiceOverrides {
  /** 传输层工厂（协议冒烟注入假服务端用；缺省 tauri-plugin-websocket） */
  wsFactory?: WSFactory;
  /** 存储驱动（单测注入假 SQLite 用；缺省 plugin-sql 打开 astrlink.db） */
  db?: SqlDriver;
  /** 库文件名（默认 astrlink.db，纯文件名——plugin-sql 强制拼到 App 配置目录） */
  dbFile?: string;
  /** get_version_info 响应的 app_version */
  appVersion?: string;
  /** 系统凭据存储（测试注入用；注入假 db 时默认走内存实现） */
  secrets?: SecretStore;
  /** 媒体 Rust 命令注入（单测假实现用；缺省走 Tauri IPC） */
  mediaInvoke?: MediaInvoke;
}

/** 装配 Tauri 服务全集（出站消息接线与 Mock 工厂同构：session outbox → connection 上报） */
export function createTauriServices(overrides: TauriServiceOverrides = {}): TauriServices {
  const dbPromise = openAstrLinkDb({ ...(overrides.db ? { driver: overrides.db } : {}), ...(overrides.dbFile ? { dbFile: overrides.dbFile } : {}) });
  const wsFactory: WSFactory = overrides.wsFactory ?? createTauriWSFactory();
  const secrets: SecretStore = overrides.secrets ?? (overrides.db ? createMemorySecretStore() : createDefaultSecretStore());

  const session = new TauriSessionService(dbPromise);
  // 联系人服务注入会话服务（M3a：好友 upsert → 私聊会话 ensure 与标题联动；依赖方向 contacts→session，
  // 不反向依赖连接层——与 Mock 工厂同构）
  const contacts = new TauriContactService(dbPromise, session);
  const instance = new TauriInstanceService(dbPromise, wsFactory, contacts, secrets);
  const media = new TauriMediaService({
    db: dbPromise,
    secrets,
    ...(overrides.mediaInvoke ? { invoke: overrides.mediaInvoke } : {}),
  });
  const connectionDeps: TauriConnectionDeps = {
    session,
    contacts,
    wsFactory,
    db: dbPromise,
    secrets,
    media,
    ...(overrides.appVersion !== undefined ? { appVersion: overrides.appVersion } : {}),
  };
  const connection = new TauriConnectionService(connectionDeps);
  const data = new TauriDataService(dbPromise, secrets, media);
  const update = new TauriUpdateService();
  const dynamic = new TauriDynamicService();

  // 发送 outbox 接线：appendMessage(send) → 连接服务构造消息事件上报 WS（阶段一 Mock 同构语义）
  session.setOutboxListener((msg) => connection.handleLocalSend(msg));

  return { connection, session, contacts, instance, media, data, update, dynamic };
}
