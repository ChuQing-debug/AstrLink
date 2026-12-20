/**
 * 可注入 WS 传输层（协议逻辑可脱离 Tauri 运行时单测，ARCH D1/D4）。
 *
 * - `WSLike`：连接服务的最小依赖面（发送/收帧/关闭 + 回调注册），TauriConnectionService
 *   只依赖此接口，测试用假实现注入即可模拟服务端行为；
 * - `createTauriWSFactory`：基于 @tauri-apps/plugin-websocket 的真实实现（支持自定义
 *   握手请求头——浏览器原生 WebSocket 无法设置 Authorization/X-Self-ID 头，ARCH D2）。
 *
 * 握手约定（对 aiocqhttp 1.4.4 实测）：缺 X-Self-ID 或 X-Client-Role 头 → 服务端
 * HTTP 400 拒绝；token 已配置时使用 `Authorization: Bearer <token>`。
 */

import WebSocket from '@tauri-apps/plugin-websocket';

import { t } from '@/lib/i18n';

/** 连接服务依赖的最小 WS 接口（文本帧语义；二进制帧按 UTF-8 解码） */
export interface WSLike {
  /** 发送一帧文本（JSON 字符串） */
  send(data: string): Promise<void>;
  /** 注册文本帧回调（含二进制帧解码后的文本） */
  onMessage(cb: (data: string) => void): void;
  /** 注册异常关闭回调（err 为人类可读原因；正常 close 不触发） */
  onClose(cb: (err?: Error) => void): void;
  /** 主动关闭（幂等；多次调用安全） */
  close(): Promise<void>;
}

/** WS 工厂：按 URL 与握手头建连；成功 resolve 已就绪连接，失败 reject（Error，中文可读） */
export type WSFactory = (url: string, headers: Record<string, string>) => Promise<WSLike>;

/** 单帧最大字节数（16MB，防止异常对端超大帧导致内存耗尽；媒体 base64 内联帧收发同限） */
export const MAX_WS_FRAME_BYTES = 16 * 1024 * 1024;
/** 建连首帧缓冲条数上限 */
const MAX_BUFFERED_FRAMES = 100;

/** 脱敏错误文本中可能残留的 Bearer token / access_token 参数 */
function sanitizeErrorText(text: string): string {
  return text
    .replace(/Bearer\s+[^\s,;)"']+/gi, "Bearer ******")
    .replace(/(access_token=)[^&\s,;)"']+/gi, "$1******");
}

/** 把插件抛出的错误描述为中文可读原因（Rust 侧错误为字符串，形如 Ws(...)）；供连接/拨测共用 */
export function describeWsError(err: unknown): Error {
  const raw = sanitizeErrorText(err instanceof Error ? err.message : String(err));
  if (raw.includes('UnexpectedHttpStatusCode')) {
    return new Error(
      t('服务端拒绝握手（HTTP 状态异常）：请检查 ws_url、access_token、X-Self-ID 头是否正确（{raw}）', { raw }),
    );
  }
  if (raw.includes('ConnectionRefused') || raw.includes('refused')) {
    return new Error(t('连接被拒绝：AstrBot 未启动或地址/端口错误（{raw}）', { raw }));
  }
  if (raw.includes('timeout')) {
    return new Error(t('连接超时：服务端无响应（{raw}）', { raw }));
  }
  return new Error(t('连接失败：{raw}', { raw }));
}

/** 二进制帧 → UTF-8 文本 */
function decodeBinary(bytes: number[]): string {
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** 创建基于 tauri-plugin-websocket 的 WS 工厂（运行时注入 TauriConnectionService） */
export function createTauriWSFactory(): WSFactory {
  return async (url: string, headers: Record<string, string>): Promise<WSLike> => {
    let socket: WebSocket;
    try {
      socket = await WebSocket.connect(url, { headers });
    } catch (err) {
      throw describeWsError(err);
    }

    let onFrame: ((data: string) => void) | null = null;
    let onClosed: ((err?: Error) => void) | null = null;
    let closed = false;
    /** 建连与 onMessage/onClose 注册间隙到达的早期帧/关闭事件缓冲（防首帧竞态丢失） */
    const bufferedFrames: string[] = [];
    let bufferedBytes = 0;
    let pendingClose: { triggered: boolean; err?: Error } = { triggered: false };
    let stopListen: (() => void) | null = null;

    const releaseListener = (): void => {
      if (!stopListen) return;
      const fn = stopListen;
      stopListen = null;
      fn();
    };

    const markClosed = (err?: Error): void => {
      if (closed) return;
      closed = true;
      // 异常关闭/对端 Close 帧时立刻卸载底层监听，避免重连循环累积监听器泄漏
      releaseListener();
      if (onClosed) {
        onClosed(err);
      } else {
        pendingClose = { triggered: true, err };
      }
    };

    const dispatchFrame = (text: string): void => {
      const byteLength = new TextEncoder().encode(text).byteLength;
      if (byteLength > MAX_WS_FRAME_BYTES) {
        console.warn(`[ws] 收到超大帧（${byteLength} bytes > ${MAX_WS_FRAME_BYTES}），已丢弃`);
        return;
      }
      if (onFrame) {
        onFrame(text);
      } else if (bufferedFrames.length < MAX_BUFFERED_FRAMES && bufferedBytes + byteLength <= MAX_WS_FRAME_BYTES) {
        bufferedFrames.push(text);
        bufferedBytes += byteLength;
      }
    };

    // 插件把流错误也以 Close 消息投递（含关闭码/原因）
    stopListen = socket.addListener((message) => {
      if (message.type === 'Text') {
        dispatchFrame(message.data);
      } else if (message.type === 'Binary') {
        dispatchFrame(decodeBinary(message.data));
      } else if (message.type === 'Close') {
        const code = message.data?.code ?? t('未知');
        const reason = message.data?.reason ? `，${message.data.reason}` : '';
        markClosed(new Error(t('连接已关闭（code={code}{reason}）', { code, reason })));
      }
      // Ping/Pong 帧由底层自动应答，忽略
    });

    return {
      send: async (data: string): Promise<void> => {
        if (closed) throw new Error(t('连接已关闭，发送失败'));
        try {
          await socket.send(data);
        } catch (err) {
          throw describeWsError(err);
        }
      },
      onMessage: (cb: (data: string) => void): void => {
        onFrame = cb;
        while (bufferedFrames.length > 0) {
          const frame = bufferedFrames.shift();
          if (frame !== undefined) cb(frame);
        }
      },
      onClose: (cb: (err?: Error) => void): void => {
        onClosed = cb;
        if (pendingClose.triggered) {
          const err = pendingClose.err;
          pendingClose = { triggered: false };
          cb(err);
        }
      },
      close: async (): Promise<void> => {
        if (closed) return;
        closed = true;
        releaseListener();
        try {
          await socket.disconnect();
        } catch {
          // 幂等关闭：底层已断开时忽略
        }
      },
    };
  };
}
