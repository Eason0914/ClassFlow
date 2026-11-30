import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../model.ts';
import { BinderClip } from './bits.tsx';

const CHIPS = ['今天有什么安排？', '今晚背 30 分钟单词', '物理测验拿了 6/7', '这周六下午 2 点到 5 点加一节 SAT 模考课', '今晚太累了，把最靠前的任务移到明天', '什么最紧急？'];

export function Pad(props: { messages: ChatMessage[]; busy: boolean; aiLabel: string; onSend: (t: string) => void; drawer?: boolean; onClose?: () => void }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight, behavior: 'smooth' });
  }, [props.messages.length, props.busy]);
  const send = () => {
    const t = text.trim();
    if (!t || props.busy) return;
    props.onSend(t);
    setText('');
  };
  return (
    <aside className={`pad-col${props.drawer ? ' drawer' : ''}`} aria-label="微信口袋便签">
      <div className="pad">
        <BinderClip />
        <div className="pad-sheet">
          <div className="pad-head">
            <h3>微信口袋便签</h3>
            <div className="who">
              {props.aiLabel}
            </div>
            {props.drawer && (
              <button className="x" style={{ position: 'absolute', right: 10, top: 8, border: 0, background: 'none', fontFamily: 'var(--f-hand)', fontSize: 20 }} onClick={props.onClose} aria-label="收起便签">
                收起 ×
              </button>
            )}
          </div>
          <div className="pad-msgs" ref={box} aria-live="polite">
            {props.messages.map((m) => (
              <div key={m.id} className={`msg ${m.role}`}>
                {m.text}
                <span className="meta">
                  {m.channel === 'wechat' && <span className="via">via 微信</span>}
                  {m.role === 'user' ? (m.sender ?? '我') : m.parser === 'claude' ? 'ClassFlow · Claude 解析' : m.parser === 'rules' ? 'ClassFlow · 本地规则' : 'ClassFlow'} · {new Date(m.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}
                </span>
              </div>
            ))}
            {props.busy && <div className="thinking">正在把这句话排进日程……</div>}
          </div>
          <div className="chips">
            {CHIPS.map((c) => (
              <button key={c} className="chip" onClick={() => !props.busy && props.onSend(c)}>
                {c}
              </button>
            ))}
          </div>
          <div className="pad-input">
            <label htmlFor="pad-text" className="sr-only">
              写一句要做的事
            </label>
            <textarea
              id="pad-text"
              placeholder="随口写一句：周五前写物理 IA 初稿 4 小时…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button className="send" onClick={send} disabled={!text.trim() || props.busy} aria-label="寄出">
              寄出
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}

export const CRAYONS = [
  { name: '赤陶', c: '#c65b43' },
  { name: '群青', c: '#4f68b4' },
  { name: '鼠尾草', c: '#7f9e71' },
  { name: '鹅黄', c: '#e0b43e' },
  { name: '炭黑', c: '#3a2c22' },
];

export function Tray(props: { tool: 'crayon' | 'eraser' | null; color: string; onPick: (tool: 'crayon' | 'eraser' | null, color?: string) => void; onClear: () => void; count: number }) {
  return (
    <div className="tray" role="toolbar" aria-label="桌面蜡笔">
      {CRAYONS.map((k, i) => {
        const up = props.tool === 'crayon' && props.color === k.c;
        return (
          <button
            key={k.c}
            className={`crayon${up ? ' up' : ''}`}
            style={{ ['--c' as any]: k.c, rotate: `${[-4, 3, -2, 5, -6][i]}deg` }}
            onClick={() => props.onPick(up ? null : 'crayon', k.c)}
            aria-pressed={up}
            aria-label={`${up ? '放下' : '拿起'}${k.name}色蜡笔`}
          >
            <span className="body" />
            <span className="tip" />
            <span className="wrap" data-name={k.name} />
          </button>
        );
      })}
      <button className={`eraser${props.tool === 'eraser' ? ' up' : ''}`} onClick={() => props.onPick(props.tool === 'eraser' ? null : 'eraser')} aria-pressed={props.tool === 'eraser'} aria-label="橡皮擦" />
      <span className="tray-note">
        {props.tool === 'crayon' ? '在画页上随手圈注、画箭头吧 · 再点一下蜡笔放下' : props.tool === 'eraser' ? '在涂鸦上抹一下就擦掉' : '拿起一支蜡笔，直接在本页涂鸦'}
        {props.tool && props.count > 0 && (
          <>
            {' · '}
            <button onClick={props.onClear}>清空本页涂鸦</button>
          </>
        )}
      </span>
    </div>
  );
}
