// Shared domain types for ClassFlow (server + web).
// All instants are ISO-8601 strings in UTC; wall-clock fields ("HH:MM") are local to the server timezone.

export type Priority = 'P0' | 'P1' | 'P2' | 'P3';
export type Load = 'high' | 'medium' | 'low';
export type Scale = 'ap' | 'ib' | 'sat' | 'percent';
export type Curriculum = 'ap' | 'ib';
export type Mood = 'fire' | 'steady' | 'grind';
export type DeadlineSource = 'explicit' | 'managebac' | 'next-class' | 'default';

export interface SubjectDef {
  name: string;
  aliases: string[];
  scale: Scale;
  kind: 'school' | 'external';
}

export interface CalEvent {
  id: string;
  source: string; // subscription id | 'manual'
  kind: 'class' | 'deadline';
  external: boolean; // 校外课 (SAT 等)
  title: string;
  subject: string | null;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  ddlType: 'assignment' | 'exam' | null;
}

export interface ExternalCourse {
  id: string;
  title: string;
  subject: string;
  weekday: number; // 0=Sun … 6=Sat
  start: string; // HH:MM
  end: string; // HH:MM
  location: string;
  kind?: 'school' | 'external'; // 'school' = 校内固定周课表（蓝）, default 'external' = 校外课（橙）
  exdates?: string[]; // single-day cancellations ("YYYY-MM-DD")
  createdVia: 'settings' | 'chat' | 'demo' | 'import';
}

export interface Task {
  id: string;
  title: string;
  subject: string | null;
  estimateMin: number;
  progressMin: number;
  deadline: string | null; // resolved deadline used for planning
  explicitDeadline: string | null; // what the user said
  deadlineSource: DeadlineSource;
  deadlineNote: string;
  load: Load;
  splittable: boolean;
  status: 'pending' | 'done';
  notBefore: string | null;
  createdAt: string;
  completedAt: string | null;
  actualMin: number | null;
  priority: Priority;
  score: number;
  reasons: string[];
  unscheduledMin: number;
}

export interface Block {
  id: string;
  taskId: string;
  start: string;
  end: string;
  locked: boolean;
  part: number;
  parts: number;
  reason: string;
}

export interface Grade {
  id: string;
  subject: string;
  score: number;
  max: number;
  scale: Scale;
  date: string;
  note: string;
  source: 'demo' | 'chat' | 'manual' | 'import';
}

export interface Target {
  subject: string;
  target: number;
  scale: Scale;
}

export interface TimeLog {
  id: string;
  taskId: string | null;
  subject: string | null;
  title: string;
  estimateMin: number;
  actualMin: number;
  date: string;
  mood: Mood | null;
  source: 'demo' | 'timer' | 'chat' | 'manual';
}

export interface Subscription {
  id: string;
  name: string;
  url: string;
  kind: 'auto' | 'timetable' | 'deadlines';
  lastSync: string | null;
  lastError: string | null;
  eventCount: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  channel: 'app' | 'wechat';
  sender: string | null;
  ts: string;
  parser: 'claude' | 'gemini' | 'openai' | 'rules' | null;
}

export interface TimeRange {
  start: string; // HH:MM
  end: string; // HH:MM
}

export interface ModelPrice {
  in: number; // USD / 1M input tokens
  out: number; // USD / 1M output tokens
}

export interface Settings {
  /** Curriculum preset ('ap' or 'ib'). */
  curriculum?: Curriculum;
  /** True only for newly created cloud accounts until they finish or dismiss the onboarding guide. */
  needsOnboarding?: boolean;
  /** Optional school bell schedule (P1, P2, …) so chat can understand "周五 p5". */
  periods?: TimeRange[];
  sleepStart: string;
  wakeTime: string;
  lunch: TimeRange;
  dinner: TimeRange;
  bufferMin: number;
  golden: { weekday: TimeRange[]; weekend: TimeRange[] };
  subjects: SubjectDef[];
  ai: {
    provider: 'gemini' | 'openai' | 'none';
    geminiModel: string;
    geminiKey: string;
    openaiBaseUrl: string;
    openaiModel: string;
    openaiKey: string;
    budgetUsd: number;
    prices: Record<string, ModelPrice>;
  };
  wechat: { secret: string; whitelist: string[] };
  exportToken: string;
  syncIntervalMin: number;
}

/** Settings as returned to the browser (keys masked). */
export type PublicSettings = Omit<Settings, 'ai'> & {
  ai: Omit<Settings['ai'], 'geminiKey' | 'openaiKey'> & {
    geminiKeySet: boolean;
    openaiKeySet: boolean;
    envKey: boolean;
  };
};

export interface UsageSummary {
  month: string;
  calls: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  budgetUsd: number;
}

export interface WeakSubject {
  subject: string;
  latest: number;
  target: number;
  max: number;
  boost: number;
}

export interface AppState {
  now: string;
  timezone: string;
  settings: PublicSettings;
  events: CalEvent[];
  externalCourses: ExternalCourse[];
  externalOccurrences: CalEvent[];
  tasks: Task[];
  blocks: Block[];
  grades: Grade[];
  targets: Target[];
  timeLogs: TimeLog[];
  subscriptions: Subscription[];
  messages: ChatMessage[];
  usage: UsageSummary;
  weakSubjects: WeakSubject[];
  calibration: Record<string, number>;
}

// ---------- NLP intents (shared by rules engine and LLM) ----------
export type Intent =
  | {
      type: 'add_task';
      title: string;
      subject?: string | null;
      estimateMin?: number | null;
      deadline?: string | null; // local "YYYY-MM-DDTHH:MM"
      load?: Load | null;
      splittable?: boolean | null;
      tonight?: boolean | null;
    }
  | { type: 'complete'; target: string; actualMin?: number | null }
  | { type: 'postpone'; target: string; until?: string | null }
  | {
      type: 'add_exam';
      title: string;
      subject?: string | null;
      date: string; // YYYY-MM-DD
      start?: string | null; // HH:MM; null = that subject's class time on that day
      end?: string | null;
    }
  | {
      type: 'add_course';
      title: string;
      subject?: string | null;
      recurring: boolean;
      weekday?: number | null;
      date?: string | null; // YYYY-MM-DD
      start: string;
      end: string;
      location?: string | null;
      kind?: 'school' | 'external' | null;
    }
  | {
      type: 'update_course';
      courseId?: string | null;
      matchTitle?: string | null;
      matchWeekday?: number | null;
      matchStart?: string | null;
      allMatching?: boolean | null;
      title?: string | null;
      subject?: string | null;
      weekday?: number | null;
      start?: string | null;
      end?: string | null;
      location?: string | null;
      kind?: 'school' | 'external' | null;
    }
  | {
      type: 'delete_course';
      courseId?: string | null;
      matchTitle?: string | null;
      matchWeekday?: number | null;
      matchStart?: string | null;
      date?: string | null; // YYYY-MM-DD for single-day cancellation
      allMatching?: boolean | null;
    }
  | {
      type: 'delete_event';
      eventId?: string | null;
      matchTitle?: string | null;
      subject?: string | null;
      date?: string | null; // YYYY-MM-DD
      ddlType?: 'exam' | 'assignment' | null;
      allMatching?: boolean | null;
    }
  | { type: 'delete_task'; target: string }
  | { type: 'undo'; steps?: number | null }
  | { type: 'query'; scope: 'today' | 'tomorrow' | 'urgent' | 'week' }
  | { type: 'grade'; subject: string; score: number; max?: number | null; note?: string | null }
  | { type: 'chat'; text?: string; reply?: string | null };

export interface ChatResult {
  reply: string;
  intents: Intent[];
  parser: 'gemini' | 'openai' | 'rules';
  note?: string;
}
