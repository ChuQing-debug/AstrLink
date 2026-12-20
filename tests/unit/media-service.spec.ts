/**
 * TauriMediaService 单测（D13/D10）：三源解析、缓存单飞/命中、远端 file:// 代理 URL 构造与
 * 令牌脱敏、非法来源 failed 占位、media_cache 登记、clearCache。
 * 用内存 SQLite 驱动 + 注入假媒体命令（不触发真实网络/文件系统）。
 */
import { describe, expect, it } from 'vitest';

import { TauriMediaService, type MediaInvoke } from '@/services/adapters/tauri/media';
import { openAstrLinkDb, type SqlDriver } from '@/services/adapters/tauri/db';
import { KEYRING_SENTINEL, createMemorySecretStore, type SecretStore } from '@/services/adapters/tauri/secrets';
import { makeSqliteDriver, type LoggedStatement } from '../helpers/fake-server';

const PNG_BASE64 =
  'iVBORw0KGgoAAAAAckJHRggAAAANIUJBRwAAAAAA/AAA//8AAAAA/////9/////2P///wAAAAD/////AAAAAAAAA';

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}

interface FakeInvoke {
  invoke: MediaInvoke;
  calls: Call[];
  failResolve: string | null;
  failRead: string | null;
  failLocal: string | null;
  failExport: string | null;
  base64: string;
  info: Record<string, unknown>;
  localFile: Record<string, unknown>;
  exportInfo: Record<string, unknown>;
}

function makeFakeInvoke(): FakeInvoke {
  const state: FakeInvoke = {
    calls: [],
    failResolve: null,
    failRead: null,
    failLocal: null,
    failExport: null,
    base64: PNG_BASE64,
    info: {
      status: 'resolved',
      kind: 'image',
      path: 'C:/cache/astrlink-media/abcdef1234567890.png',
      mime: 'image/png',
      size: 68,
      hash: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
    },
    localFile: {
      kind: 'image',
      mime: 'image/png',
      size: 68,
      fileName: '截图.png',
      base64: PNG_BASE64,
    },
    exportInfo: {
      path: 'C:/cache/astrlink-media/exports/截图.png',
      fileName: '截图.png',
    },
    invoke: async (cmd, args) => {
      state.calls.push({ cmd, args });
      if (cmd === 'media_clear_cache') return 0;
      if (cmd === 'media_resolve') {
        if (state.failResolve) throw new Error(state.failResolve);
        return state.info;
      }
      if (cmd === 'media_read_base64') {
        if (state.failRead) throw new Error(state.failRead);
        return state.base64;
      }
      if (cmd === 'media_read_local_file') {
        if (state.failLocal) throw new Error(state.failLocal);
        return state.localFile;
      }
      if (cmd === 'media_export_copy') {
        if (state.failExport) throw new Error(state.failExport);
        return state.exportInfo;
      }
      if (cmd === 'media_save_copy') {
        if (state.failExport) throw new Error(state.failExport);
        return state.exportInfo;
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    },
  };
  return state;
}

async function makeService(): Promise<{
  service: TauriMediaService;
  fake: FakeInvoke;
  driver: SqlDriver & { sqlLog: LoggedStatement[] };
  db: SqlDriver;
  secrets: SecretStore;
}> {
  const driver = makeSqliteDriver();
  const db = await openAstrLinkDb({ driver });
  const secrets = createMemorySecretStore();
  const fake = makeFakeInvoke();
  const service = new TauriMediaService({ db: Promise.resolve(db), secrets, invoke: fake.invoke });
  return { service, fake, driver, db, secrets };
}

async function insertInstance(
  db: SqlDriver,
  id: string,
  wsUrl: string,
  accessToken: string | null,
  secrets?: SecretStore,
  token?: string,
): Promise<void> {
  await db.execute(
    `INSERT INTO instances (id, name, ws_url, access_token, heartbeat_interval, enabled, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 15, 1, 1, 1)`,
    [id, id, wsUrl, accessToken],
  );
  if (accessToken === KEYRING_SENTINEL && secrets && token) await secrets.set(id, token);
}

describe('TauriMediaService：base64/http 源与缓存', () => {
  it('base64 源：嗅探/直组 data URL（不回读文件）、media_cache 登记 source=base64:<hash 前 12>', async () => {
    const { service, fake, db } = await makeService();
    const res = await service.resolve(`base64://${PNG_BASE64}`, { kind: 'image' });
    expect(res.status).toBe('resolved');
    expect(res.kind).toBe('image');
    expect(res.localPath).toBe(`data:image/png;base64,${PNG_BASE64}`);
    expect(res.mime).toBe('image/png');
    expect(res.hash).toBe(fake.info.hash);
    const resolves = fake.calls.filter((c) => c.cmd === 'media_resolve');
    expect(resolves).toHaveLength(1);
    expect(resolves[0].args.kind).toBe('image');
    expect(resolves[0].args.allowFilePath).toBe(false);
    expect(resolves[0].args.maxBytes).toBe(10 * 1024 * 1024);
    expect(fake.calls.some((c) => c.cmd === 'media_read_base64')).toBe(false);
    const rows = await db.select<{ source: string; mime: string; size: number }>('SELECT * FROM media_cache');
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe('base64:abcdef123456');
    expect(rows[0].mime).toBe('image/png');
  });

  it('http 源：调用 media_resolve + media_read_base64 组 data URL；media_cache.source=http:<host>', async () => {
    const { service, fake, db } = await makeService();
    const res = await service.resolve('https://cdn.example.com/pics/a.png', { kind: 'image' });
    expect(res.status).toBe('resolved');
    expect(res.localPath).toBe(`data:image/png;base64,${PNG_BASE64}`);
    const resolveCall = fake.calls.find((c) => c.cmd === 'media_resolve')!;
    expect(resolveCall.args.source).toBe('https://cdn.example.com/pics/a.png');
    expect(resolveCall.args.allowFilePath).toBe(false);
    expect(fake.calls.find((c) => c.cmd === 'media_read_base64')!.args.path).toBe(fake.info.path);
    const rows = await db.select<{ source: string }>('SELECT source FROM media_cache');
    expect(rows[0].source).toBe('http:cdn.example.com');
  });

  it('同源并发/重复命中内存缓存（不重复 invoke）；clearCache 清空并可再解析', async () => {
    const { service, fake, db } = await makeService();
    const src = `base64://${PNG_BASE64}`;
    const [a, b] = await Promise.all([
      service.resolve(src, { kind: 'image' }),
      service.resolve(src, { kind: 'image' }),
    ]);
    expect(a.status).toBe('resolved');
    expect(b.status).toBe('resolved');
    const c = await service.resolve(src, { kind: 'image' });
    expect(c.status).toBe('resolved');
    expect(fake.calls.filter((x) => x.cmd === 'media_resolve')).toHaveLength(1);

    await service.clearCache();
    expect(fake.calls.filter((x) => x.cmd === 'media_clear_cache')).toHaveLength(1);
    expect(await db.select('SELECT * FROM media_cache')).toHaveLength(0);
    await service.resolve(src, { kind: 'image' });
    expect(fake.calls.filter((x) => x.cmd === 'media_resolve')).toHaveLength(2);
  });

  it('readBase64：base64 源直接截 payload；http 源经 resolve 取 data URL payload；失败抛错', async () => {
    const { service, fake } = await makeService();
    const direct = await service.readBase64(`base64://${PNG_BASE64}`, { kind: 'image' });
    expect(direct.base64).toBe(PNG_BASE64);
    expect(direct.mime).toBe('image/png');
    expect(direct.size).toBeGreaterThan(0);
    const viaHttp = await service.readBase64('https://cdn.example.com/a.png', { kind: 'image' });
    expect(viaHttp.base64).toBe(PNG_BASE64);
    fake.failResolve = '下载失败';
    let threw = false;
    try {
      await service.readBase64('https://cdn.example.com/b.png', { kind: 'image' });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });

  it('畸形/不支持来源直接 failed 占位且不 invoke（空/base64 非法/ftp/畸形 URL/file 无实例）', async () => {
    const { service, fake } = await makeService();
    const cases: Array<[string, Record<string, unknown> | undefined]> = [
      ['', undefined],
      ['ftp://example.com/a.png', undefined],
      ['base64://', undefined],
      ['base64://!!!!', undefined],
      ['https://', undefined],
      ['file://C:/a.png', undefined],
    ];
    for (const [source, opts] of cases) {
      const res = await service.resolve(source, { kind: 'image' });
      expect(res.status).toBe('failed');
      expect(typeof res.error).toBe('string');
      expect((res.error as string).length).toBeGreaterThan(0);
    }
    expect(fake.calls.filter((c) => c.cmd === 'media_resolve')).toHaveLength(0);
  });
});

describe('TauriMediaService：file:// 回环与远端代理', () => {
  it('回环实例：原样传 file:// 且 allowFilePath=true；source 记 file:<hash 前 12>', async () => {
    const { service, fake, db } = await makeService();
    await insertInstance(db, 'inst-local', 'ws://127.0.0.1:6199/ws', null);
    const res = await service.resolve('file://C:/pics/a.png', { kind: 'image', instanceId: 'inst-local' });
    expect(res.status).toBe('resolved');
    const call = fake.calls.find((c) => c.cmd === 'media_resolve')!;
    expect(call.args.source).toBe('file://C:/pics/a.png');
    expect(call.args.allowFilePath).toBe(true);
    const rows = await db.select<{ source: string }>('SELECT source FROM media_cache');
    expect(rows[0].source).toBe('file:abcdef123456');
  });

  it('远端实例：代理 URL = https(s)://<host>:<port>/api/file/<URI 编码 token>；DB source 脱敏不含令牌', async () => {
    const { service, fake, db, secrets } = await makeService();
    const token = 'tok/en+=';
    await insertInstance(db, 'inst-remote', 'wss://remote.example.com:8443/ws', KEYRING_SENTINEL, secrets, token);
    const res = await service.resolve('file://C:/pics/a.png', { kind: 'image', instanceId: 'inst-remote' });
    expect(res.status).toBe('resolved');
    const call = fake.calls.find((c) => c.cmd === 'media_resolve')!;
    const encoded = encodeURIComponent(token);
    expect(call.args.source).toBe(`https://remote.example.com:8443/api/file/${encoded}`);
    expect(call.args.allowFilePath).toBe(false);
    const rows = await db.select<{ source: string }>('SELECT source FROM media_cache');
    expect(rows[0].source).toBe('file://remote.example.com:8443/api/file/******');
    expect(rows[0].source.includes(token)).toBe(false);
    expect(rows[0].source.includes(encoded)).toBe(false);
  });

  it('远端错误文案统一脱敏（不含令牌/编码令牌/原始代理 URL 凭据段）', async () => {
    const { service, fake, db, secrets } = await makeService();
    const token = 'tok/en+=';
    await insertInstance(db, 'inst-remote-e', 'wss://remote.example.com:9443/ws', KEYRING_SENTINEL, secrets, token);
    const encoded = encodeURIComponent(token);
    fake.failResolve = `下载失败 https://remote.example.com:9443/api/file/${encoded} (${token})`;
    const res = await service.resolve('file://C:/pics/b.png', { kind: 'image', instanceId: 'inst-remote-e' });
    expect(res.status).toBe('failed');
    const err = res.error ?? '';
    expect(err.length).toBeGreaterThan(0);
    expect(err.includes(token)).toBe(false);
    expect(err.includes(encoded)).toBe(false);
    expect(err.includes('/api/file/******')).toBe(true);
  });

  it('远端实例未配置访问令牌 → failed 文案且不 invoke；实例不存在 → failed', async () => {
    const { service, fake, db } = await makeService();
    await insertInstance(db, 'inst-notoken', 'wss://remote.example.com:9444/ws', null);
    const res = await service.resolve('file://C:/pics/a.png', { kind: 'image', instanceId: 'inst-notoken' });
    expect(res.status).toBe('failed');
    expect(res.error).toBe('远端实例未配置访问令牌，无法读取 file:// 资源');
    expect(fake.calls).toHaveLength(0);
    const missing = await service.resolve('file://C:/pics/a.png', { kind: 'image', instanceId: 'inst-ghost' });
    expect(missing.status).toBe('failed');
    expect(fake.calls).toHaveLength(0);
  });

  it('readCacheBase64 走 media_read_base64；失败异常上抛', async () => {
    const { service, fake } = await makeService();
    const b64 = await service.readCacheBase64(fake.info.path as string);
    expect(b64).toBe(PNG_BASE64);
    expect(fake.calls.find((c) => c.cmd === 'media_read_base64')!.args.path).toBe(fake.info.path);
    fake.failRead = '不在缓存目录内';
    let threw = false;
    try {
      await service.readCacheBase64('C:/evil/x.png');
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });
});

describe('TauriMediaService：本地拖入读取与拖出导出', () => {
  it('resolve 成功结果携带 cachePath（拖出导出复制用）', async () => {
    const { service, fake } = await makeService();
    const res = await service.resolve(`base64://${PNG_BASE64}`, { kind: 'image' });
    expect(res.status).toBe('resolved');
    expect(res.cachePath).toBe(fake.info.path);
  });

  it('readLocalFile：绝对路径调 media_read_local_file，返回 base64 与分类；空路径直接报错', async () => {
    const { service, fake } = await makeService();
    const info = await service.readLocalFile('  C:/Users/me/截图.png  ', { maxBytes: 1024 });
    expect(info).toEqual({
      kind: 'image',
      mime: 'image/png',
      size: 68,
      fileName: '截图.png',
      base64: PNG_BASE64,
    });
    const call = fake.calls.find((c) => c.cmd === 'media_read_local_file')!;
    expect(call.args).toEqual({ path: 'C:/Users/me/截图.png', maxBytes: 1024 });
    await expect(service.readLocalFile('')).rejects.toThrow('文件路径不能为空');
    expect(fake.calls.filter((c) => c.cmd === 'media_read_local_file')).toHaveLength(1);
  });

  it('readLocalFile：Rust 错误文案映射为友好提示（超限/文件夹/不存在）', async () => {
    const { service, fake } = await makeService();
    fake.failLocal = '文件体积超过上限';
    await expect(service.readLocalFile('C:/a.png')).rejects.toThrow('文件不能超过 1.5MB');
    fake.failLocal = '不能发送文件夹';
    await expect(service.readLocalFile('C:/dir')).rejects.toThrow('不能发送文件夹');
    fake.failLocal = '本地文件不存在';
    await expect(service.readLocalFile('C:/missing.png')).rejects.toThrow('本地文件不存在');
  });

  it('readLocalFile：未知 kind 回落 file；缺 base64 报读取失败', async () => {
    const { service, fake } = await makeService();
    fake.localFile = { kind: 'weird', mime: 'application/octet-stream', size: 3, fileName: 'a.txt', base64: 'YWJj' };
    const info = await service.readLocalFile('C:/a.txt');
    expect(info.kind).toBe('file');
    fake.localFile = { kind: 'image', mime: 'image/png', size: 0, fileName: 'x', base64: '' };
    await expect(service.readLocalFile('C:/x')).rejects.toThrow('读取本地文件失败');
  });

  it('exportMediaCopy：解析缓存 → 按展示文件名复制导出 → 返回绝对路径；resolve 失败不调用导出', async () => {
    const { service, fake } = await makeService();
    const exported = await service.exportMediaCopy(`base64://${PNG_BASE64}`, {
      kind: 'image',
      fileName: '我的图片.png',
    });
    expect(exported).toEqual({ path: 'C:/cache/astrlink-media/exports/截图.png', fileName: '截图.png' });
    const exportCall = fake.calls.find((c) => c.cmd === 'media_export_copy')!;
    expect(exportCall.args).toEqual({
      srcPath: fake.info.path,
      fileName: '我的图片.png',
    });
    expect(fake.calls.some((c) => c.cmd === 'media_resolve')).toBe(true);

    fake.failResolve = '媒体下载失败';
    await expect(service.exportMediaCopy('https://cdn.example.com/x.png', { kind: 'image' })).rejects.toThrow(
      '媒体下载失败',
    );
    expect(fake.calls.filter((c) => c.cmd === 'media_export_copy')).toHaveLength(1);

    fake.failResolve = null;
    await expect(service.exportMediaCopy('   ')).rejects.toThrow('不支持的媒体来源');
  });

  it('exportMediaCopy：缺 fileName 时按来源 URL 尾段推导；Rust 返回缺 path 报导出失败', async () => {
    const { service, fake } = await makeService();
    await service.exportMediaCopy('https://cdn.example.com/pics/shot.webp?token=x', { kind: 'image' });
    const exportCall = fake.calls.find((c) => c.cmd === 'media_export_copy')!;
    expect(exportCall.args.fileName).toBe('shot.webp');

    fake.exportInfo = { fileName: 'x.png' };
    await expect(service.exportMediaCopy(`base64://${PNG_BASE64}`, { kind: 'image' })).rejects.toThrow(
      '导出媒体文件失败',
    );
  });

  it('saveMediaCopy：resolve 后调 media_save_copy(srcPath, destPath) 返回落盘信息；空目标路径/解析失败/缺 path 报错', async () => {
    const { service, fake } = await makeService();
    const saved = await service.saveMediaCopy(`base64://${PNG_BASE64}`, {
      kind: 'image',
      destPath: '  C:/Users/me/Pictures/我的图片.png  ',
      fileName: '我的图片.png',
    });
    expect(saved).toEqual({ path: 'C:/cache/astrlink-media/exports/截图.png', fileName: '截图.png' });
    const saveCall = fake.calls.find((c) => c.cmd === 'media_save_copy')!;
    expect(saveCall.args).toEqual({
      srcPath: fake.info.path,
      destPath: 'C:/Users/me/Pictures/我的图片.png',
    });
    expect(fake.calls.some((c) => c.cmd === 'media_resolve')).toBe(true);

    await expect(
      service.saveMediaCopy(`base64://${PNG_BASE64}`, { kind: 'image', destPath: '   ' }),
    ).rejects.toThrow('保存路径不能为空');
    await expect(service.saveMediaCopy('   ', { kind: 'image', destPath: 'C:/a.png' })).rejects.toThrow(
      '不支持的媒体来源',
    );
    expect(fake.calls.filter((c) => c.cmd === 'media_save_copy')).toHaveLength(1);

    fake.failResolve = '媒体下载失败';
    await expect(
      service.saveMediaCopy('https://cdn.example.com/x.png', { kind: 'image', destPath: 'C:/a.png' }),
    ).rejects.toThrow('媒体下载失败');
    expect(fake.calls.filter((c) => c.cmd === 'media_save_copy')).toHaveLength(1);

    fake.failResolve = null;
    fake.exportInfo = { fileName: 'x.png' };
    await expect(
      service.saveMediaCopy(`base64://${PNG_BASE64}`, { kind: 'image', destPath: 'C:/a.png' }),
    ).rejects.toThrow('保存文件失败');
  });
});
