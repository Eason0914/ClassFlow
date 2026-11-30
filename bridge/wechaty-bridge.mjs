// ClassFlow ⇄ personal WeChat bridge (example, Phase 1: run on the same computer as the ClassFlow server).
//
// Log in with a SMALL WeChat account (the bot). From your MAIN account, send it messages like
// "今晚背 30 分钟单词" or "物理测验拿了 6/7"; the bot forwards them to ClassFlow and replies with the plan.
// Only senders on the ClassFlow whitelist get an answer — everything else is ignored.
//
//   npm i wechaty wechaty-puppet-wechat4u qrcode-terminal     # in this bridge/ folder, not in the app
//   CLASSFLOW_URL=http://127.0.0.1:3460 CLASSFLOW_SECRET=... node wechaty-bridge.mjs
//
// The puppet decides how the bot logs in. wechat4u (web protocol) is free but many accounts can't use it;
// paid iPad-protocol puppets are steadier. See docs/WECHAT.md for the risks of automating a personal account.
import { WechatyBuilder } from 'wechaty';
import qrcode from 'qrcode-terminal';

const CLASSFLOW_URL = process.env.CLASSFLOW_URL || 'http://127.0.0.1:3460';
const SECRET = process.env.CLASSFLOW_SECRET;
if (!SECRET) throw new Error('Set CLASSFLOW_SECRET (ClassFlow → 设置 → 微信桥接 → 共享密钥)');

const bot = WechatyBuilder.build({ name: 'classflow-bridge', puppet: process.env.WECHATY_PUPPET || 'wechaty-puppet-wechat4u' });

bot.on('scan', (code) => qrcode.generate(code, { small: true }));
bot.on('login', (user) => console.log(`[bridge] logged in as ${user.name()}`));
bot.on('message', async (msg) => {
  if (msg.self() || msg.room() || msg.type() !== bot.Message.Type.Text) return; // private text chats only
  const talker = msg.talker();
  const sender = (await talker.alias()) || talker.name(); // whitelist by remark name, falling back to nickname
  const text = msg.text().trim();
  if (!text) return;
  try {
    const res = await fetch(`${CLASSFLOW_URL}/api/wechat/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-classflow-secret': SECRET },
      body: JSON.stringify({ sender, text }),
    });
    if (res.status === 403) return; // not whitelisted: stay silent
    const body = await res.json();
    if (body.ok && body.reply) await msg.say(body.reply);
    else console.warn('[bridge] ClassFlow said', res.status, body);
  } catch (e) {
    console.warn('[bridge] ClassFlow unreachable', e);
  }
});

await bot.start();
