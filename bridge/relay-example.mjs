// Minimal relay for ANY bridge that can call a local HTTP endpoint or run a script per message
// (itchat-style Python bots, iPad-protocol relays, Shortcuts automations…).
//   node relay-example.mjs "我的大号" "周五前写物理 IA 初稿 4 小时"
const [sender, ...rest] = process.argv.slice(2);
const res = await fetch(`${process.env.CLASSFLOW_URL || 'http://127.0.0.1:3460'}/api/wechat/webhook`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-classflow-secret': process.env.CLASSFLOW_SECRET || '' },
  body: JSON.stringify({ sender, text: rest.join(' ') }),
});
console.log(res.status, await res.text());
