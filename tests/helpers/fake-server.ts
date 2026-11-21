/**
 * 测试夹具（test-qa 所有）：假 WS 服务端 + node:sqlite 内存驱动。
 * 供 TauriConnectionService 协议单测注入（transport.ts 的 WSLike/WSFactory 挂载点）。
 * 不含任何真实凭据；SQL 语句留痕用于参数绑定自查。
 */
import { DatabaseSync } from 'node:sqlite';

import type { SqlDriver } from '@/services/adapters/tauri/db';
import type { WSLike, WSFactory } from '@/services/adapters/tauri/transport';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 轮询等待条件成立（替代固定 sleep，缩短测试时长且更稳） */
export async function until(cond: () => boolean, timeoutMs = 3000, label = '条件'): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}（${timeoutMs}ms）`);
    await sleep(10);
  }
}

/** 帧记录握手信息的假服务端 */
export interface Handshake {
  url: string;
  headers: Record<string, string>;
}

export class FakeServer {
  /** 客户端发出的全部帧（JSON 字符串，按序） */
  readonly frames: string[] = [];
  /** 每次建连的握手记录 */
  readonly handshakes: Handshake[] = [];
  /** 下一次建连是否失败（重连退避演练；消费后自动复位） */
  failNextConnect = false;
  private frameCb: ((data: string) => void) | null = null;
  private closeCb: ((err?: Error) => void) | null = null;
  private closed = false;

  /** 服务端 → 客户端下发一帧 */
  deliver(payload: Record<string, unknown>): void {
    if (!this.closed) this.frameCb?.(JSON.stringify(payload));
  }

  /** 模拟连接异常断开（触发客户端 onClose） */
  drop(reason: string): void {
    if (!this.closed) {
      this.closed = true;
      this.closeCb?.(new Error(reason));
    }
  }

  /** 重连后新连接复用同一 server 实例时重新开放投递 */
  reopen(): void {
    this.closed = false;
  }

  /** 供连接服务注入的 WS 工厂 */
  makeFactory(): WSFactory {
    return (url: string, headers: Record<string, string>): Promise<WSLike> => {
      this.handshakes.push({ url, headers });
      if (this.failNextConnect) {
        this.failNextConnect = false;
        return Promise.reject(new Error('模拟建连失败'));
      }
      let closed = false;
      const ws: WSLike = {
        send: async (data: string): Promise<void> => {
          if (closed) throw new Error('模拟连接已断开');
          this.frames.push(data);
        },
        onMessage: (cb: (data: string) => void): void => {
          this.frameCb = cb;
        },
        onClose: (cb: (err?: Error) => void): void => {
          this.closeCb = cb;
        },
        close: async (): Promise<void> => {
          closed = true;
        },
      };
      return Promise.resolve(ws);
    };
  }
}

/** 全部帧解析为 JSON 对象 */
export function parseFrames(frames: string[]): Array<Record<string, unknown>> {
  return frames.map((f) => JSON.parse(f) as Record<string, unknown>);
}

/** SQL 留痕条目 */
export interface LoggedStatement {
  sql: string;
  params: unknown[];
}

/**
 * node:sqlite 内存驱动（真实 SQL 语义：外键/唯一约束/迁移水位）。
 * $N 占位符按出现顺序展开为匿名 ? 并重排实参（对齐命名参数语义）。
 */
export function makeSqliteDriver(): SqlDriver & { sqlLog: LoggedStatement[] } {
  const db = new DatabaseSync(':memory:');
  const sqlLog: LoggedStatement[] = [];
  const toPositional = (sql: string, params: unknown[]): { sql: string; args: unknown[] } => {
    const args: unknown[] = [];
    const rewritten = sql.replace(/\$(\d+)/g, (_m, n: string) => {
      args.push(params[Number(n) - 1]);
      return '?';
    });
    return { sql: rewritten, args };
  };
  return {
    sqlLog,
    async execute(sql: string, params: unknown[] = []): Promise<{ rowsAffected: number }> {
      sqlLog.push({ sql, params });
      const { sql: rewritten, args } = toPositional(sql, params);
      const result = db.prepare(rewritten).run(...args);
      return { rowsAffected: Number(result.changes) };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      sqlLog.push({ sql, params });
      const { sql: rewritten, args } = toPositional(sql, params);
      return db.prepare(rewritten).all(...args) as T[];
    },
  };
}
