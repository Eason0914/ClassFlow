# 微信接入说明

ClassFlow 不直接登录微信。它只提供一个标准 webhook，任何"个人微信桥接"程序把收到的消息转发过来，再把回复发回去即可。webhook 和网页右侧的投稿箱走**同一套**对话处理逻辑，网页每 4 秒拉一次更新，所以从微信发的消息会自动出现在页面上。

```
你的大号 ──微信私聊──▶ 小号（桥接脚本登录）──HTTP POST──▶ ClassFlow /api/wechat/webhook
                                     ◀────── JSON {reply} ──────┘
```

## Webhook 约定

```
POST /api/wechat/webhook
Header: x-classflow-secret: <设置 → 微信桥接 → 共享密钥>
Body (JSON): { "sender": "我的大号", "text": "今晚背 30 分钟单词" }
```

- 发送者字段也接受 `from` / `talker` / `fromName` / `alias` / `remark` / `name`，消息字段也接受 `content` / `message` / `msg`，兼容常见桥接脚本的写法。
- 返回 `200 {"ok":true,"reply":"…","intents":[…]}`。把 `reply` 发回给发送者即可。
- 返回 `401`：密钥不对；`403`：发送者不在白名单（桥接脚本应当**不回复**）。
- 白名单写你大号的**备注名或微信号**，在 设置 → 微信桥接 里修改；也可以首次启动时用 `.env` 里的 `CLASSFLOW_WECHAT_WHITELIST` 预设。

自测：

```bash
CLASSFLOW_SECRET=<共享密钥> ./bridge/test-webhook.sh "我的大号" "物理测验拿了 6/7"
```

设置页里的「发送模拟消息」也会让服务器真的向自己的 webhook 发一次 HTTP 请求，走完整流程。

## Phase 1：本地跑通

1. `npm run start`（或 `npm run dev`）启动 ClassFlow，默认 `http://127.0.0.1:3460`。
2. 在 `bridge/` 目录单独安装桥接依赖：`npm i wechaty wechaty-puppet-wechat4u qrcode-terminal`。
3. `CLASSFLOW_SECRET=<共享密钥> node bridge/wechaty-bridge.mjs`，用**小号**扫码登录。
4. 用大号给小号发消息，看到回复就通了。

`wechaty-puppet-wechat4u` 用的是网页版协议，免费，但很多账号已经无法登录网页版；登录不了时，需要换成付费的 iPad 协议 puppet（设置 `WECHATY_PUPPET`），或者任何能"收到消息时调用 HTTP"的桥接工具配合 `bridge/relay-example.mjs`。

## Phase 2：上云接小号

- 在云服务器上运行 ClassFlow（`HOST=0.0.0.0`，`TZ` 设成你所在时区），用 Caddy / Nginx 加 HTTPS。
- **只对公网暴露两个路径**：`/api/wechat/webhook`（有密钥 + 白名单）和 `/api/calendar/export.ics`（有私密 token）。网页本身和其他 `/api/*` 没有登录系统，请放在反向代理的基本认证（Basic Auth）或 VPN / Tailscale 后面。
- 桥接脚本和服务器放在同一台机器上时，`CLASSFLOW_URL` 用 `http://127.0.0.1:3460`，webhook 就不用对公网开放。

## 风控提醒

用程序登录个人微信不是官方支持的用法，账号有被限制的风险。降低风险的做法：

- 用**单独注册的小号**做机器人，不要用大号；
- 只在私聊里回复白名单里的发送者，不进群、不加陌生人、不主动群发；
- 回复频率保持在"人"的节奏（一条消息一条回复）；
- 小号登录环境保持稳定，不要频繁换设备或 IP。
