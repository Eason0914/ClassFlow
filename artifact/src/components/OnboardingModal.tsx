import React, { useState } from 'react';
import type { Curriculum } from '../../../shared/types.ts';
import type { AppData } from '../model.ts';
import { Card } from './Modals.tsx';

export function OnboardingModal(props: {
  data: AppData;
  username?: string;
  canImportTimetable: boolean;
  onFinish: (opts: { curriculum: Curriculum; sleepStart: string; wakeTime: string; openImport?: boolean }) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [curriculum, setCurriculum] = useState<Curriculum>(props.data.settings.curriculum ?? 'ap');
  const [sleepStart, setSleepStart] = useState(props.data.settings.sleepStart || '23:00');
  const [wakeTime, setWakeTime] = useState(props.data.settings.wakeTime || '07:00');

  const finish = (openImport = false) => props.onFinish({ curriculum, sleepStart, wakeTime, openImport });

  return (
    <Card title={`欢迎使用 ClassFlow${props.username ? ` · ${props.username}` : ''}`} onClose={() => finish(false)} wide>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
        <div className="colorbar" aria-hidden="true" style={{ width: 160, height: 8 }}>
          {['var(--yellow)', 'var(--orange)', 'var(--green)', 'var(--blue)', 'var(--violet)', 'var(--pink)', 'var(--k)'].map((c) => (
            <i key={c} style={{ background: c }} />
          ))}
        </div>
        <span className="kicker">新手引导 · 第 {step} / 3 步</span>
      </div>

      {step === 1 && (
        <section>
          <h5 style={{ marginTop: 0 }}>1. 确认你的课程体系与作息（排程会自动避开睡觉时间）</h5>
          <p className="note" style={{ marginTop: 4 }}>
            ClassFlow 会根据你的学校课表、校外课、睡眠与三餐时间，自动把作业和复习拆块排进真正空闲的黄金时段。
          </p>
          <div className="actions" style={{ marginTop: 10 }}>
            <button type="button" className={`btn-ink${curriculum === 'ap' ? ' solid' : ''}`} onClick={() => setCurriculum('ap')}>
              AP × SAT（推荐，百分制 + 5 分制）
            </button>
            <button type="button" className={`btn-ink${curriculum === 'ib' ? ' solid' : ''}`} onClick={() => setCurriculum('ib')}>
              IB × SAT（7 分制）
            </button>
          </div>
          <div className="frow" style={{ marginTop: 14 }}>
            <label className="field" style={{ flex: '0 1 140px' }}>
              平时几点睡
              <input type="time" value={sleepStart} onChange={(e) => setSleepStart(e.target.value)} />
            </label>
            <label className="field" style={{ flex: '0 1 140px' }}>
              平时几点起
              <input type="time" value={wakeTime} onChange={(e) => setWakeTime(e.target.value)} />
            </label>
          </div>
          <p className="note">之后随时可以在右上角「设置 → 作息偏好 / 周课 & 科目」里细调黄金专注时段和自定义选课。</p>
        </section>
      )}

      {step === 2 && (
        <section>
          <h5 style={{ marginTop: 0 }}>2. 一键导入学校课表（截图 / PDF 都行）</h5>
          <p className="note" style={{ marginTop: 4 }}>
            不需要手动一节一节敲：点顶部<strong>「导入课表」</strong>，直接上传学校课表截图、按 <strong>Ctrl+V / Cmd+V</strong> 粘贴截图，或者上传课表 <strong>PDF</strong>，AI 会自动读出周一到周五每节课与时间，给你预览确认后一键铺满周课表。
          </p>
          <div style={{ border: '1.8px solid var(--k)', padding: '12px 14px', marginTop: 10, background: 'rgba(255,232,0,.18)' }}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>为什么先导课表？</div>
            <ul className="reasons" style={{ margin: 0 }}>
              <li>蓝色校内课与橙色校外课会自动设为不可占用（前后自动留缓冲），绝不撞课；</li>
              <li>说「写 AP 物理作业 1 小时」没提截止时间时，系统会自动把截止设在<strong>下一节物理课前 15 分钟</strong>；</li>
              <li>导入后也随时可以直接在右侧对话框让 AI 改时间、改教室、删课或单天停课。</li>
            </ul>
          </div>
          {props.canImportTimetable && (
            <div className="actions" style={{ marginTop: 12 }}>
              <button type="button" className="btn-ink solid" onClick={() => finish(true)}>
                📸 现在就去上传课表截图 / PDF
              </button>
            </div>
          )}
        </section>
      )}

      {step === 3 && (
        <section>
          <h5 style={{ marginTop: 0 }}>3. 在右侧对话框里，一句话管完所有事</h5>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10, marginTop: 10 }}>
            <div style={{ border: '1.5px solid var(--k)', padding: '10px 12px', background: 'rgba(255,252,244,.7)' }}>
              <strong>📝 加任务 & 自动拆块</strong>
              <div className="note" style={{ marginTop: 4 }}>
                「周五前写 AP 物理实验报告 2 小时」<br />「今晚背 30 分钟 SAT 单词」
              </div>
            </div>
            <div style={{ border: '1.5px solid var(--k)', padding: '10px 12px', background: 'rgba(255,252,244,.7)' }}>
              <strong>📅 直接让 AI 改课表</strong>
              <div className="note" style={{ marginTop: 4 }}>
                「把周一微积分改到 08:15-09:20」<br />「这周三化学课停课」「删掉周五体育课」
              </div>
            </div>
            <div style={{ border: '1.5px solid var(--k)', padding: '10px 12px', background: 'rgba(255,252,244,.7)' }}>
              <strong>🧪 记考试 & 报分提权</strong>
              <div className="note" style={{ marginTop: 4 }}>
                「周五微积分月考」「把月考去掉」<br />「AP 化学测验拿了 92 分」
              </div>
            </div>
            <div style={{ border: '1.5px solid var(--k)', padding: '10px 12px', background: 'rgba(255,252,244,.7)' }}>
              <strong>📱 手机当 App 用</strong>
              <div className="note" style={{ marginTop: 4 }}>
                iPhone Safari 点底部分享 →「添加到主屏幕」；安卓 Chrome 点菜单 →「安装应用」，免翻墙直连。
              </div>
            </div>
          </div>
          <p className="note" style={{ marginTop: 10 }}>
            每个同学的空间和 AI 额度完全独立；点日历上的任何色块都可以开启专注计时、锁定时间、改期或删除。
          </p>
        </section>
      )}

      <div className="actions" style={{ marginTop: 18, justifyContent: 'space-between', alignItems: 'center' }}>
        <button type="button" className="btn-ink" onClick={() => finish(false)}>
          跳过引导
        </button>
        <div style={{ display: 'flex', gap: 8 }}>
          {step > 1 && (
            <button type="button" className="btn-ink" onClick={() => setStep((s) => (s === 3 ? 2 : 1))}>
              上一步
            </button>
          )}
          {step < 3 ? (
            <button type="button" className="btn-ink solid" onClick={() => setStep((s) => (s === 1 ? 2 : 3))}>
              下一步 →
            </button>
          ) : (
            <button type="button" className="btn-ink solid" onClick={() => finish(false)}>
              开始使用我的周报 →
            </button>
          )}
        </div>
      </div>
    </Card>
  );
}
