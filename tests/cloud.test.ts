import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createCloudApp } from '../server/app.ts';
import { AuthStore, backupCloudData, RateLimiter, UserWorkspacePool } from '../server/auth.ts';
import {
  normalizeParsedGrades,
  normalizeParsedTasks,
  normalizeParsedTimetable,
  parseGradeJson,
  parsePipeBundle,
  parsePipeGrades,
  parsePipeTimetable,
  parseTimetableJson,
  resolveAiTarget,
  splitTextIntoChunks,
  visionModelFor,
} from '../server/ai.ts';
import { activeOverlapIndices, applyElectiveChoice, buildConflictGroups } from '../artifact/src/lib/timetableConflicts.ts';
import { layoutOverlaps } from '../artifact-riso/src/schedule.tsx';
import { cloudDefaultConfig, Store } from '../server/store.ts';
import { isValidSubscriptionUrl } from '../server/ics.ts';
import { inferScale, scaleMax } from '../server/subjects.ts';
import { aiContext, classesIn, handleMessage } from '../artifact/src/engine.ts';
import { cloudInitialData } from '../artifact/src/model.ts';
import { addDays, startOfDay } from '../server/time.ts';
import { MON } from './helpers.ts';

function setupCloud(opts: { inviteCode?: string; maxUsers?: number; maxHits?: number } = {}) {
  const auth = new AuthStore(':memory:', 'test-session-secret');
  const pool = new UserWorkspacePool(':memory:', { clock: MON, defaultConfig: cloudDefaultConfig });
  const { app } = createCloudApp({
    auth,
    pool,
    inviteCode: opts.inviteCode ?? 'INVITE-2026',
    maxUsers: opts.maxUsers ?? 5,
    rateLimiter: new RateLimiter(opts.maxHits ?? 50, 60_000),
  });
  return { app, auth, pool };
}

const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_MODEL', 'CLASSFLOW_SHARED_BUDGET_USD', 'CLASSFLOW_MULTIUSER']) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe('cloud multi-user auth, isolation & security', () => {
  it('blocks unauthenticated API access while exposing /api/health and /api/auth/me', async () => {
    const { app } = setupCloud();
    const h = await request(app).get('/api/health').expect(200);
    expect(h.body).toEqual({ ok: true, mode: 'cloud', users: 0 });
    const me = await request(app).get('/api/auth/me').expect(200);
    expect(me.body).toEqual({ authRequired: true, user: null });

    await request(app).get('/api/state').expect(401);
    await request(app).post('/api/chat').send({ text: '今晚背单词' }).expect(401);
    await request(app).get('/api/backup').expect(401);
    await request(app).get('/api/calendar/export.ics').expect(401);
  });

  it('enforces invite code, max user cap, and complete per-user SQLite isolation', async () => {
    const { app } = setupCloud({ inviteCode: 'SECRET-CODE', maxUsers: 2 });

    await request(app).post('/api/auth/register').send({ inviteCode: 'WRONG', username: 'Alice', password: 'password123' }).expect(403);

    const alice = request.agent(app);
    const r1 = await alice.post('/api/auth/register').send({ inviteCode: 'SECRET-CODE', username: 'Alice', password: 'password123' }).expect(201);
    expect(r1.body.user.username).toBe('Alice');

    // Alice adds a private task and doodle
    await alice.post('/api/chat').send({ text: '周五前写 Alice 专属物理论文 2 小时' }).expect(200);
    await alice.put('/api/doodles').send({ key: 'riso-2026-11-30', strokes: [{ c: '#ff48b0', w: 5, s: 1, p: [0.1, 0.1] }] }).expect(200);

    // Second user registers with a Chinese nickname
    const ming = request.agent(app);
    const r2 = await ming.post('/api/auth/register').send({ inviteCode: 'SECRET-CODE', username: '小明', password: 'password456' }).expect(201);
    expect(r2.body.user.username).toBe('小明');

    // Third user blocked by maxUsers = 2
    await request(app).post('/api/auth/register').send({ inviteCode: 'SECRET-CODE', username: 'Third', password: 'password789' }).expect(403);

    // Verify Alice's task and doodle do NOT exist in 小明's workspace
    const aliceState = (await alice.get('/api/state').expect(200)).body;
    const mingState = (await ming.get('/api/state').expect(200)).body;
    expect(aliceState.data.tasks.some((t: any) => t.title.includes('Alice 专属物理论文'))).toBe(true);
    expect(mingState.data.tasks.some((t: any) => t.title.includes('Alice 专属物理论文'))).toBe(false);
    expect(aliceState.doodles['riso-2026-11-30']).toHaveLength(1);
    expect(mingState.doodles['riso-2026-11-30']).toBeUndefined();

    // WeChat webhook is disabled; authenticated .ics download works
    await alice.post('/api/wechat/webhook').set('x-classflow-secret', 'x').send({ sender: 'a', text: 'b' }).expect(404);
    expect(aliceState.server.cloud).toBe(true);
    expect(aliceState.server.wechatEnabled).toBe(false);
    expect(aliceState.server.calendarSubscribe).toBe(false);
    const ics = await alice.get('/api/calendar/export.ics').expect(200);
    expect(ics.text).toContain('BEGIN:VCALENDAR');
  });

  it('revokes old sessions on password change and supports logout/login', async () => {
    const { app } = setupCloud();
    const device1 = request.agent(app);
    const device2 = request.agent(app);

    await device1.post('/api/auth/register').send({ inviteCode: 'INVITE-2026', username: 'Eason', password: 'oldpassword' }).expect(201);
    await device2.post('/api/auth/login').send({ username: 'eason', password: 'oldpassword' }).expect(200);
    await device2.get('/api/rev').expect(200);

    // Change password on device 1 -> device 2's cookie must be rejected
    await device1.post('/api/auth/password').send({ oldPassword: 'wrong', newPassword: 'newpassword' }).expect(400);
    await device1.post('/api/auth/password').send({ oldPassword: 'oldpassword', newPassword: 'newpassword' }).expect(200);
    await device1.get('/api/rev').expect(200);
    await device2.get('/api/rev').expect(401);

    // Logout clears session
    await device1.post('/api/auth/logout').expect(200);
    await device1.get('/api/rev').expect(401);
  });

  it('rate-limits brute force login attempts', async () => {
    const { app } = setupCloud({ maxHits: 3 });
    await request(app).post('/api/auth/login').send({ username: 'nobody', password: '1' }).expect(401);
    await request(app).post('/api/auth/login').send({ username: 'nobody', password: '2' }).expect(401);
    await request(app).post('/api/auth/login').send({ username: 'nobody', password: '3' }).expect(401);
    await request(app).post('/api/auth/login').send({ username: 'nobody', password: '4' }).expect(429);
  });

  it('enforces shared DeepSeek budget cap and prevents shared API key exfiltration to custom base URLs', async () => {
    process.env.CLASSFLOW_MULTIUSER = '1';
    process.env.OPENAI_API_KEY = 'sk-server-shared-secret';
    process.env.OPENAI_BASE_URL = 'https://api.deepseek.com/v1';
    process.env.OPENAI_MODEL = 'deepseek-flash';
    process.env.CLASSFLOW_SHARED_BUDGET_USD = '2';

    const { app } = setupCloud();
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ inviteCode: 'INVITE-2026', username: 'Bob', password: 'password123' }).expect(201);

    // Even if user attempts to raise budget to $999, effectiveBudgetUsd stays capped at $2 on shared key
    const r1 = await agent.put('/api/server').send({ budgetUsd: 999, openaiModel: 'deepseek-reasoner' }).expect(200);
    expect(r1.body.server.sharedAi.active).toBe(true);
    expect(r1.body.server.effectiveBudgetUsd).toBe(2);
    expect(r1.body.server.openaiModel).toBe('deepseek-flash');

    // If user points openaiBaseUrl to a custom server without setting their own key, server key MUST NOT be used
    const cfg = cloudDefaultConfig();
    cfg.openaiBaseUrl = 'https://evil.example/v1';
    cfg.openaiKey = '';
    const evilResolved = resolveAiTarget(cfg);
    expect(evilResolved.key).toBe('');
    expect(evilResolved.usingSharedKey).toBe(false);

    // If user provides their own key, custom URL & budget unlock
    const r2 = await agent.put('/api/server').send({ openaiBaseUrl: 'https://openrouter.ai/api/v1', openaiModel: 'openai/gpt-4.1-mini', openaiKey: 'sk-user-own', budgetUsd: 15 }).expect(200);
    expect(r2.body.server.sharedAi.active).toBe(false);
    expect(r2.body.server.personalKeySet.openai).toBe(true);
    expect(r2.body.server.effectiveBudgetUsd).toBe(15);

    // One-click revert to shared DeepSeek
    const r3 = await agent.put('/api/server').send({ useSharedAi: true }).expect(200);
    expect(r3.body.server.sharedAi.active).toBe(true);
    expect(r3.body.server.personalKeySet.openai).toBe(false);
    expect(r3.body.server.effectiveBudgetUsd).toBe(2);

    // Blocks private SSRF URLs in cloud mode
    expect(isValidSubscriptionUrl('http://127.0.0.1:3000/secret')).toBe(false);
    expect(isValidSubscriptionUrl('http://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isValidSubscriptionUrl('webcal://school.managebac.cn/student/calendar/test.ics')).toBe(true);
  });

  it('hot-backups auth.db and user SQLite files with VACUUM INTO and prunes old snapshots', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-backup-'));
    try {
      const dataDir = path.join(tmp, 'data');
      const backupDir = path.join(tmp, 'backups');
      const auth = new AuthStore(path.join(dataDir, 'auth.db'), 'secret');
      const user = auth.register('TestUser', 'password123');
      const userStore = new Store(path.join(dataDir, 'users', `${user.id}.db`), cloudDefaultConfig);
      userStore.saveConfig(userStore.config());

      // Seed an old snapshot directory that should be pruned
      fs.mkdirSync(path.join(backupDir, '2020-01-01'), { recursive: true });

      const res = backupCloudData(dataDir, backupDir, 14);
      expect(res.files).toContain('auth.db');
      expect(res.files).toContain(path.join('users', `${user.id}.db`));
      expect(res.pruned).toContain('2020-01-01');
      expect(fs.existsSync(path.join(res.snapshotDir, 'auth.db'))).toBe(true);
      expect(fs.existsSync(path.join(backupDir, '2020-01-01'))).toBe(false);

      userStore.db.close();
      auth.db.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('starts cloud users with clean AP workspace (no IB demo clutter), supports wipeTasks & AI timetable import', async () => {
    const { app } = setupCloud();
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ inviteCode: 'INVITE-2026', username: 'APStudent', password: 'password123' }).expect(201);

    // Brand new cloud user starts clean with AP curriculum, zero demo tasks, and onboarding enabled
    const st0 = (await agent.get('/api/state').expect(200)).body;
    expect(st0.data.demo).toBe(false);
    expect(st0.data.tasks).toHaveLength(0);
    expect(st0.data.courses).toHaveLength(0);
    expect(st0.data.settings.curriculum).toBe('ap');
    expect(st0.data.settings.needsOnboarding).toBe(true);
    expect(st0.data.settings.subjects.some((s: any) => s.name === 'AP Calculus BC')).toBe(true);

    // Completing onboarding persists needsOnboarding=false and saves sleep/wake settings
    const ob = await agent
      .post('/api/op')
      .send({ t: 'completeOnboarding', curriculum: 'ap', sleepStart: '23:30', wakeTime: '06:45' })
      .expect(200);
    expect(ob.body.data.settings.needsOnboarding).toBe(false);
    expect(ob.body.data.settings.sleepStart).toBe('23:30');
    expect(ob.body.data.settings.wakeTime).toBe('06:45');
    const stAfterOb = (await agent.get('/api/state').expect(200)).body;
    expect(stAfterOb.data.settings.needsOnboarding).toBe(false);

    // Importing timetable replaces school courses, auto-adds custom AP subjects, and keeps school classes non-external (blue)
    const imp = await agent
      .post('/api/op')
      .send({
        t: 'importTimetable',
        replaceSchool: true,
        courses: [
          { title: 'AP Calculus BC', subject: 'AP Calculus BC', weekday: 1, start: '08:00', end: '09:15', location: 'Room 201', kind: 'school' },
          { title: 'AP Art History', subject: 'AP Art History', weekday: 3, start: '10:00', end: '11:15', location: 'Art 102', kind: 'school' },
        ],
      })
      .expect(200);
    expect(imp.body.data.courses).toHaveLength(2);
    expect(imp.body.data.courses[0].kind).toBe('school');
    expect(imp.body.data.settings.subjects.some((s: any) => s.name === 'AP Art History')).toBe(true);

    // Add task + grade, then wipeTasks clears only tasks (keeps imported timetable)
    await agent.post('/api/chat').send({ text: '今晚写 AP 微积分作业 1 小时' }).expect(200);
    await agent.post('/api/op').send({ t: 'addGrade', subject: 'AP Calculus BC', score: 5, max: 5, note: 'AP 模考' }).expect(200);
    const wipedTasks = (await agent.post('/api/op').send({ t: 'wipeTasks' }).expect(200)).body;
    expect(wipedTasks.data.tasks).toHaveLength(0);
    expect(wipedTasks.data.blocks).toHaveLength(0);
    expect(wipedTasks.data.courses).toHaveLength(2);
    expect(wipedTasks.data.grades).toHaveLength(1);
    expect(wipedTasks.data.grades[0].scale).toBe('ap');

    // DeepSeek vision routing & timetable normalization
    process.env.CLASSFLOW_MULTIUSER = '1';
    process.env.OPENAI_API_KEY = 'sk-test';
    process.env.OPENAI_BASE_URL = 'https://api.deepseek.com/v1';
    process.env.OPENAI_MODEL = 'deepseek-chat';
    const resolved = resolveAiTarget(cloudDefaultConfig());
    expect(visionModelFor(resolved)).toBe('deepseek-flash');

    const norm = normalizeParsedTimetable({
      courses: [
        { title: 'AP Physics C', subject: 'AP Physics C', weekday: 2, start: '8:05', end: '9:20', location: 'Lab 3' },
        { title: 'AP Physics C', subject: 'AP Physics C', weekday: 2, start: '08:05', end: '09:20', location: 'Lab 3' }, // dup
        { title: 'Bad Row', weekday: 1, start: '10:00', end: '09:00' }, // invalid
      ],
    });
    expect(norm).toEqual([{ title: 'AP Physics C', subject: 'AP Physics C', weekday: 2, start: '08:05', end: '09:20', location: 'Lab 3', kind: 'school' }]);
    expect(inferScale(5, 5)).toBe('ap');
    expect(scaleMax('ap')).toBe(5);

    // Resilient JSON recovery: missing comma between objects, trailing comma, and truncated tail
    const missingComma = `{"courses":[{"title":"AP Calc","subject":"AP Calculus BC","weekday":1,"start":"08:00","end":"09:00","location":"","kind":"school"}\n{"title":"AP Chem","subject":"AP Chemistry","weekday":2,"start":"09:15","end":"10:15","location":"B2","kind":"school",}]}`;
    const rec1 = parseTimetableJson(missingComma);
    expect(rec1.recovered).toBe(true);
    expect(normalizeParsedTimetable(rec1.data)).toHaveLength(2);

    const truncated = `{"courses":[{"title":"AP Calc","subject":"AP Calculus BC","weekday":1,"start":"08:00","end":"09:00","location":"","kind":"school"},{"title":"AP Phys","subject":"AP Physics C","weekday":1,"start":"09:10","end":"10:10","location":"","kind":"school"},{"title":"Cut Off","weekday":5,"start":"14:`;
    const rec2 = parseTimetableJson(truncated);
    expect(rec2.recovered).toBe(true);
    expect(normalizeParsedTimetable(rec2.data)).toHaveLength(2);
  });

  it('lets chatbox AI edit, batch-update, delete, and single-day-cancel timetable classes', async () => {
    const now = MON(); // Mon 2026-11-30
    let d = cloudInitialData(now);
    d.courses = [
      { id: 'c_calc_mon', title: 'AP Calculus BC', subject: 'AP Calculus BC', weekday: 1, start: '08:00', end: '09:15', location: 'R201', kind: 'school', createdVia: 'import' },
      { id: 'c_phys_mon', title: 'AP Physics C', subject: 'AP Physics C', weekday: 1, start: '09:30', end: '10:45', location: 'Lab 1', kind: 'school', createdVia: 'import' },
      { id: 'c_phys_wed', title: 'AP Physics C', subject: 'AP Physics C', weekday: 3, start: '13:30', end: '14:45', location: 'Lab 1', kind: 'school', createdVia: 'import' },
      { id: 'c_pe_fri', title: 'PE', subject: 'PE', weekday: 5, start: '15:00', end: '16:15', location: 'Gym', kind: 'school', createdVia: 'import' },
    ];

    // aiContext exposes exact weekly course IDs to the LLM
    const ctx = aiContext(d, now);
    expect(ctx).toContain('[c_calc_mon] 周一 08:00-09:15 AP Calculus BC');
    expect(ctx).toContain('[c_pe_fri] 周五 15:00-16:15 PE');

    // 1. Update time & room by courseId + batch-update all AP Physics rooms
    const r1 = await handleMessage(d, '把周一微积分改到08:15-09:20，所有物理课教室改到Lab 3', {
      now,
      channel: 'app',
      sender: null,
      ai: async () => ({
        intents: [
          { type: 'update_course', courseId: 'c_calc_mon', start: '08:15', end: '09:20', location: 'R305' },
          { type: 'update_course', matchTitle: 'AP Physics C', allMatching: true, location: 'Lab 3' },
        ],
        tokensIn: 10,
        tokensOut: 10,
        provider: 'openai',
      }),
    });
    d = r1.data;
    expect(d.courses.find((c) => c.id === 'c_calc_mon')).toMatchObject({ start: '08:15', end: '09:20', location: 'R305' });
    expect(d.courses.filter((c) => c.subject === 'AP Physics C').every((c) => c.location === 'Lab 3')).toBe(true);

    // 2. Single-day cancellation (2026-12-02 Wed) leaves next week (2026-12-09 Wed) intact
    const r2 = await handleMessage(d, '这周三物理课停课', {
      now,
      channel: 'app',
      sender: null,
      ai: async () => ({
        intents: [{ type: 'delete_course', courseId: 'c_phys_wed', date: '2026-12-02' }],
        tokensIn: 10,
        tokensOut: 10,
        provider: 'openai',
      }),
    });
    d = r2.data;
    const wed1 = classesIn(d, startOfDay(new Date(2026, 11, 2)), addDays(startOfDay(new Date(2026, 11, 2)), 1));
    const wed2 = classesIn(d, startOfDay(new Date(2026, 11, 9)), addDays(startOfDay(new Date(2026, 11, 9)), 1));
    expect(wed1.some((c) => c.title === 'AP Physics C')).toBe(false);
    expect(wed2.some((c) => c.title === 'AP Physics C')).toBe(true);

    // 3. Permanent delete of weekly PE + add a new school class (kind='school' -> external: false)
    const r3 = await handleMessage(d, '删掉周五PE，改成每周五15:00-16:15 AP Art History 校内课', {
      now,
      channel: 'app',
      sender: null,
      ai: async () => ({
        intents: [
          { type: 'delete_course', courseId: 'c_pe_fri' },
          { type: 'add_course', title: 'AP Art History', subject: 'AP Art History', recurring: true, weekday: 5, start: '15:00', end: '16:15', location: 'Art 201', kind: 'school' },
        ],
        tokensIn: 10,
        tokensOut: 10,
        provider: 'openai',
      }),
    });
    d = r3.data;
    expect(d.courses.some((c) => c.id === 'c_pe_fri')).toBe(false);
    const added = d.courses.find((c) => c.title === 'AP Art History');
    expect(added).toMatchObject({ weekday: 5, start: '15:00', end: '16:15', kind: 'school', location: 'Art 201' });
    expect(d.settings.subjects.some((s) => s.name === 'AP Art History')).toBe(true);

    // 4. Add exams, verify aiContext exposes their IDs, then delete by eventId and batch delete_event + delete_task
    const r4 = await handleMessage(d, '周三物理月考，周五微积分月考', {
      now,
      channel: 'app',
      sender: null,
      ai: async () => ({
        intents: [
          { type: 'add_exam', title: '物理月考', subject: 'AP Physics C', date: '2026-12-02', start: '13:30', end: '14:45' },
          { type: 'add_exam', title: '微积分月考', subject: 'AP Calculus BC', date: '2026-12-04', start: '08:00', end: '09:15' },
        ],
        tokensIn: 10,
        tokensOut: 10,
        provider: 'openai',
      }),
    });
    d = r4.data;
    const examEvents = d.events.filter((e) => e.ddlType === 'exam');
    expect(examEvents).toHaveLength(2);
    const ctxWithExams = aiContext(d, now);
    expect(ctxWithExams).toContain(`[${examEvents[0].id}]`);
    expect(ctxWithExams).toContain('物理月考');

    // Remove first exam by exact ID, then batch-remove remaining exams
    const r5 = await handleMessage(d, '把物理月考去掉', {
      now,
      channel: 'app',
      sender: null,
      ai: async () => ({
        intents: [{ type: 'delete_event', eventId: examEvents[0].id }],
        tokensIn: 10,
        tokensOut: 10,
        provider: 'openai',
      }),
    });
    d = r5.data;
    expect(d.events.filter((e) => e.ddlType === 'exam')).toHaveLength(1);

    const r6 = await handleMessage(d, '把剩下的月考都删掉', {
      now,
      channel: 'app',
      sender: null,
      ai: async () => ({
        intents: [{ type: 'delete_event', ddlType: 'exam', allMatching: true }],
        tokensIn: 10,
        tokensOut: 10,
        provider: 'openai',
      }),
    });
    d = r6.data;
    expect(d.events.filter((e) => e.ddlType === 'exam')).toHaveLength(0);

    // Add a task and delete it via delete_task
    const r7 = await handleMessage(d, '今晚背 30 分钟单词', { now, channel: 'app', sender: null });
    d = r7.data;
    expect(d.tasks).toHaveLength(1);
    const r8 = await handleMessage(d, '删掉背单词任务', {
      now,
      channel: 'app',
      sender: null,
      ai: async () => ({
        intents: [{ type: 'delete_task', target: d.tasks[0].id }],
        tokensIn: 10,
        tokensOut: 10,
        provider: 'openai',
      }),
    });
    d = r8.data;
    expect(d.tasks).toHaveLength(0);
    expect(d.blocks).toHaveLength(0);
  });

  it('records SQLite undo snapshots and rolls back deleted courses via POST /api/undo and chatbox', async () => {
    const { app } = setupCloud();
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ inviteCode: 'INVITE-2026', username: 'UndoUser', password: 'password123' }).expect(201);

    // Import 2 school courses
    const imp = await agent
      .post('/api/op')
      .send({
        t: 'importTimetable',
        replaceSchool: true,
        courses: [
          { title: 'AP Calculus BC', subject: 'AP Calculus BC', weekday: 1, start: '08:00', end: '09:15', location: 'R201', kind: 'school' },
          { title: 'AP Physics C', subject: 'AP Physics C', weekday: 3, start: '10:00', end: '11:15', location: 'Lab 2', kind: 'school' },
        ],
      })
      .expect(200);
    expect(imp.body.data.courses).toHaveLength(2);
    const physId = imp.body.data.courses.find((c: any) => c.title === 'AP Physics C').id;

    // Delete Physics course via op, then undo via POST /api/undo
    const del = await agent.post('/api/op').send({ t: 'removeCourse', id: physId }).expect(200);
    expect(del.body.data.courses).toHaveLength(1);
    expect(del.body.server.history[0].label).toContain('删除每周固定课');

    const undone = await agent.post('/api/undo').send({}).expect(200);
    expect(undone.body.data.courses).toHaveLength(2);
    expect(undone.body.data.courses.some((c: any) => c.title === 'AP Physics C')).toBe(true);

    // Delete again, run a pure query (must NOT pollute history), then recover right from chatbox
    const del2 = await agent.post('/api/op').send({ t: 'removeCourse', id: physId }).expect(200);
    expect(del2.body.data.courses).toHaveLength(1);
    const histBeforeQuery = del2.body.server.history.length;

    const q = await agent.post('/api/chat').send({ text: '今天有什么安排？' }).expect(200);
    expect(q.body.server.history.length).toBe(histBeforeQuery);

    const chatUndo = await agent.post('/api/chat').send({ text: '恢复刚才删的课' }).expect(200);
    expect(chatUndo.body.reply).toContain('已回溯');
    expect(chatUndo.body.data.courses).toHaveLength(2);
    expect(chatUndo.body.data.courses.some((c: any) => c.title === 'AP Physics C')).toBe(true);
    // Chat messages are preserved
    expect(chatUndo.body.data.messages.some((m: any) => m.text === '恢复刚才删的课')).toBe(true);
  });

  it('packs overlapping events side-by-side and parses compact grid + pipe timetable formats', () => {
    const H = 60 * 60_000;
    const base = Date.UTC(2026, 11, 1, 0, 0);
    // Cluster 1: A (9-12), B (9-10), C (9-10), D (10:30-11:30 overlaps only A -> expands span=2)
    // Cluster 2: E (14-15 standalone -> full width cols=1)
    const layout = layoutOverlaps([
      { id: 'A', start: base + 9 * H, end: base + 12 * H },
      { id: 'B', start: base + 9 * H, end: base + 10 * H },
      { id: 'C', start: base + 9 * H, end: base + 10 * H },
      { id: 'D', start: base + 10.5 * H, end: base + 11.5 * H },
      { id: 'E', start: base + 14 * H, end: base + 15 * H },
    ]);
    expect(layout.get('A')).toEqual({ col: 0, cols: 3, span: 1 });
    expect(layout.get('B')).toEqual({ col: 1, cols: 3, span: 1 });
    expect(layout.get('C')).toEqual({ col: 2, cols: 3, span: 1 });
    expect(layout.get('D')).toEqual({ col: 1, cols: 3, span: 2 });
    expect(layout.get('E')).toEqual({ col: 0, cols: 1, span: 1 });

    // Compact periods + grid schema (with single period, merged 2-3 lab, and explicit time override)
    const gridExpanded = normalizeParsedTimetable({
      periods: [
        { p: '1', s: '08:00', e: '08:45' },
        { p: '2', s: '08:55', e: '09:40' },
        { p: '3', s: '09:50', e: '10:35' },
      ],
      grid: {
        '1': [
          { p: '1', t: 'AP Calculus BC', subj: 'AP Calculus BC', r: '204' },
          { p: '2-3', t: 'AP Physics Lab', subj: 'AP Physics C', r: 'Lab 2' },
        ],
        周五: [{ s: '16:00', e: '17:30', t: 'Robotics Club', r: 'Maker', k: 'external' }],
      },
    });
    expect(gridExpanded).toEqual([
      { title: 'AP Calculus BC', subject: 'AP Calculus BC', weekday: 1, start: '08:00', end: '08:45', location: '204', kind: 'school' },
      { title: 'AP Physics Lab', subject: 'AP Physics C', weekday: 1, start: '08:55', end: '10:35', location: 'Lab 2', kind: 'school' },
      { title: 'Robotics Club', subject: 'Robotics Club', weekday: 5, start: '16:00', end: '17:30', location: 'Maker', kind: 'external' },
    ]);

    // Plain pipe-separated fallback parser
    const piped = parsePipeTimetable(`
      周一 | 08:00-09:15 | AP Chemistry | Lab 1
      Tue | 10:00 - 11:15 | AP English Lang | Room 302
      周六 | 14:00-17:00 | SAT 模考课 | 新东方 | external
    `);
    expect(piped).toHaveLength(3);
    expect(piped[0]).toMatchObject({ weekday: 1, start: '08:00', end: '09:15', title: 'AP Chemistry', location: 'Lab 1', kind: 'school' });
    expect(piped[2]).toMatchObject({ weekday: 6, start: '14:00', end: '17:00', title: 'SAT 模考课', kind: 'external' });
  });

  it('normalizes ManageBac grades, imports with dedupe + weak-subject boosts, supports deleteGrade and undo', async () => {
    // 1. Parser normalization across %, fractions, letter grades, SAT, dates, extra-credit, and N/A skipping
    const norm = normalizeParsedGrades(
      {
        grades: [
          { d: 'Oct 18, 2026', subj: 'AP Calculus BC', s: '46/50', n: 'Unit 3 Test' },
          { d: '2026-10-25', subj: 'AP Calculus BC', s: '94%', n: 'Quiz 4' },
          { d: '10月30日', subj: '', s: 'A-', n: 'Term 1 Essay' },
          { d: '2026-11-02', subj: 'SAT', s: 1510, m: 1600, n: 'Practice 4' },
          { d: '2026-11-05', subj: 'AP Physics C', s: 102, m: 100, n: 'Extra Credit Lab' },
          { d: '2026-11-06', subj: 'AP Physics C', s: 'N/A', n: 'Not Submitted' },
        ],
      },
      { defaultDate: '2026-12-01', defaultSubject: 'AP English Lang' },
    );
    expect(norm).toEqual([
      { date: '2026-10-18', subject: 'AP Calculus BC', score: 46, max: 50, note: 'Unit 3 Test' },
      { date: '2026-10-25', subject: 'AP Calculus BC', score: 94, max: 100, note: 'Quiz 4' },
      { date: '2026-10-30', subject: 'AP English Lang', score: 91, max: 100, note: 'Term 1 Essay (A-)' },
      { date: '2026-11-02', subject: 'SAT', score: 1510, max: 1600, note: 'Practice 4' },
      { date: '2026-11-05', subject: 'AP Physics C', score: 102, max: 100, note: 'Extra Credit Lab' },
    ]);

    // 2. Fallback pipe parser + malformed JSON salvage
    const piped = parsePipeGrades(
      `
      2026-09-20 | AP Chemistry | 18/20 | Stoichiometry Quiz
      2026-10-12 | AP Art History | B+ | Renaissance Essay
    `,
      { defaultDate: '2026-12-01' },
    );
    expect(piped).toEqual([
      { date: '2026-09-20', subject: 'AP Chemistry', score: 18, max: 20, note: 'Stoichiometry Quiz' },
      { date: '2026-10-12', subject: 'AP Art History', score: 88, max: 100, note: 'Renaissance Essay (B+)' },
    ]);

    const salvaged = parseGradeJson('{"grades":[{"d":"2026-10-01","subj":"AP Physics C","s":82,"m":100,"n":"Unit 1"} {"d":"2026-10-15","subj":"AP Physics C","s":86,"m":100,"n":"Unit 2"');
    expect(salvaged.recovered).toBe(true);
    expect(normalizeParsedGrades(salvaged.data, { defaultDate: '2026-12-01' })).toHaveLength(1);

    // 3. Authenticated API guard + importGrades op with dedupe, custom AP subject, deleteGrade & undo
    const { app } = setupCloud();
    await request(app).post('/api/grades/parse').send({ text: 'AP Calc 95%' }).expect(401);

    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ inviteCode: 'INVITE-2026', username: 'MBStudent', password: 'password123' }).expect(201);
    await agent.post('/api/grades/parse').send({ text: '' }).expect(422);

    const imp1 = await agent
      .post('/api/op')
      .send({
        t: 'importGrades',
        replace: false,
        dedupe: true,
        grades: [
          { date: '2026-10-10', subject: 'AP Physics C', score: 38, max: 50, note: 'Unit 2 Test' },
          { date: '2026-10-20', subject: 'AP Art History', score: 93, max: 100, note: 'Midterm' },
        ],
      })
      .expect(200);
    expect(imp1.body.data.grades).toHaveLength(2);
    expect(imp1.body.data.grades[0].date).toBe('2026-10-10T12:00:00.000Z');
    expect(imp1.body.data.grades[0].source).toBe('import');
    expect(imp1.body.data.settings.subjects.some((s: any) => s.name === 'AP Art History')).toBe(true);
    expect(imp1.body.data.targets.find((t: any) => t.subject === 'AP Physics C')?.scale).toBe('percent');
    expect(imp1.body.server.history[0].label).toBe('导入成绩（2 条）');

    // Re-importing same rows skips duplicates automatically and only adds the new grade
    const imp2 = await agent
      .post('/api/op')
      .send({
        t: 'importGrades',
        replace: false,
        dedupe: true,
        grades: [
          { date: '2026-10-10', subject: 'AP Physics C', score: 38, max: 50, note: 'Unit 2 Test' },
          { date: '2026-11-01', subject: 'AP Physics C', score: 45, max: 50, note: 'Unit 3 Test' },
        ],
      })
      .expect(200);
    expect(imp2.body.data.grades).toHaveLength(3);
    expect(imp2.body.message).toContain('跳过 1 条重复');

    // Delete single grade and undo it
    const toDeleteId = imp2.body.data.grades[0].id;
    const del = await agent.post('/api/op').send({ t: 'deleteGrade', gradeId: toDeleteId }).expect(200);
    expect(del.body.data.grades).toHaveLength(2);

    const undoneDel = await agent.post('/api/undo').send({}).expect(200);
    expect(undoneDel.body.data.grades).toHaveLength(3);

    // Undo imp2 -> back to 2 grades
    const undoneImp2 = await agent.post('/api/undo').send({}).expect(200);
    expect(undoneImp2.body.data.grades).toHaveLength(2);
  });

  it('groups parallel elective tracks across the week and imports ManageBac tasks+exams+grades in one atomic bundle', async () => {
    // 1. Elective conflict grouping modeled on aSc Timetables master grade sheet
    const masterCourses = [
      // Physics 4-track on Mon & Wed P1-2
      { title: 'AP Phy1 C2', subject: 'AP Physics 1', weekday: 1, start: '08:00', end: '09:25', location: '412', kind: 'school' as const },
      { title: 'AP PhyC-M C2', subject: 'AP Physics C', weekday: 1, start: '08:00', end: '09:25', location: '413', kind: 'school' as const },
      { title: 'Phy C3', subject: 'Physics', weekday: 1, start: '08:00', end: '09:25', location: '414', kind: 'school' as const },
      { title: 'AP Phy1 C2', subject: 'AP Physics 1', weekday: 3, start: '08:00', end: '09:25', location: '412', kind: 'school' as const },
      { title: 'AP PhyC-M C2', subject: 'AP Physics C', weekday: 3, start: '08:00', end: '09:25', location: '413', kind: 'school' as const },
      { title: 'Phy C3', subject: 'Physics', weekday: 3, start: '08:00', end: '09:25', location: '414', kind: 'school' as const },
      // PE Boys vs Girls on Wed & Fri
      { title: 'Girls PE', subject: 'PE', weekday: 3, start: '12:40', end: '13:20', location: 'HS GYM2', kind: 'school' as const },
      { title: 'Boys PE', subject: 'PE', weekday: 3, start: '12:40', end: '13:20', location: 'HS GYM3', kind: 'school' as const },
      { title: 'Girls PE', subject: 'PE', weekday: 5, start: '14:20', end: '15:45', location: 'HS GYM2', kind: 'school' as const },
      { title: 'Boys PE', subject: 'PE', weekday: 5, start: '14:20', end: '15:45', location: 'HS GYM3', kind: 'school' as const },
      // Shared mandatory class (no conflict)
      { title: 'Class Meeting', subject: 'Class Meeting', weekday: 1, start: '11:10', end: '11:50', location: '', kind: 'school' as const },
    ];
    const groups = buildConflictGroups(masterCourses);
    expect(groups).toHaveLength(2);
    expect(groups[0].weekdays).toEqual([1, 3]);
    expect(groups[0].options.map((o) => o.title)).toContain('AP PhyC-M C2');
    expect(groups[1].weekdays).toEqual([3, 5]);

    let flags = masterCourses.map(() => true);
    expect(activeOverlapIndices(masterCourses, flags).size).toBe(10);
    flags = applyElectiveChoice(masterCourses, flags, groups[0], 'AP PhyC-M C2');
    flags = applyElectiveChoice(masterCourses, flags, groups[1], 'Boys PE');
    expect(activeOverlapIndices(masterCourses, flags).size).toBe(0);
    const chosen = masterCourses.filter((_, i) => flags[i]).map((c) => c.title);
    expect(chosen).toEqual(['AP PhyC-M C2', 'AP PhyC-M C2', 'Boys PE', 'Boys PE', 'Class Meeting']);

    // 2. Combined ManageBac pipe & task normalization
    const tasksNorm = normalizeParsedTasks(
      {
        tasks: [
          { t: 'Unit 4 Problem Set', subj: 'AP Calculus BC', dl: 'Dec 5, 2026 23:59', min: 60 },
          { t: 'Unit 4 Exam', subj: 'AP Physics C', dl: '2026-12-08' },
        ],
      },
      { defaultDate: '2026-12-01' },
    );
    expect(tasksNorm).toEqual([
      { title: 'Unit 4 Problem Set', subject: 'AP Calculus BC', deadline: '2026-12-05 23:59', estimateMin: 60, kind: 'assignment' },
      { title: 'Unit 4 Exam', subject: 'AP Physics C', deadline: '2026-12-08', estimateMin: 60, kind: 'exam' },
    ]);

    const pipeBundle = parsePipeBundle(
      `
      GRADE | 2026-10-18 | AP Calculus BC | 46/50 | Unit 3 Test
      TASK | 2026-12-06 22:00 | AP Chemistry | 90 | assignment | Titration Lab Report
      EXAM | 2026-12-09 | AP Chemistry | 60 | exam | Unit 4 Quiz
    `,
      { defaultDate: '2026-12-01' },
    );
    expect(pipeBundle.grades).toHaveLength(1);
    expect(pipeBundle.tasks).toHaveLength(2);
    expect(pipeBundle.tasks[1].kind).toBe('exam');

    // 3. Atomic importBundle API + dedupe + schedule blocks + 1-click undo
    const { app } = setupCloud();
    await request(app).post('/api/mb/parse').send({ text: 'test' }).expect(401);
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ inviteCode: 'INVITE-2026', username: 'BundleUser', password: 'password123' }).expect(201);

    const b1 = await agent
      .post('/api/op')
      .send({
        t: 'importBundle',
        dedupe: true,
        grades: pipeBundle.grades,
        tasks: pipeBundle.tasks,
      })
      .expect(200);
    expect(b1.body.data.grades).toHaveLength(1);
    expect(b1.body.data.tasks).toHaveLength(1);
    expect(b1.body.data.blocks.length).toBeGreaterThan(0); // automatically scheduled!
    expect(b1.body.data.events.some((e: any) => e.ddlType === 'exam' && e.title === 'Unit 4 Quiz')).toBe(true);

    // Re-importing the exact same bundle skips all duplicates
    const b2 = await agent
      .post('/api/op')
      .send({
        t: 'importBundle',
        dedupe: true,
        grades: pipeBundle.grades,
        tasks: pipeBundle.tasks,
      })
      .expect(200);
    expect(b2.body.data.grades).toHaveLength(1);
    expect(b2.body.data.tasks).toHaveLength(1);
    expect(b2.body.message).toContain('无需重复导入');

    // 1-click undo rolls back the entire ManageBac bundle
    const undone = await agent.post('/api/undo').send({}).expect(200);
    expect(undone.body.data.grades).toHaveLength(0);
    expect(undone.body.data.tasks).toHaveLength(0);
    expect(undone.body.data.events).toHaveLength(0);

    // 4. Unlimited long text chunking (preserves page header context across chunks) & resilient score/subject fallback
    const header = 'ManageBac - AP Calculus BC Gradebook';
    const bodyLine = 'Unit Quiz 1 | Oct 12, 2026 | 19/20 | Completed\n';
    const giantText = `${header}\n${bodyLine.repeat(2000)}`; // ~94,000 chars
    const chunks = splitTextIntoChunks(giantText, 30_000);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[1]).toContain(header);
    expect(chunks[chunks.length - 1]).toContain(header);

    const edgeGrades = normalizeParsedGrades(
      [
        { d: '2026-10-15', subj: '', s: '46 out of 50', n: 'Midterm' },
        { d: '2026-10-16', subj: 'Physics HL', s: 'Level 6', n: 'IA Draft' },
        { d: '2026-10-17', subj: 'AP English Lang', s: 'A- (Excellent)', n: 'Rhetorical Essay' },
      ],
      { defaultDate: '2026-12-01' },
    );
    expect(edgeGrades).toEqual([
      { date: '2026-10-15', subject: '未分类课程', score: 46, max: 50, note: 'Midterm' },
      { date: '2026-10-16', subject: 'Physics HL', score: 6, max: 7, note: 'IA Draft' },
      { date: '2026-10-17', subject: 'AP English Lang', score: 91, max: 100, note: 'Rhetorical Essay (A-)' },
    ]);
  });
});
