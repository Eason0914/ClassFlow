import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.ts';
import { Store } from '../server/store.ts';
import { MON } from './helpers.ts';

function setup() {
  const store = new Store(':memory:');
  const c = store.config();
  c.wechat.secret = 'test-secret';
  c.wechat.whitelist = ['我的大号'];
  c.provider = 'none';
  store.saveConfig(c);
  const { app } = createApp(store, { clock: MON });
  return { app, store };
}

describe('WeChat webhook + calendar export', () => {
  it('rejects a wrong secret and non-whitelisted senders', async () => {
    const { app } = setup();
    await request(app).post('/api/wechat/webhook').send({ sender: '我的大号', text: 'hi' }).expect(401);
    await request(app).post('/api/wechat/webhook').set('x-classflow-secret', 'nope').send({ sender: '我的大号', text: 'hi' }).expect(401);
    await request(app).post('/api/wechat/webhook').set('x-classflow-secret', 'test-secret').send({ sender: '陌生人', text: '今晚背单词' }).expect(403);
  });

  it('runs the same chat pipeline as the page and the page sees the result', async () => {
    const { app } = setup();
    const before = (await request(app).get('/api/rev')).body.rev;
    const r = await request(app).post('/api/wechat/webhook').set('x-classflow-secret', 'test-secret').send({ talker: '我的大号', content: '物理测验拿了 6/7' }).expect(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.intents).toEqual(['grade']);
    expect(r.body.reply).toContain('Physics HL');
    const st = await request(app).get('/api/state').expect(200);
    expect(st.body.rev).toBeGreaterThan(before);
    expect(st.body.data.messages.at(-2)).toMatchObject({ channel: 'wechat', sender: '我的大号' });
    expect(st.body.server.keySet).toBeDefined();
    expect(JSON.stringify(st.body.server)).not.toContain('geminiKey');
  });

  it('serves export.ics only with the token, with 15-minute alarms', async () => {
    const { app, store } = setup();
    await request(app).get('/api/calendar/export.ics?token=wrong').expect(403);
    const res = await request(app).get(`/api/calendar/export.ics?token=${store.config().exportToken}`).expect(200);
    expect(res.headers['content-type']).toContain('text/calendar');
    expect(res.text).toContain('BEGIN:VCALENDAR');
    expect(res.text).toContain('TRIGGER:-PT15M');
    expect(res.text).toMatch(/RRULE:FREQ=WEEKLY/);
  });

  it('applies ops through POST /api/op', async () => {
    const { app } = setup();
    const st = (await request(app).get('/api/state')).body;
    const t = st.data.tasks.find((x: any) => x.status === 'pending');
    const r = await request(app).post('/api/op').send({ t: 'complete', taskId: t.id, actualMin: 42 }).expect(200);
    expect(r.body.data.tasks.find((x: any) => x.id === t.id).status).toBe('done');
    await request(app).post('/api/op').send({ t: 'moveBlock', blockId: 'missing', start: '', end: '' }).expect(422);
  });
});
