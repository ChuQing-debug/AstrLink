/**
 * 虚拟身份写路径单测（settings-dialog，2026-12-13）：
 * 账号 ID 只允许首次设置——Tauri（node:sqlite fake driver）与 Mock 双适配器同语义。
 * - 首次保存成功（无身份 → 写 ID）；
 * - 已有身份：同 ID 改昵称/头像成功；
 * - 已有身份：传入不同 ID 抛 Error('账号 ID 已配置，不可修改')，库/内存保持原值。
 * 无任何真实凭据。
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { useLocaleStore } from '@/lib/i18n';
import { createMockServices } from '@/services/adapters/mock';
import { createTauriServices } from '@/services/adapters/tauri';
import { makeSqliteDriver } from '../helpers/fake-server';

// 身份写路径错误文案随界面语言本地化：单测固定 zh-CN，避免依赖宿主语言。
beforeEach(() => {
  useLocaleStore.setState({ mode: 'zh-CN', locale: 'zh-CN' });
});

const ID = '100234';
const NEW_ID = '99999';
const AVATAR = 'data:image/png;base64,iVBORw0KGgo=';

describe('Tauri 虚拟身份写路径：账号 ID 首次设置后不可修改', () => {
  it('首次保存成功；同 ID 改昵称/头像成功；改 ID 抛错且库不变', async () => {
    const driver = makeSqliteDriver();
    const services = createTauriServices({
      db: driver,
      wsFactory: () => Promise.reject(new Error('本文件用例不建连')),
    });

    // 首次配置：允许写入账号 ID
    await services.contacts.saveVirtualIdentity({ qqNumber: ID, nickname: '首次昵称' });
    expect(await services.contacts.getVirtualIdentity()).toEqual({ qqNumber: ID, nickname: '首次昵称' });

    // 同 ID 更新昵称/头像：允许
    await services.contacts.saveVirtualIdentity({ qqNumber: ID, nickname: '新昵称', avatarPath: AVATAR });
    expect(await services.contacts.getVirtualIdentity()).toEqual({
      qqNumber: ID,
      nickname: '新昵称',
      avatarPath: AVATAR,
    });

    // 改账号 ID：服务层拒绝，且库中 ID/昵称/头像保持原值
    await expect(
      services.contacts.saveVirtualIdentity({ qqNumber: NEW_ID, nickname: '篡改' }),
    ).rejects.toThrow('账号 ID 已配置，不可修改');
    const rows = await driver.select<{ qq_number: string; nickname: string; avatar_path: string | null }>(
      'SELECT qq_number, nickname, avatar_path FROM virtual_identity WHERE id = 1',
    );
    expect(rows).toEqual([{ qq_number: ID, nickname: '新昵称', avatar_path: AVATAR }]);
  });
});

describe('Mock 虚拟身份写路径：账号 ID 首次设置后不可修改', () => {
  it('首次保存成功；同 ID 改昵称/头像成功；改 ID 抛错且内存不变', async () => {
    const mock = createMockServices();
    // 重置到「未配置身份」初始态（seed 世界预置了一个身份）
    await mock.data.resetApp();
    expect(await mock.contacts.getVirtualIdentity()).toBeNull();

    // 首次配置：允许写入账号 ID
    await mock.contacts.saveVirtualIdentity({ qqNumber: ID, nickname: '首次昵称' });
    expect(await mock.contacts.getVirtualIdentity()).toEqual({ qqNumber: ID, nickname: '首次昵称' });

    // 同 ID 更新昵称/头像：允许
    await mock.contacts.saveVirtualIdentity({ qqNumber: ID, nickname: '新昵称', avatarPath: AVATAR });
    expect(await mock.contacts.getVirtualIdentity()).toEqual({
      qqNumber: ID,
      nickname: '新昵称',
      avatarPath: AVATAR,
    });

    // 改账号 ID：服务层拒绝，且内存身份保持原值
    await expect(
      mock.contacts.saveVirtualIdentity({ qqNumber: NEW_ID, nickname: '篡改' }),
    ).rejects.toThrow('账号 ID 已配置，不可修改');
    expect(await mock.contacts.getVirtualIdentity()).toEqual({
      qqNumber: ID,
      nickname: '新昵称',
      avatarPath: AVATAR,
    });
  });
});
