import type { Block, CalEvent, ChatMessage, Curriculum, ExternalCourse, Grade, Mood, Settings, Subscription, Target, Task, TimeLog } from '../../shared/types.ts';
import { AP_SUBJECTS, DEFAULT_SUBJECTS } from '../../server/subjects.ts';

export type { Block, CalEvent, ChatMessage, ExternalCourse, Grade, Mood, Subscription, Target, Task, TimeLog };

/** Settings inside the artifact: same routine model as the server, AI goes through Claude. */
export type AppSettings = Omit<Settings, 'ai' | 'exportToken' | 'syncIntervalMin'> & {
  ai: { mode: 'claude' | 'rules'; monthlyCallCap: number };
  sound: boolean;
};

export interface Usage {
  month: string;
  calls: number;
  tokensIn: number;
  tokensOut: number;
}

export interface AppData {
  version: 1;
  demo: boolean;
  settings: AppSettings;
  subscriptions: Subscription[];
  events: CalEvent[];
  courses: ExternalCourse[];
  tasks: Task[];
  blocks: Block[];
  grades: Grade[];
  targets: Target[];
  logs: TimeLog[];
  messages: ChatMessage[];
  usage: Usage;
}

export interface Stroke {
  c: string; // color
  w: number; // width (in page px)
  s: number; // seed
  p: number[]; // flat [x0,y0,x1,y1…] normalised 0..1 over the spread
}

export function defaultSettings(): AppSettings {
  return {
    sleepStart: '23:00',
    wakeTime: '07:00',
    lunch: { start: '12:30', end: '13:20' },
    dinner: { start: '18:00', end: '18:40' },
    bufferMin: 15,
    golden: {
      weekday: [{ start: '19:30', end: '22:00' }],
      weekend: [
        { start: '09:00', end: '11:30' },
        { start: '14:30', end: '17:30' },
      ],
    },
    subjects: DEFAULT_SUBJECTS,
    ai: { mode: 'claude', monthlyCallCap: 400 },
    wechat: { secret: Math.random().toString(36).slice(2, 14), whitelist: ['我的大号'] },
    sound: true,
  };
}

export function monthKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function emptyData(curriculum: Curriculum = 'ib'): AppData {
  const settings = defaultSettings();
  settings.curriculum = curriculum;
  settings.subjects = (curriculum === 'ap' ? AP_SUBJECTS : DEFAULT_SUBJECTS).map((s) => ({ ...s, aliases: [...s.aliases] }));
  return {
    version: 1,
    demo: false,
    settings,
    subscriptions: [],
    events: [],
    courses: [],
    tasks: [],
    blocks: [],
    grades: [],
    targets: [],
    logs: [],
    messages: [],
    usage: { month: monthKey(), calls: 0, tokensIn: 0, tokensOut: 0 },
  };
}

export function cloudInitialData(now = new Date()): AppData {
  const d = emptyData('ap');
  d.settings.needsOnboarding = true;
  d.messages.push({
    id: 'm_welcome',
    role: 'assistant',
    text: '欢迎来到 ClassFlow（AP × SAT 云端版）！\n点顶部「导入课表」可直接发课表截图 / PDF 自动识别并一键导入；也可以直接在这里说一句要做的作业、考试或校外课，系统会自动排进空闲时间。',
    channel: 'app',
    sender: null,
    ts: now.toISOString(),
    parser: null,
  });
  return d;
}
