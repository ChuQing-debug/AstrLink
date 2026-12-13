/**
 * English dictionary: keys are the Simplified Chinese source copy.
 * Sentence case for UI text; proper nouns (AstrLink / AstrBot / OneBot /
 * WebSocket / WS / AGPL-3.0) stay untranslated. Counted nouns use functions
 * instead of a plural-rule library.
 */
import type { Dictionary } from './types';

export const en: Dictionary = {
  // Main navigation
  消息: 'Messages',
  动态流: 'Feed',
  联系人: 'Contacts',
  实例: 'Instances',
  设置: 'Settings',
  主导航: 'Main navigation',
  '{label}（后续里程碑开放）': '{label} (coming in a later milestone)',
  '{label}（有新版本）': '{label} (update available)',
  个人资料: 'Profile',
  配置虚拟身份: 'Set up virtual identity',

  // Settings shell
  通用: 'General',
  数据: 'Data',
  关于: 'About',
  '外观、语言与消息偏好': 'Appearance, language, and message preferences',
  本地数据清理与重置: 'Local data cleanup and reset',
  更新与版本信息: 'Updates and version information',
  '应用设置：通用、数据与关于': 'App settings: General, Data, and About',
  关闭设置: 'Close settings',
  设置分类: 'Settings categories',

  // General settings
  外观: 'Appearance',
  '深浅色跟随主题 token，切换即时生效': 'Light and dark follow the theme tokens and apply instantly',
  主题模式: 'Theme mode',
  浅色: 'Light',
  深色: 'Dark',
  跟随系统: 'System',
  语言: 'Language',
  界面显示语言: 'Interface display language',
  界面语言: 'Interface language',
  输出模式: 'Output mode',
  '默认 = 消息到达后直接完整显示；流式 = 新到达的接收消息逐字显示':
    'Default = show messages in full as soon as they arrive; Streaming = type out new received messages character by character',
  默认: 'Default',
  流式: 'Streaming',
  通信传输模式: 'Transport mode',
  '与 AstrBot 的消息通道': 'Message channel with AstrBot',
  'OneBot v11 反向 WS；当前唯一传输方式': 'OneBot v11 reverse WS; the only transport currently supported',
  只读: 'Read-only',

  // About
  'AstrLink 是一个为 AstrBot 提供可视化对话界面的桌面客户端，让你在一个窗口里管理多个实例、联系人与群聊。':
    'AstrLink is a desktop client that gives AstrBot a visual conversation interface, letting you manage multiple instances, contacts, and group chats in one window.',
  '本项目基于 AGPL-3.0 协议开源。': 'This project is open source under the AGPL-3.0 license.',
  版本: 'Version',

  // Chat
  群聊: 'Group chat',
  私聊: 'Direct message',
  消息列表: 'Message list',
  '还没有消息，打个招呼吧': 'No messages yet — say hello!',
  '加载历史消息…': 'Loading earlier messages…',
  没有更早的消息了: 'No earlier messages',
  一条消息已撤回: 'A message was recalled',
  发送中: 'Sending',
  发送失败: 'Failed to send',
  '发送失败 · 点击重发': 'Failed to send · Click to retry',
  重新发送: 'Resend',
  '重新发送：{preview}': 'Resend: {preview}',
  '输入消息…（Enter 发送，Shift+Enter 换行）':
    'Type a message… (Enter to send, Shift+Enter for a new line)',
  '未连接实例，发送将失败（连接后可重发）':
    'Instance not connected; sending will fail (you can resend after connecting)',
  发送: 'Send',
  群成员提及: 'Group member mentions',
  无匹配成员: 'No matching members',
  '@全体成员': '@all',
  '[表情:{id}]': '[Emoji: {id}]',
  '[图片]': '[Image]',
  '[语音]': '[Voice]',
  '[引用回复]': '[Reply]',
  '[合并转发]': '[Forwarded chat]',
  还没有实例配置: 'No instances configured',
  前往实例管理: 'Go to instance management',
  暂无会话: 'No conversations',
  打开已有联系人或加入群聊后开始对话:
    'Open an existing contact or join a group chat to start talking',
  '来源实例：{name}': 'Source instance: {name}',
  '（无消息）': '(No messages)',
  '未读 {count} 条': (vars) =>
    `${vars.count} unread ${Number(vars.count) === 1 ? 'message' : 'messages'}`,
  聊天窗: 'Chat window',
  选择一个会话开始聊天: 'Select a conversation to start chatting',
  '多实例会话聚合展示；数据按实例隔离存储':
    'Conversations from all instances are aggregated; data is stored per instance',

  // Connection status
  未连接: 'Disconnected',
  连接中: 'Connecting',
  已连接: 'Connected',
  重连中: 'Reconnecting',
  连接失败: 'Connection failed',
  '{status} · 第 {count} 次': '{status} · attempt {count}',
  '{label}：{status}': '{label}: {status}',
  '{label}：{status} · 第 {count} 次': '{label}: {status} · attempt {count}',
  '{status}（{message}）': '{status} ({message})',
  '{label}：{status}（{message}）': '{label}: {status} ({message})',
  '{status} · 第 {count} 次（{message}）': '{status} · attempt {count} ({message})',
  '{label}：{status} · 第 {count} 次（{message}）':
    '{label}: {status} · attempt {count} ({message})',

  // Contacts
  好友: 'Friends',
  联系人分类: 'Contact categories',
  添加好友: 'Add friend',
  编辑好友: 'Edit friend',
  '修改实例「{instance}」中好友「{name}」的昵称与备注；账号 ID 不可修改':
    'Edit the nickname and remark of "{name}" in instance "{instance}"; the account ID cannot be changed',
  '将添加到实例「{instance}」；添加后自动建立私聊会话':
    'Will be added to instance "{instance}"; a direct conversation will be created automatically',
  昵称: 'Nickname',
  好友昵称: 'Friend nickname',
  头像: 'Avatar',
  选择头像: 'Choose avatar',
  移除: 'Remove',
  '可更换或移除头像；移除后即清空（≤ 2MB）':
    'You can change or remove the avatar; removing it clears it (≤ 2 MB)',
  '可设置头像（≤ 2MB）': 'You can set an avatar (≤ 2 MB)',
  '备注（可选）': 'Remark (optional)',
  '备注名（列表与会话优先显示）': 'Remark (shown first in lists and conversations)',
  '账号 ID': 'Account ID',
  '账号 ID 不可修改': 'The account ID cannot be changed',
  取消: 'Cancel',
  '保存中…': 'Saving…',
  '添加中…': 'Adding…',
  保存: 'Save',
  添加: 'Add',
  昵称不能为空: 'Nickname is required',
  '读取图片失败，请重试': 'Failed to read the image. Please try again.',
  '好友「{name}」资料已保存': 'Friend "{name}" was updated',
  '好友「{name}」已添加': 'Added friend "{name}"',
  '保存失败，请重试': 'Failed to save. Please try again.',
  '该 ID 已被其他联系人占用，请更换或重新生成':
    'This ID is already taken by another contact. Choose a different one or generate a new ID.',
  重新自动分配: 'Generate a new ID automatically',
  重新生成: 'Regenerate',
  '已自动分配，可自定义（1-20 位纯数字）':
    'Assigned automatically; you can customize it (1-20 digits)',
  群名称不能为空: 'Group name is required',
  '群聊「{name}」已创建，可在群详情中添加成员':
    'Group chat "{name}" created; you can add members in the group details',
  '创建失败，请重试': 'Failed to create. Please try again.',
  创建群聊: 'Create group',
  '将创建到实例「{instance}」；创建后在群详情中添加成员':
    'Will be created in instance "{instance}"; add members in the group details afterwards',
  群名称: 'Group name',
  群聊名称: 'Group chat name',
  群号: 'Group ID',
  '创建中…': 'Creating…',
  创建: 'Create',
  添加成员: 'Add members',
  '勾选联系人加入「{name}」': 'Select contacts to add to "{name}"',
  暂无可添加的联系人: 'No contacts available to add',
  '选择联系人 {name}': 'Select contact {name}',
  实例好友: 'Instance friend',
  陌生人: 'Stranger',
  '已向「{name}」添加 {count} 名成员': (vars) =>
    `Added ${vars.count} ${Number(vars.count) === 1 ? 'member' : 'members'} to "${vars.name}"`,
  '添加成员失败，请重试': 'Failed to add members. Please try again.',
  '添加（{count}）': 'Add ({count})',
  '编辑 {name}': 'Edit {name}',
  '删除 {name}': 'Delete {name}',
  '与 {name} 的会话': 'Conversation with {name}',
  删除好友: 'Delete friend',
  删除群聊: 'Delete group',
  '将删除好友「{name}」；其会话与聊天记录将保留，仅移除联系人条目。':
    'Friend "{name}" will be deleted; the conversation and chat history will be kept, and only the contact entry is removed.',
  '将删除群聊「{name}」及其成员列表；会话与聊天记录将保留。':
    'Group chat "{name}" and its member list will be deleted; the conversation and chat history will be kept.',
  '「{name}」已删除；会话与聊天记录已保留':
    '"{name}" deleted; the conversation and chat history were kept',
  '删除失败，请重试': 'Failed to delete. Please try again.',
  '删除中…': 'Deleting…',
  确认删除: 'Confirm delete',
  编辑群聊: 'Edit group',
  '修改群聊「{name}」的群名称与头像；群号不可修改':
    'Edit the name and avatar of group chat "{name}"; the group ID cannot be changed',
  群头像: 'Group avatar',
  群号不可修改: 'The group ID cannot be changed',
  '群聊「{name}」资料已保存': 'Group chat "{name}" was updated',
  群主: 'Owner',
  管理员: 'Admin',
  成员: 'Member',
  群成员加载失败: 'Failed to load group members',
  群详情: 'Group details',
  返回联系人列表: 'Back to contacts',
  '群号 {id}': 'Group ID {id}',
  群资料: 'Group info',
  '编辑 {name} 资料': 'Edit {name} info',
  编辑: 'Edit',
  成员数: 'Members',
  '群成员（{count}）': 'Members ({count})',
  '正在加载成员…': 'Loading members…',
  '暂无成员，点击右上角「添加成员」拉人':
    'No members yet. Use "Add members" at the top right to invite people.',
  本人: 'You',

  // Identity
  '账号 ID 需为 5-11 位数字（模拟身份仅保存在本地）':
    'The account ID must be 5-11 digits (the simulated identity is stored locally only)',
  '昵称最长 20 个字符': 'The nickname must be at most 20 characters',
  '请选择图片文件（PNG/JPG 等）': 'Please choose an image file (PNG/JPG, etc.)',
  '头像图片不能超过 2MB': 'The avatar image must be 2 MB or smaller',
  虚拟身份已保存: 'Virtual identity saved',
  修改虚拟身份: 'Edit virtual identity',
  '头像（可选）': 'Avatar (optional)',
  '虚拟身份是你在对话中的账号身份（消息发送者 ID/昵称/头像）；每个实例的机器人账号使用实例昵称与独立 ID，二者不会混用':
    "The virtual identity is the account you use in conversations (message sender ID/nickname/avatar); each instance's bot account uses the instance nickname and its own ID, and the two are never mixed up",
  '例如 10001（5-11 位数字）': 'For example, 10001 (5-11 digits)',
  '模拟身份仅保存在本地，用于消息展示与协议上报':
    'The simulated identity is stored locally only, used for message display and protocol reporting',
  会话中展示的名称: 'Name shown in conversations',
  '1-20 个字符；群聊中亦作为群名片兜底':
    '1-20 characters; also used as a group card fallback in group chats',
  选择图片: 'Choose image',
  移除头像: 'Remove avatar',
  '支持 PNG/JPG，≤ 2MB；可跳过': 'Supports PNG/JPG, ≤ 2 MB; can be skipped',
  上一步: 'Back',
  下一步: 'Next',
  完成: 'Finish',
  '你在对话中的展示身份；机器人身份由各实例独立配置，二者不会混用。':
    'The identity you display in conversations; bot identities are configured separately per instance, and the two are never mixed up.',
  '支持 PNG / JPG / WebP / GIF / AVIF，≤ 2MB': 'Supports PNG / JPG / WebP / GIF / AVIF, ≤ 2 MB',
  '1-20 个字符，必填': '1-20 characters, required',
  '账号 ID 已配置，不可修改。': 'The account ID is already set and cannot be changed.',
  个人资料已保存: 'Profile saved',

  // Contacts page
  '尚未配置虚拟身份，无法打开会话':
    'Virtual identity is not configured, so the conversation cannot be opened',
  打开会话失败: 'Failed to open the conversation',
  '用户{id}': 'User {id}',
  当前实例: 'Current instance',
  联系人列表: 'Contact list',
  '搜索昵称 / 备注 / ID': 'Search nickname, remark, or ID',
  '搜索群名 / 群号': 'Search group name or ID',
  搜索好友: 'Search friends',
  搜索群聊: 'Search group chats',
  '正在加载联系人…': 'Loading contacts…',
  无匹配好友: 'No matching friends',
  暂无好友: 'No friends yet',
  无匹配群聊: 'No matching group chats',
  暂无群聊: 'No group chats yet',
  选择一个好友开始聊天: 'Select a friend to start chatting',
  点击好友行直接打开聊天会话: 'Click a friend to open the conversation',
  点击右上角创建群聊: 'Click Create group at the top right',
  选择一个群查看资料与成员: 'Select a group to view its info and members',
  点击群行打开群资料与成员列表: 'Click a group to open its info and member list',

  // Common
  关闭: 'Close',

  // Counted nouns (plural via functions, no plural-rule library)
  '{count} 名成员': (vars) => `${vars.count} ${Number(vars.count) === 1 ? 'member' : 'members'}`,
};
