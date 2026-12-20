/**
 * 图片另存为（右键菜单入口）单测：
 * - 非桌面运行时直接拒绝（仅支持桌面端另存为）；
 * - 解析成功 → 系统保存对话框默认名=图片目录+净化展示名 → 选择路径后调 saveMediaCopy；
 * - 用户取消对话框 → canceled=true 且不调用 saveMediaCopy；
 * - pictureDir/join 不可用时回落裸文件名；
 * - 解析失败/空源抛错。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { fakeResolve, fakeSaveMediaCopy, fakeDialogSave, fakePictureDir, fakeJoin } = vi.hoisted(() => ({
  fakeResolve: vi.fn(),
  fakeSaveMediaCopy: vi.fn(),
  fakeDialogSave: vi.fn(),
  fakePictureDir: vi.fn(),
  fakeJoin: vi.fn(),
}));

vi.mock('@/services', () => ({
  getServices: () => ({
    media: {
      resolve: fakeResolve,
      saveMediaCopy: fakeSaveMediaCopy,
    },
  }),
}));

vi.mock('@/lib/i18n', () => ({
  t: (key: string) => key,
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: fakeDialogSave,
}));

vi.mock('@tauri-apps/api/path', () => ({
  pictureDir: fakePictureDir,
  join: fakeJoin,
}));

import { saveImageAs } from '@/lib/image-save';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

function setTauriRuntime(): void {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { __TAURI_INTERNALS__: {} },
  });
}

function restoreWindow(): void {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else delete (globalThis as unknown as Record<string, unknown>).window;
}

const RESOLVED = {
  status: 'resolved',
  kind: 'image',
  mime: 'image/png',
  hash: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
};

beforeEach(() => {
  fakeResolve.mockReset();
  fakeSaveMediaCopy.mockReset();
  fakeDialogSave.mockReset();
  fakePictureDir.mockReset();
  fakeJoin.mockReset();
  fakeResolve.mockResolvedValue(RESOLVED);
  fakePictureDir.mockResolvedValue('C:/Users/me/Pictures');
  fakeJoin.mockImplementation(async (...parts: string[]) => parts.join('/'));
});

afterEach(() => {
  restoreWindow();
});

describe('saveImageAs：桌面端另存为', () => {
  it('非桌面运行时直接拒绝且不解析媒体', async () => {
    await expect(saveImageAs({ source: 'base64://AAAA' })).rejects.toThrow('仅支持桌面端另存为');
    expect(fakeResolve).not.toHaveBeenCalled();
  });

  it('空源拒绝；解析失败抛解析错误', async () => {
    setTauriRuntime();
    await expect(saveImageAs({ source: '   ' })).rejects.toThrow('不支持的媒体来源');
    fakeResolve.mockResolvedValue({ status: 'failed', kind: 'image', error: '媒体解析失败' });
    await expect(saveImageAs({ source: 'https://x/a.png' })).rejects.toThrow('媒体解析失败');
    expect(fakeDialogSave).not.toHaveBeenCalled();
  });

  it('保存对话框默认路径=图片目录+净化展示名；选定路径后调用 saveMediaCopy 并返回结果', async () => {
    setTauriRuntime();
    fakeDialogSave.mockResolvedValue('C:/Users/me/Pictures/我的图 片.png');
    fakeSaveMediaCopy.mockResolvedValue({ path: 'C:/Users/me/Pictures/我的图 片.png', fileName: '我的图 片.png' });

    const result = await saveImageAs({
      source: 'base64://AAAA',
      instanceId: 'inst-1',
      fileName: '我的图 片',
    });

    expect(fakeResolve).toHaveBeenCalledWith('base64://AAAA', { kind: 'image', instanceId: 'inst-1' });
    const dialogOpts = fakeDialogSave.mock.calls[0][0] as Record<string, unknown>;
    expect(dialogOpts.defaultPath).toBe('C:/Users/me/Pictures/我的图 片.png');
    expect(dialogOpts.filters).toEqual([{ name: '图片', extensions: ['png'] }]);
    expect(fakeSaveMediaCopy).toHaveBeenCalledWith('base64://AAAA', {
      kind: 'image',
      destPath: 'C:/Users/me/Pictures/我的图 片.png',
      instanceId: 'inst-1',
      fileName: '我的图 片',
    });
    expect(result).toEqual({
      saved: true,
      path: 'C:/Users/me/Pictures/我的图 片.png',
      fileName: '我的图 片.png',
    });
  });

  it('用户取消对话框 → canceled=true，且不调用 saveMediaCopy', async () => {
    setTauriRuntime();
    fakeDialogSave.mockResolvedValue(null);
    const result = await saveImageAs({ source: 'https://cdn.example.com/pics/shot.webp?token=x' });
    expect(result).toEqual({ saved: false, canceled: true });
    expect(fakeSaveMediaCopy).not.toHaveBeenCalled();
    const dialogOpts = fakeDialogSave.mock.calls[0][0] as Record<string, unknown>;
    expect(dialogOpts.defaultPath).toBe('C:/Users/me/Pictures/shot.webp');
    expect(dialogOpts.filters).toEqual([{ name: '图片', extensions: ['webp'] }]);
  });

  it('图片目录/路径拼接不可用时回落裸建议文件名', async () => {
    setTauriRuntime();
    fakePictureDir.mockRejectedValue(new Error('no picture dir'));
    fakeDialogSave.mockResolvedValue(null);
    await saveImageAs({ source: 'base64://AAAA', fileName: 'demo.png' });
    const dialogOpts = fakeDialogSave.mock.calls[0][0] as Record<string, unknown>;
    expect(dialogOpts.defaultPath).toBe('demo.png');
  });
});
