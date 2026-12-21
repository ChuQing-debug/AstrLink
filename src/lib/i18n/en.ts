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
  后台与通知: 'Background & notifications',
  '允许后台运行：开启后关闭窗口时隐藏到系统托盘并继续接收新消息；关闭时关闭窗口即退出程序':
    'Allow running in background: when on, closing the window hides it to the system tray and keeps receiving messages; when off, closing the window exits the app',
  允许后台运行: 'Allow running in background',
  '关闭窗口后仍在后台运行并接收新消息（显示系统托盘，默认关闭）':
    'Keep running in the background and receiving new messages after closing the window (shows a system tray icon; off by default)',
  显示主窗口: 'Show main window',
  退出: 'Exit',
  '新消息：{name}': 'New message: {name}',
  通信传输模式: 'Transport mode',
  '与 AstrBot 的消息通道': 'Message channel with AstrBot',
  'OneBot v11 反向 WS；当前唯一传输方式': 'OneBot v11 reverse WS; the only transport currently supported',
  只读: 'Read-only',

  // About
  'AstrLink 是一个为 AstrBot 提供可视化对话界面的桌面客户端，让你在一个窗口里管理多个实例、联系人与群聊。':
    'AstrLink is a desktop client that gives AstrBot a visual conversation interface, letting you manage multiple instances, contacts, and group chats in one window.',
  '本项目基于 AGPL-3.0 协议开源。': 'This project is open source under the AGPL-3.0 license.',
  版本: 'Version',
  反馈渠道: 'Feedback',
  'QQ群:': 'QQ group: ',
  '在系统浏览器中打开入群链接': 'Open the group invite in your system browser',
  '打开反馈群 {id}': (vars) => `Open feedback group ${vars.id}`,
  '无法打开入群链接，请手动在浏览器访问反馈群':
    'Could not open the invite link. Please visit the feedback group manually in your browser.',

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
  '[表情]': '[Emoji]',
  '[未知消息]': '[Unknown message]',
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

  // Date & relative time
  刚刚: 'Just now',
  昨天: 'Yesterday',
  '今天 {time}': 'Today {time}',
  '昨天 {time}': 'Yesterday {time}',
  '{count}分钟前': (vars) => `${vars.count} min ago`,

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
  '仅支持 PNG、JPG、WebP、GIF、AVIF 格式的位图图片（不支持 SVG）':
    'Only bitmap images in PNG, JPG, WebP, GIF, or AVIF format are supported (SVG is not supported)',
  '图片格式校验未通过，请重新选择标准位图文件':
    'Image format validation failed. Please choose a standard bitmap file.',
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
  删除好友: 'Delete friend',
  '解散 {name}': 'Disband {name}',
  解散群聊: 'Disband group',
  '将删除好友「{name}」；其会话与聊天记录将保留，仅移除联系人条目。':
    'Friend "{name}" will be deleted; the conversation and chat history will be kept, and only the contact entry is removed.',
  '将解散群聊「{name}」：移除群与成员列表，并删除该群在消息列表中的会话与聊天记录。':
    'Group chat "{name}" will be disbanded: the group and its member list are removed, and its conversation and chat history are deleted from the message list.',
  '「{name}」已删除；会话与聊天记录已保留':
    '"{name}" deleted; the conversation and chat history were kept',
  '群聊「{name}」已解散': 'Group chat "{name}" disbanded',
  '群聊「{name}」已解散；退群请求未成功：{reason}':
    'Group chat "{name}" disbanded locally; the leave-group request failed: {reason}',
  '解散失败，请重试': 'Failed to disband. Please try again.',
  '解散中…': 'Disbanding…',
  确认解散: 'Confirm disband',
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
  '群人数 {count}': 'Group member count {count}',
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
  '搜索昵称 / 备注 / ID': 'Search name / remark / ID',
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

  // Instances
  实例管理: 'Instances',
  新建实例: 'New instance',
  新建第一个实例: 'Create your first instance',
  一键连接: 'Connect all',  '连接中…': 'Connecting…',
  '已连接 {count} 个实例': (vars) =>
    `Connected ${vars.count} ${Number(vars.count) === 1 ? 'instance' : 'instances'}`,
  '{count} 个实例': (vars) => `${vars.count} instances`,
  '该群已接入 {count} 个实例的机器人': (vars) =>
    `${vars.count} instances' bots are in this group`,
  '连接完成：成功 {ok} 个，失败 {fail} 个': (vars) =>
    `Finished: ${vars.ok} connected, ${vars.fail} failed`,
  没有已启用的实例: 'No enabled instances',
  全部实例均已连接: 'All instances are already connected',
  未命名实例: 'Unnamed instance',
  '每个实例对应一条与 AstrBot 的反向 WS 连接；多个实例可同时连接，会话聚合展示':
    'Each instance is a reverse WS connection to AstrBot; multiple instances can be connected at the same time, with conversations shown together',
  '连接抖动演示：连接后于控制台执行':
    'Connection flap demo: after connecting, run this in the console',
  可观察重连态: 'to observe the reconnect state',
  '请先在设置中配置虚拟身份': 'Set up a virtual identity in Settings first',
  '打开 AstrBot 会话失败': 'Failed to open the AstrBot conversation',
  '实例「{name}」已删除': 'Instance "{name}" deleted',
  删除失败: 'Delete failed',
  删除实例: 'Delete instance',
  '将删除实例「{name}」及其会话与消息记录，此操作不可恢复。':
    'Instance "{name}" will be deleted along with its conversations and message history. This cannot be undone.',
  活跃: 'Active',
  '心跳 {seconds}s · token {status}': 'Heartbeat {seconds}s · token {status}',
  已配置: 'Configured',
  未配置: 'Not configured',
  '重连第 {count} 次': 'Reconnect attempt {count}',
  启用: 'Enable',
  连接: 'Connect',
  断开: 'Disconnect',
  聊天: 'Chat',
  删除: 'Delete',
  '与 {name} 的 AstrBot 聊天': 'Chat with {name} on AstrBot',
  '实例「{name}」已启用': 'Instance "{name}" enabled',
  '实例「{name}」已停用': 'Instance "{name}" disabled',
  操作失败: 'Operation failed',
  '已连接「{name}」': 'Connected to "{name}"',
  '实例「{name}」已保存': 'Instance "{name}" saved',
  编辑实例: 'Edit instance',
  实例名称: 'Instance name',
  '例如 本机 AstrBot': 'For example, Local AstrBot',
  'WS 地址': 'WS address',
  'ws://127.0.0.1:6199（路径可省略）': 'ws://127.0.0.1:6199 (path optional)',
  '不填路径时自动补 /ws（AstrBot 默认反向 WS 路径）':
    'If the path is omitted, /ws is added automatically (the default AstrBot reverse WS path)',
  '公网地址建议使用 wss:// 加密连接，防止凭据与聊天内容泄露；仍可继续使用 ws:// 保存并连接。':
    'For public addresses, use an encrypted wss:// connection to prevent credentials and chat content from leaking; you can still save and connect with ws://.',
  'access_token（可选）': 'access_token (optional)',
  '留空保持原 token 不变': 'Leave blank to keep the current token',
  '远端实例必填；本机可留空': 'Required for remote instances; leave blank for local ones',
  '永不明文回显；编辑时留空即沿用原值':
    'Never shown in plain text; leave blank when editing to keep the current value',
  '心跳间隔（秒）': 'Heartbeat interval (seconds)',
  '机器人昵称（可选）': 'Bot nickname (optional)',
  'AstrBot 机器人昵称（会话展示与协议登录信息；默认 AstrBot）':
    'AstrBot bot nickname (shown in conversations and protocol login; defaults to AstrBot)',
  '机器人昵称/头像：内置实例好友的默认资料（联系人页自定义后以自定义为准）；头像 ≤ 2MB':
    'Bot nickname/avatar: the default profile of the built-in instance friend (custom values on the Contacts page take precedence); avatar ≤ 2 MB',
  测试连接: 'Test connection',
  保存并继续新建: 'Save and create another',
  实例名称不能为空: 'Instance name is required',
  '实例名称最长 20 个字符': 'The instance name must be at most 20 characters',
  'WS 地址不能为空': 'WS address is required',
  'WS 地址必须以 ws:// 或 wss:// 开头，例如 ws://127.0.0.1:6199':
    'The WS address must start with ws:// or wss://, for example ws://127.0.0.1:6199',
  '心跳间隔需为 1-3600 的整数（秒）':
    'The heartbeat interval must be an integer from 1 to 3600 (seconds)',
  '远端实例必须配置 access_token': 'Remote instances must have an access_token',
  '测试连接成功：{detail}': 'Connection test succeeded: {detail}',
  '测试连接失败：{detail}': 'Connection test failed: {detail}',
  测试连接失败: 'Connection test failed',
  '一条反向 WS 连接配置；本机免 token，局域网可用 ws://，公网建议 wss:// + access_token':
    'A reverse WS connection configuration; no token is required locally, ws:// works on a LAN, and wss:// + access_token is recommended over the internet',

  // Service-layer errors (connection / transport / store)
  'WS 地址必须以 ws:// 或 wss:// 开头：{url}': 'The WS address must start with ws:// or wss://: {url}',
  'WS 地址格式无效：{url}': 'Invalid WS address format: {url}',
  '机器人账号 ID 必须为 5-20 位数字': 'The bot account ID must be 5-20 digits',
  连接已被手动断开: 'The connection was disconnected manually',
  '连接失败：{message}': 'Connection failed: {message}',
  连接已断开: 'Connection disconnected',
  '连接失败：{raw}': 'Connection failed: {raw}',
  '服务端拒绝握手（HTTP 状态异常）：请检查 ws_url、access_token、X-Self-ID 头是否正确（{raw}）':
    'The server rejected the handshake (unexpected HTTP status): check whether ws_url, access_token, and the X-Self-ID header are correct ({raw})',
  '连接被拒绝：AstrBot 未启动或地址/端口错误（{raw}）':
    'Connection refused: AstrBot is not running, or the address/port is wrong ({raw})',
  '连接超时：服务端无响应（{raw}）': 'Connection timed out: the server did not respond ({raw})',
  '连接已关闭（code={code}{reason}）': 'Connection closed (code={code}{reason})',
  '连接已关闭，发送失败': 'Connection is closed; send failed',
  未知: 'unknown',
  '尚未配置虚拟身份（账号 ID），请先完成虚拟身份向导':
    'Virtual identity (account ID) is not configured; complete the virtual identity setup first',
  '尚未配置虚拟身份（账号 ID），请先完成虚拟身份向导再拨测':
    'Virtual identity (account ID) is not configured; complete the virtual identity setup before testing the connection',
  '连接超时（{seconds}s 内未完成握手）': 'Connection timed out (handshake not completed within {seconds}s)',
  '握手成功（耗时 {ms}ms），lifecycle.connect 已上报':
    'Handshake succeeded (took {ms}ms); lifecycle.connect reported',
  '连接失败（耗时 {ms}ms）：{message}': 'Connection failed (took {ms}ms): {message}',

  // Service-layer errors (contacts / sessions)
  '账号 ID 已配置，不可修改': 'The account ID is already set and cannot be changed',
  '账号 ID 必须为 1-20 位纯数字：{id}': 'The account ID must be 1-20 digits: {id}',
  '账号 ID {id} 为系统保留值，不可用于虚拟联系人':
    'Account ID {id} is reserved and cannot be used for a virtual contact',
  '账号 ID 自动分配失败：连续随机碰撞（请重试）':
    'Failed to allocate an account ID automatically: repeated random collisions (please retry)',
  '账号 ID {id} 已登记为陌生人，暂不支持转为好友':
    'Account ID {id} is registered as a stranger and cannot be converted to a friend yet',
  '好友保存失败（账号 ID={id}）': 'Failed to save the friend (account ID={id})',
  '内置实例好友不存在，请重新保存实例后再编辑':
    'The built-in instance friend does not exist; save the instance again before editing',
  '内置实例好友保存失败': 'Failed to save the built-in instance friend',
  'AstrBot 为内置联系人，不可删除': 'AstrBot is a built-in contact and cannot be deleted',
  '群号必须为 1-20 位纯数字：{id}': 'The group ID must be 1-20 digits: {id}',
  '群不存在：{id}': 'Group does not exist: {id}',
  '成员账号 ID 必须为 1-20 位纯数字：{id}': 'The member account ID must be 1-20 digits: {id}',
  '已存在连接相同地址与端口的实例「{name}」，请直接编辑该实例或更换地址/端口':
    'An instance connecting to the same address and port already exists ("{name}"); edit that instance or use a different address/port',
  '机器人账号 ID 不能使用系统保留值 {id}': 'The bot account ID cannot use the reserved value {id}',
  '机器人账号 ID 不能与虚拟身份（用户账号）相同':
    'The bot account ID cannot be the same as the virtual identity (user account)',
  '机器人账号 ID {id} 已被实例「{name}」使用': 'Bot account ID {id} is already used by instance "{name}"',
  'ensureSession: 对端标识非法（应为纯数字字符串）':
    'ensureSession: invalid peer identifier (must be a numeric string)',
  'ensureSession: 会话创建失败（peer={peerId}）': 'ensureSession: failed to create the conversation (peer={peerId})',
  '会话不存在：{sessionId}': 'Conversation does not exist: {sessionId}',
  '[内容解析失败]': '[Failed to parse content]',
  '[消息已撤回]': '[Message recalled]',

  // Data settings
  '运行缓存（媒体/图片缓存）': 'Runtime cache (media/image cache)',
  '聊天记录（消息、会话、合并转发存档与群管日志）':
    'Chat history (messages, conversations, forwarded chat archives, and group management logs)',
  '联系人数据（手动好友、群与群成员；内置实例好友保留）':
    'Contact data (manual friends, groups, and group members; built-in instance friends are kept)',
  已删除所选数据: 'Selected data deleted',
  '删除失败：{message}': 'Delete failed: {message}',
  应用已重置: 'App reset',
  '重置失败：{message}': 'Reset failed: {message}',
  '读取中…': 'Loading…',
  数据管理: 'Data management',
  '选择需要删除的本地数据；删除后不可恢复（运行缓存仅清媒体/图片缓存）':
    'Select the local data to delete; this cannot be undone (Runtime cache only clears media/image caches)',
  运行缓存: 'Runtime cache',
  '媒体/图片缓存，不影响聊天记录与联系人':
    'Media/image cache; chat history and contacts are not affected',
  聊天记录: 'Chat history',
  '全部实例的消息、会话、合并转发存档与群管日志':
    'Messages, conversations, forwarded chat archives, and group management logs from all instances',
  联系人数据: 'Contact data',
  '手动好友、群与群成员资料；内置实例好友保留，会话与历史保留':
    'Profiles of manual friends, groups, and group members; built-in instance friends, conversations, and history are kept',
  勾选需要删除的数据: 'Select the data to delete',
  删除选中数据: 'Delete selected data',
  重置应用: 'Reset app',
  '清空全部本地数据与偏好（实例、虚拟身份、聊天记录、联系人、缓存与界面偏好），恢复到首次启动状态。':
    'Clear all local data and preferences (instances, virtual identity, chat history, contacts, caches, and UI preferences) and restore the first-launch state.',
  '删除所选数据？': 'Delete selected data?',
  '以下本地数据将被永久删除，且无法恢复：':
    'The following local data will be permanently deleted and cannot be recovered:',
  '正在删除…': 'Deleting…',
  '重置应用？': 'Reset app?',
  '此操作将永久清空全部本地数据与偏好，并恢复到首次启动状态（需要重新配置虚拟身份与实例）：':
    'This will permanently clear all local data and preferences and restore the first-launch state (you will need to configure your virtual identity and instances again):',
  实例配置与虚拟身份: 'Instance configurations and virtual identity',
  全部聊天记录与联系人数据: 'All chat history and contact data',
  '运行缓存与界面偏好（主题、输出模式）': 'Runtime cache and UI preferences (theme, output mode)',
  我已知晓此操作不可恢复: 'I understand that this cannot be undone',
  '正在重置…': 'Resetting…',
  确认重置: 'Confirm reset',

  // Updates
  更新: 'Updates',
  '从 GitHub Releases 检查并安装新版本；自动更新仅使用 Inno Setup 安装包。':
    'Check for and install new versions from GitHub Releases; automatic updates only use the Inno Setup installer.',
  接收测试版更新: 'Receive beta updates',
  '开启后包含 alpha / beta 预发布版本；默认仅检查正式版。':
    'When enabled, alpha / beta prereleases are included; by default only stable releases are checked.',
  '检查中…': 'Checking…',
  检查更新: 'Check for updates',
  '当前 v{version}': 'Current v{version}',
  更新包下载进度: 'Update download progress',
  取消下载: 'Cancel download',
  下载更新: 'Download update',
  '更新包 v{version} 已下载 · {size}': 'Update package v{version} downloaded · {size}',
  '正在安装…': 'Installing…',
  重启安装: 'Restart and install',
  打开发布页: 'Open releases page',
  '前往 GitHub Releases': 'Go to GitHub Releases',
  '（测试版）': '(beta)',
  已是最新版本: 'Up to date',
  仓库暂无可用版本: 'No releases available in the repository',
  '该版本没有可用的 Windows 安装包，请到发布页手动下载':
    'This version has no Windows installer available; download it manually from the releases page',
  '该版本缺少完整性校验信息，已阻止自动更新，请到发布页手动下载':
    'This version is missing integrity verification information, so automatic updates are blocked; download it manually from the releases page',
  暂无可自动更新的版本: 'No version available for automatic update',
  '检查更新失败：{message}': 'Failed to check for updates: {message}',
  '正在检查更新…': 'Checking for updates…',
  '当前为测试版，正式渠道暂无更新':
    'You are on a beta build, and the stable channel has no updates',
  '当前为测试版，正式渠道暂无更新（最新 v{version}）':
    'You are on a beta build, and the stable channel has no updates (latest v{version})',
  '已是最新版本（v{version}）': 'Up to date (v{version})',
  '发现新版本 v{version}': 'New version v{version} available',
  发现新版本: 'New version available',
  '正在下载 v{version}…': 'Downloading v{version}…',
  '正在下载…': 'Downloading…',
  '已下载 v{version}，等待安装': 'v{version} downloaded, ready to install',
  更新已下载: 'Update downloaded',
  '正在启动安装程序…': 'Starting the installer…',
  检查更新失败: 'Failed to check for updates',
  '上次检查：{time}': 'Last checked: {time}',
  尚未检查: 'Not checked yet',
  '发现新版本 v{version}（测试版）': 'New version v{version} available (beta)',
  '当前版本 v{version}。下载完成后可选择立即重启安装或稍后处理。':
    'Current version v{version}. After downloading, you can restart and install immediately or handle it later.',
  '（该版本未提供更新说明）': '(No release notes were provided for this version)',
  稍后: 'Later',
  '更新已下载 · v{version}': 'Update downloaded · v{version}',
  '安装包已通过 SHA-256 校验。点击「立即重启安装」会断开当前连接并关闭应用，安装完成后自动重启。':
    'The installer has passed SHA-256 verification. Choosing "Restart and install now" disconnects the current connection and closes the app; it restarts automatically after installation.',
  立即重启安装: 'Restart and install now',
  '更新包 v{version} 已下载': 'Update package v{version} downloaded',
  '下载更新失败：{message}': 'Failed to download the update: {message}',
  '启动安装程序失败：{message}': 'Failed to start the installer: {message}',
  已取消下载: 'Download cancelled',
  '正在取消下载…': 'Cancelling download…',
  '无法打开外部链接，请手动访问 GitHub Releases':
    'Unable to open the external link. Please visit GitHub Releases manually',
  已有更新包正在下载: 'An update package is already downloading',
  '没有待下载的更新，请先检查更新': 'No update available to download. Please check for updates first',
  'GitHub API 请求受限（可能触发限流），请稍后再试，或打开发布页手动下载':
    'GitHub API rate limit reached. Please try again later or download manually from the releases page',
  '远程服务返回错误（HTTP {status}）': 'Remote server returned an error (HTTP {status})',
  远程服务返回错误: 'Remote server returned an error',
  '无法连接 GitHub：{detail}': 'Unable to connect to GitHub: {detail}',
  '无法连接 GitHub': 'Unable to connect to GitHub',
  '解析 GitHub 版本信息失败': 'Failed to parse GitHub release metadata',
  未知更新渠道: 'Unknown update channel',
  版本号无效: 'Invalid version number',
  更新包文件名不合法: 'Invalid update package file name',
  更新包下载地址不在允许范围内: 'Update download URL is not allowed',
  '更新包体积超出安全上限，已中止下载': 'Update package exceeds the maximum allowed size; download aborted',
  '更新包大小与发布信息不一致，已删除下载文件':
    'Downloaded update size does not match release metadata; file removed',
  '更新包 SHA-256 校验失败，已删除损坏文件，请重新下载':
    'Update SHA-256 verification failed; corrupted file removed, please download again',
  '下载更新包中断：{detail}': 'Update download interrupted: {detail}',
  下载更新包中断: 'Update download interrupted',
  没有已下载的更新包: 'No downloaded update package found',
  '更新包路径无效或文件已丢失，请重新下载':
    'Update package path is invalid or missing; please download again',
  启动安装程序失败: 'Failed to start the installer',
  '更新器读写失败：{detail}': 'Updater I/O error: {detail}',
  更新器读写失败: 'Updater I/O error',
  'Mock 更新说明（{channel}）': 'Mock release notes ({channel})',
  测试版: 'beta',
  正式版: 'stable',
  '· 模拟检查更新与下载进度': '· Simulates update checks and download progress',
  '· 浏览器环境不执行真实安装': '· Real installation is not performed in the browser',
  '浏览器演示环境不支持安装更新，请在桌面版中使用':
    'The browser demo does not support installing updates; please use the desktop app',

  // Title bar
  最小化: 'Minimize',
  '最大化/还原': 'Maximize or restore',

  // Common
  关闭: 'Close',
  我: 'Me',
  滚动到开头: 'Scroll to start',
  滚动到结尾: 'Scroll to end',

  // Counted nouns (plural via functions, no plural-rule library)
  '{count} 名成员': (vars) => `${vars.count} ${Number(vars.count) === 1 ? 'member' : 'members'}`,
  '{count} 项 · {size}': (vars) =>
    `${vars.count} ${Number(vars.count) === 1 ? 'item' : 'items'} · ${vars.size}`,
  '{messages} 条消息 · {sessions} 个会话': (vars) =>
    `${vars.messages} ${Number(vars.messages) === 1 ? 'message' : 'messages'} · ${vars.sessions} ${
      Number(vars.sessions) === 1 ? 'conversation' : 'conversations'
    }`,
  '{contacts} 位联系人 · {groups} 个群 · {members} 名群成员': (vars) =>
    `${vars.contacts} ${Number(vars.contacts) === 1 ? 'contact' : 'contacts'} · ${vars.groups} ${
      Number(vars.groups) === 1 ? 'group' : 'groups'
    } · ${vars.members} ${Number(vars.members) === 1 ? 'member' : 'members'}`,
  '已选择 {count} 项': (vars) =>
    `${vars.count} ${Number(vars.count) === 1 ? 'item' : 'items'} selected`,

  // 数据根目录（0.5.7）
  数据根目录: 'Data root directory',
  '聊天记录、联系人、实例配置等全部本地数据的存放位置':
    'Where all local data (chat history, contacts, instance settings) is stored',
  当前路径: 'Current path',
  修改路径: 'Change path',
  恢复默认路径: 'Restore default path',
  '修改路径会把现有数据复制到新目录并自动重启应用；原目录数据保留作备份，可自行删除。':
    'Changing the path copies existing data to the new directory and restarts the app automatically; data in the original directory is kept as a backup and can be deleted manually.',
  选择新的数据根目录: 'Choose a new data root directory',
  '修改数据根目录？': 'Change data root directory?',
  '将把全部现有数据复制到新目录，并在完成后自动重启应用：':
    'All existing data will be copied to the new directory, and the app will restart automatically afterwards:',
  '新路径：': 'New path:',
  '默认路径：': 'Default path:',
  '现有数据（聊天记录、联系人、实例配置等）将复制到新目录':
    'Existing data (chat history, contacts, instance settings, etc.) will be copied to the new directory',
  '原目录数据保留作备份，可自行删除':
    'Data in the original directory is kept as a backup and can be deleted manually',
  '若新目录已有同名数据文件，将自动改名为备份保留':
    'If the new directory already contains data files with the same names, they will be renamed as backups',
  '应用将自动重启以生效': 'The app will restart automatically to apply the change',
  '确认修改并重启': 'Confirm and restart',
  '正在迁移数据…': 'Migrating data…',
  '数据根目录已修改，正在重启应用…': 'Data root directory changed; restarting the app…',
  '修改失败：{message}': 'Change failed: {message}',
  '应用即将重启以恢复数据连接…': 'The app will restart shortly to restore the data connection…',
  '恢复默认数据目录？': 'Restore default data directory?',
  '将把全部数据复制回默认目录并自动重启应用：':
    'All data will be copied back to the default directory, and the app will restart automatically afterwards:',
  '自定义目录中的数据将复制回默认目录':
    'Data in the custom directory will be copied back to the default directory',
  '自定义目录数据保留作备份，可自行删除':
    'Data in the custom directory is kept as a backup and can be deleted manually',
  '确认恢复并重启': 'Confirm and restart',
  '正在恢复默认目录…': 'Restoring default directory…',
  '数据目录已恢复默认，正在重启应用…': 'Data directory restored to default; restarting the app…',
  '恢复失败：{message}': 'Restore failed: {message}',

  // 媒体与引用（0.5.3-beta）
  图片无法加载: 'Failed to load the image',
  语音无法播放: 'Voice cannot be played',
  引用消息不可用: 'Quoted message is unavailable',
  原消息已撤回: 'The original message was recalled',
  引用消息: 'Quoted message',
  引用: 'Quote',
  取消引用: 'Cancel quote',
  '引用 {name}：{preview}': (vars) => 'Quote ' + vars.name + ': ' + vars.preview,
  '图片不能超过 1.5MB': 'The image cannot exceed 1.5 MB',
  '请选择位图图片（PNG/JPG/WebP/GIF/AVIF）': 'Please choose a raster image (PNG/JPG/WebP/GIF/AVIF)',
  '远端实例未配置访问令牌，无法读取 file:// 资源':
    'The remote instance has no access token configured; cannot read the file:// resource',
  不支持的媒体来源: 'Unsupported media source',
  播放: 'Play',
  暂停: 'Pause',
  语音: 'Voice',
  图片: 'Image',
  发送图片: 'Send image',
  '（收到图片）': '(image received)',
  '（收到语音）': '(voice received)',
  'mock 不支持网络/本地文件媒体': 'Mock does not support network or local-file media',
  无法识别的媒体格式: 'Unrecognized media format',
  媒体数据格式无效: 'Invalid media data format',
  媒体地址格式无效: 'Invalid media address format',
  文件路径不能为空: 'File path cannot be empty',
  '缺少实例信息，无法读取 file:// 资源': 'Missing instance information; cannot read the file:// resource',
  '实例不存在，无法读取 file:// 资源': 'The instance does not exist; cannot read the file:// resource',
  '实例地址无效，无法构造媒体代理地址': 'Invalid instance address; cannot build the media proxy URL',
  媒体解析失败: 'Failed to resolve the media',
  读取媒体缓存失败: 'Failed to read the media cache',
  不支持的媒体类型: 'Unsupported media type',
  '图片不存在或无法读取': 'The image does not exist or cannot be read',
  '图片参数缺失或非法': 'Image parameter is missing or invalid',
  添加图片: 'Add image',
  移除图片: 'Remove image',
  图片附件: 'Image attachment',
  重试: 'Retry',
  上一张: 'Previous',
  下一张: 'Next',
  图片查看器: 'Image viewer',
  '第 {index} 张，共 {total} 张': '{index} of {total}',
  图片加载中: 'Loading image',

  // 拖拽收发与附件（拖入本地文件 / 拖出保存到桌面）
  仅支持图片或音频文件: 'Only image or audio files are supported',
  '音频不能超过 1.5MB': 'The audio cannot exceed 1.5 MB',
  '仅支持 MP3、WAV、SILK 音频': 'Only MP3, WAV and SILK audio are supported',
  '文件不能超过 1.5MB': 'The file cannot exceed 1.5 MB',
  '最多添加 {max} 个附件': 'You can add up to {max} attachments',
  待发附件: 'Pending attachments',
  移除附件: 'Remove attachment',
  松开以添加图片或音频: 'Drop to add images or audio',
  '部分文件未添加：{message}': 'Some files were not added: {message}',
  不能发送文件夹: 'Folders cannot be sent',
  本地文件不存在: 'The local file does not exist',
  读取本地文件失败: 'Failed to read the local file',
  仅支持桌面端拖拽保存: 'Saving by drag and drop is only supported in the desktop app',
  'mock 不支持读取本地文件': 'Mock does not support reading local files',
  导出媒体文件失败: 'Failed to export the media file',
  无法保存到桌面: 'Failed to save to the desktop',
  拖拽保存: 'Drag to save',
  按住拖到桌面保存: 'Hold and drag to the desktop to save',
  '点击查看大图，按住拖到桌面保存': 'Click to open the viewer; hold and drag to the desktop to save',
  文件内容为空: 'The file is empty',
  '支持 PNG/JPG/WebP/GIF/AVIF 图片与 MP3/WAV/SILK 音频，单个不超过 1.5MB':
    'Supports PNG/JPG/WebP/GIF/AVIF images and MP3/WAV/SILK audio, up to 1.5 MB each',

  // 聊天页右键菜单（图片另存为）
  '图片另存为…': 'Save image as…',
  '图片已另存为：{name}': 'Image saved as: {name}',
  保存图片失败: 'Failed to save the image',
  仅支持桌面端另存为: 'Save as is only supported in the desktop app',
  保存路径不能为空: 'The save path cannot be empty',
  保存路径必须为绝对路径: 'The save path must be absolute',
  保存路径无效: 'Invalid save path',
  目标文件夹不存在: 'The destination folder does not exist',
  保存路径不能是文件夹: 'The save path cannot be a folder',
  不能覆盖缓存中的原文件: 'The cached source file cannot be overwritten',
  保存文件失败: 'Failed to save the file',

  // 聊天页右键菜单（群聊机器人头像）
  '@TA': '@mention',
  拉起私聊: 'Open private chat',

  // 聊天页右键菜单（会话列表：从当前页面移除显示）
  从当前页面移除显示: 'Remove from this page',
  '已从当前页面移除显示，可通过联系人或实例管理再次打开':
    'Removed from this page; open it again from Contacts or Instances',
  进入群聊: 'Open group chat',
};
