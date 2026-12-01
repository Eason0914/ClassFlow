import React, { useState } from 'react';
import type { Curriculum } from '../../../shared/types.ts';
import type { AppData } from '../model.ts';
import type { ImportTab } from './ImportHubModal.tsx';
import { Card } from './Modals.tsx';

export function OnboardingModal(props: {
  data: AppData;
  username?: string;
  canImport: boolean;
  onFinish: (opts: { curriculum: Curriculum; sleepStart: string; wakeTime: string; openImportTab?: ImportTab }) => void;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [curriculum, setCurriculum] = useState<Curriculum>(props.data.settings.curriculum ?? 'ap');
  const [sleepStart, setSleepStart] = useState(props.data.settings.sleepStart || '23:00');
  const [wakeTime, setWakeTime] = useState(props.data.settings.wakeTime || '07:00');

  const finish = (openImportTab?: ImportTab) => props.onFinish({ curriculum, sleepStart, wakeTime, openImportTab });

  return (
    <Card title={`欢迎使用 ClassFlow${props.username ? ` · ${props.username}` : ''}`} onClose={() => finish()} wide>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 14 }}>
        <span className="kicker">30 秒快速上手 · 第 {step} / 2 步</span>
      </div>

      {step === 1 ? (
        <section>
          <h5 style={{ marginTop: 0 }}>1. 选课程体系与作息（排程自动避开上课与睡觉）</h5>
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
          <p className="note" style={{ marginTop: 10 }}>
            之后随时可以在右上角「设置」里微调黄金自习时段、自定义科目或开启手机桌面安装（免翻墙直连）。
          </p>
        </section>
      ) : (
        <section>
          <h5 style={{ marginTop: 0 }}>2. 点右上角「⚡ 一键导入」，两步填满课表、作业和成绩</h5>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10, marginTop: 10 }}>
            <div style={{ border: '1.6px solid var(--k)', padding: '10px 12px', background: 'rgba(255,232,0,.18)' }}>
              <strong>🗓 学校课表（支持走班选课）</strong>
              <div className="note" style={{ marginTop: 4 }}>
                上传课表截图或 PDF；即使是全年级走班总表，填一下自己选的课或在结果里点选即可 10 秒配齐。
              </div>
              {props.canImport && (
                <button type="button" className="btn-ink solid" style={{ marginTop: 6 }} onClick={() => finish('timetable')}>
                  立刻导入课表 →
                </button>
              )}
            </div>
            <div style={{ border: '1.6px solid var(--k)', padding: '10px 12px', background: 'rgba(255,252,244,.85)' }}>
              <strong>📋 ManageBac 成绩 + 作业一次全导</strong>
              <div className="note" style={{ marginTop: 4 }}>
                在 ManageBac 页面按 <strong>Ctrl+A → Ctrl+C</strong> 直接粘进来（或传成绩单 PDF），AI 一次提取作业 DDL + 历史成绩。
              </div>
              {props.canImport && (
                <button type="button" className="btn-ink solid" style={{ marginTop: 6 }} onClick={() => finish('mb')}>
                  立刻导入 ManageBac →
                </button>
              )}
            </div>
          </div>
          <p className="note" style={{ marginTop: 10 }}>
            日常在右侧对话框随口说一句就能加任务、改课表、记考试或报分；删错任何东西点顶部<strong>「↩ 撤销」</strong>一键回溯。
          </p>
        </section>
      )}

      <div className="actions" style={{ marginTop: 18, justifyContent: 'space-between', alignItems: 'center' }}>
        <button type="button" className="btn-ink" onClick={() => finish()}>
          先随便看看
        </button>
        <div style={{ display: 'flex', gap: 8 }}>
          {step === 2 && (
            <button type="button" className="btn-ink" onClick={() => setStep(1)}>
              上一步
            </button>
          )}
          {step === 1 ? (
            <button type="button" className="btn-ink solid" onClick={() => setStep(2)}>
              下一步 →
            </button>
          ) : (
            <button type="button" className="btn-ink solid" onClick={() => finish()}>
              进入我的日程 →
            </button>
          )}
        </div>
      </div>
    </Card>
  );
}
