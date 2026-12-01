import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../../artifact/src/model.ts';

const CHIPS_IB = ['今天有什么安排？', '今晚背 30 分钟单词', '物理测验拿了 6/7', '这周六下午 2 点到 5 点加一节 SAT 模考课', '今晚太累了，把最靠前的任务移到明天', '什么最紧急？'];
const CHIPS_AP = ['今天有什么安排？', '今晚背 30 分钟单词', 'AP 物理测验拿了 94 分', '这周六下午 2 点到 5 点加一节 SAT 模考课', '今晚太累了，把最靠前的任务移到明天', '什么最紧急？'];

export function Letters(props: { messages: ChatMessage[]; busy: boolean; aiLabel: string; onSend: (t: string) => void; drawer?: boolean; onClose?: () => void; desktop?: boolean; wechatEnabled?: boolean; curriculum?: 'ap' | 'ib' }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const directOnly = props.desktop || props.wechatEnabled === false;
  const isAp = props.curriculum !== 'ib';
  const chips = isAp ? CHIPS_AP : CHIPS_IB;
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
    <aside className={`letters${props.drawer ? ' drawer' : ''}`} aria-label={directOnly ? '对话框' : '投稿箱（微信）'}>
      <div className="letters-h">
        <div>
          <div className="kicker">{directOnly ? 'LETTERS · 直接写' : 'LETTERS · WeChat'}</div>
          <h3>{directOnly ? '对话框' : '投稿箱'}</h3>
        </div>
        <small>
          {props.aiLabel}
          {!directOnly && (
            <>
              <br />
              与微信 Webhook 同一套处理
            </>
          )}
        </small>
        {props.drawer && (
          <button className="tool" style={{ position: 'absolute', right: 10, top: 10 }} onClick={props.onClose}>
            收起
          </button>
        )}
      </div>
      <div className="msgs" ref={box} aria-live="polite">
        {props.messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            {m.text}
            <span className="meta">
              {m.channel === 'wechat' && <span className="via">via 微信</span>}
              {m.role === 'user' ? (m.sender ?? '我') : m.parser === 'claude' ? 'Claude 解析' : m.parser === 'openai' || m.parser === 'gemini' ? 'AI 解析' : m.parser === 'rules' ? '本地规则' : 'ClassFlow'} · {new Date(m.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}
            </span>
          </div>
        ))}
        {props.busy && <div className="thinking">正在排版进日程……</div>}
      </div>
      <div className="chips">
        {chips.map((c) => (
          <button key={c} className="chip" onClick={() => !props.busy && props.onSend(c)}>
            {c}
          </button>
        ))}
      </div>
      <div className="compose">
        <label htmlFor="rz-text" className="sr-only">
          写一句要做的事
        </label>
        <textarea
          id="rz-text"
          placeholder={isAp ? '随口写一句：周五前写 AP 物理实验报告 2 小时…' : '随口写一句：周五前写物理 IA 初稿 4 小时…'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button className="send" onClick={send} disabled={!text.trim() || props.busy}>
          投稿
        </button>
      </div>
    </aside>
  );
}
