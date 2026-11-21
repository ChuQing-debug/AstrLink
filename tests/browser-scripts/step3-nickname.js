// 向导第 2→3 步：填昵称 → 下一步 → 截图第 3 步
export default async () => {
  const { saveShot, getTab } = await (await import('./lib.js')).setup();
  const tab = await getTab();
  const nick = tab.playwright.getByRole('textbox', { name: '昵称' });
  if ((await nick.count()) !== 1) throw new Error('昵称输入框定位失败');
  await nick.fill('验收工程师');
  await tab.playwright.getByRole('button', { name: '下一步' }).click();
  await tab.playwright.waitForTimeout(400);
  const shot = await tab.screenshot();
  const p = await saveShot('t1_wizard_step3_avatar.png', shot);
  await nodeRepl.emitImage(shot);
  return p + '\n' + (await tab.playwright.domSnapshot());
};
