import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.ts';
import { Store } from '../server/store.ts';
import { MON } from './helpers.ts';

describe('desktop build + backup migration', () => {
  it('turns the WeChat webhook off and tells the UI it is the desktop app', async () => {
    const { app } = createApp(new Store(':memory:'), { clock: MON, features: { wechat: false, desktop: true } });
    await request(app).post('/api/wechat/webhook').set('x-classflow-secret', 'x').send({ sender: 'a', text: 'b' }).expect(404);
    const s = (await request(app).get('/api/server').expect(200)).body.server;
    expect(s).toMatchObject({ desktop: true, wechatEnabled: false });
    const r = await request(app).post('/api/chat').send({ text: '今晚背 30 分钟单词' }).expect(200);
    expect(r.body.reply).toContain('背单词');
  });

  it('moves a notebook from one install to another through a backup file', async () => {
    const a = createApp(new Store(':memory:'), { clock: MON }).app;
    await request(a).post('/api/chat').send({ text: '周五前写物理 IA 结论部分 2 小时' }).expect(200);
    await request(a).put('/api/doodles').send({ key: 'riso-2026-11-30', strokes: [{ c: '#ff48b0', w: 5, s: 1, p: [0.1, 0.1, 0.2, 0.2] }] }).expect(200);
    const backup = (await request(a).get('/api/backup').expect(200)).body;
    expect(backup.format).toBe('classflow-backup');

    const b = createApp(new Store(':memory:'), { clock: MON, features: { wechat: false, desktop: true } }).app;
    await request(b).post('/api/restore').send({ nope: true }).expect(422);
    const r = await request(b).post('/api/restore').send(backup).expect(200);
    expect(r.body.message).toContain('已恢复备份');
    const st = (await request(b).get('/api/state')).body;
    expect(st.data.tasks.some((t: any) => t.title.includes('物理 IA 结论'))).toBe(true);
    expect(st.doodles['riso-2026-11-30']).toHaveLength(1);
  });
});
