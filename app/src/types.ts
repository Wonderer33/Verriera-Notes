import type { DateFormat } from './lib/clock';
import type { DictationLanguage } from './lib/languages';

export interface Category {
  icon?: string;
  id: string;
  name: string;
  color: string;
  /** False keeps this section's tasks off Home. */
  tasksHome?: boolean;
}

export interface Channel {
  literalName?: boolean;
  id: string;
  category: string;
  name: string;
  icon: string;
  description: string;
  color: string;
  pinned?: boolean;
  unread?: boolean;
  archived?: boolean;
  /** This room is (or is not) a to-do list. Unset: its name decides, see isTodoRoom. */
  todo?: boolean;
}

export interface ChannelsDoc {
  categories: Category[];
  channels: Channel[];
}

export interface TaskItem {
  line: number;
  done: boolean;
  text: string;
}

export interface Attachment {
  name: string;
  filename: string;
  url: string;
  mime: string;
  size?: number;
}

export interface Highlight {
  id: string;
  quote: string;
  note?: string;
  timestamp?: string;
  url?: string;
}

export interface LinkPreview {
  url: string;
  provider: 'youtube' | 'x' | 'reddit' | 'web' | string;
  site: string;
  title: string;
  description: string;
  author: string;
  image: string;
  videoId?: string | null;
  partial?: boolean;
}

export interface TranscriptLine {
  start: number;
  timestamp: string;
  text: string;
}

export interface TranscriptResponse {
  videoId: string | null;
  available: boolean;
  language: string;
  languages?: string[];
  source?: 'pasted';
  lines: TranscriptLine[];
  note: string;
}

export interface Memo {
  source?: string;
  id: string;
  channel: string;
  created: string;
  updated: string;
  contentUpdated?: string;
  timezone?: string | null;
  date: string;
  pinned: boolean;
  kind: 'text' | 'voice' | 'sketch' | 'task' | 'link' | string;
  language?: string | null;
  audio?: string | null;
  audioSha256?: string | null;
  transcript?: string | null;
  transcriptCorrection?: string | null;
  transcriptStatus?: 'queued' | 'transcribing' | 'ready' | 'empty' | 'failed' | null;
  transcriptError?: string | null;
  transcriptModel?: string | null;
  transcriptLanguage?: string | null;
  transcriptMixed?: boolean | null;
  transcriptDevice?: string | null;
  transcriptDuration?: number | null;
  transcriptOriginalDuration?: number | null;
  transcriptTruncated?: boolean;
  transcriptElapsed?: number | null;
  transcriptUpdated?: string | null;
  canvasRef?: string | null;
  replyTo?: string | null;
  attachments: Attachment[];
  highlights?: Highlight[];
  tags: string[];
  links: string[];
  tasks: TaskItem[];
  urls: string[];
  body: string;
  path: string;
  offline?: boolean;
  syncState?: 'saved_local' | 'waiting' | 'syncing' | 'synced' | 'retry' | 'conflict' | 'quarantined';
  syncError?: string | null;
  audioLocalOnly?: boolean;
  conflictServer?: Memo | null;
  conflictKind?: 'edit' | 'deleted' | 'entry' | null;
  recovered?: boolean;
}

export interface Note {
  source?: string;
  id: string;
  title: string;
  channel: string;
  kind: string;
  created: string;
  updated: string;
  tags: string[];
  links: string[];
  tasks: TaskItem[];
  body: string;
  path: string;
  offline?: boolean;
}

export interface DailyNote {
  date: string;
  focus: string;
  mood: string;
  body: string;
  links: string[];
  tags: string[];
  memos: Memo[];
  updated: string;
}

export type CanvasNodeType =
  | 'rect'
  | 'diamond'
  | 'ellipse'
  | 'text'
  | 'frame'
  | 'memo'
  | 'image'
  | 'arrow'
  | 'line'
  | 'pen'
  | 'highlighter';

export interface CanvasNode {
  id: string;
  type: CanvasNodeType;
  x: number;
  y: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
  pts?: [number, number][];
  text?: string;
  label?: string;
  stroke?: string;
  fill?: string;
  strokeWidth?: number;
  dashed?: boolean;
  fontSize?: number;
  opacity?: number;
  fromId?: string;
  toId?: string;
  memoId?: string;
  imageUrl?: string;
  /** How the text looks. Without a value it looks as it did before these could be set. */
  textColor?: string;
  font?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: string;
  /** In em. */
  letterSpacing?: number;
  wordSpacing?: number;
  lineHeight?: number;
}

export interface CanvasSummary {
  id: string;
  title: string;
  channel: string;
  description: string;
  updated: string;
  nodeCount: number;
  connectionCount: number;
  strokeCount: number;
}

export interface CanvasDoc {
  id: string;
  title: string;
  channel: string;
  description: string;
  background: 'dots' | 'grid' | 'blank' | 'white';
  viewport: { x: number; y: number; zoom: number };
  nodes: CanvasNode[];
  updated?: string;
}

export interface GraphNode {
  id: string;
  label: string;
  type: 'section' | 'channel' | 'note' | 'doc' | 'canvas' | 'memo' | 'daily' | 'tag' | 'concept';
  group: string;
  color: string;
  degree: number;
  refId?: string;
  channel?: string;
  date?: string;
  ghost?: boolean;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface Habit {
  id: string;
  name: string;
  target: number;
  days: number[];
  weekly: number;
  source: '' | 'docs' | 'notes' | 'memos' | 'daily' | 'canvases';
  archived: boolean;
  start: string;
  duration?: number;
  until?: string;
}
export interface HabitLog {
  value: number;
  note: string;
  completed: boolean;
  updatedAt?: string;
}
export interface HabitData {
  items: Habit[];
  dismissed: boolean;
  logs: Record<string, Record<string, HabitLog>>;
}

export interface DayHeat {
  habits?: string[];
  count: number;
  voice: number;
  sketch: number;
  tasks: number;
  hasDaily?: boolean;
  dailyFocus?: string;
  /** Tasks of this day in the calendar that are not done yet. */
  openTasks?: { title: string; start: string; end: string }[];
}

export interface StatsData {
  habits?: HabitData;
  heatmap: Record<string, DayHeat>;
  tags: { tag: string; count: number }[];
  channelCounts: Record<string, number>;
  totals: {
    memos: number;
    today: number;
    notes: number;
    canvases: number;
    openTasks: number;
    doneTasks: number;
  };
}

export type VoiceEngine = 'auto' | 'local' | 'cloud' | 'browser' | 'record';

export interface HardwareInfo {
  cpuCores: number;
  ramGb: number;
  gpuName: string;
  gpuVramMb: number;
  amdName?: string;
  amdVramMb?: number;
  cuda: boolean;
  whisperInstalled: boolean;
  tier: 'gpu' | 'balanced' | 'light';
  recommendedModel: string;
  recommendedEngine: VoiceEngine;
}

export interface CloudVoiceProvider {
  id: string;
  label: string;
  defaultModel: string;
}

export interface CloudVoiceStatus {
  configured: boolean;
  provider: string;
  model: string;
  keyHint: string;
  providers: CloudVoiceProvider[];
}

export interface WhisperStatus {
  available: boolean;
  cuda: boolean;
  /** The graphics card speech runs on now, or empty for the processor. */
  gpu?: '' | 'cuda' | 'amd';
  /** The cards it can run on, with their names. */
  cards?: Partial<Record<'cuda' | 'amd', string>>;
  loaded: boolean;
  loading: boolean;
  activeModel: string;
  device: string;
  models: string[];
  cachedModels?: string[];
  languages: string[];
  error: string;
  hardware?: HardwareInfo;
  cloud?: CloudVoiceStatus;
  /** The speech add-on the Store edition can download from Settings. */
  install?: { script?: boolean; offer: '' | 'speech' | 'gpu' | 'amd'; state: 'idle' | 'running' | 'done' | 'failed'; error: string };
}

export interface WhisperResult {
  text: string;
  language: string;
  confidence: number;
  auto: boolean;
  audioSeconds: number;
  truncated?: boolean;
  elapsed: number;
  model: string;
  device: string;
  audioUrl?: string;
  audioFilename?: string;
}

export type UILanguage = 'en' | 'bg' | 'es' | 'ru' | 'de' | 'fr' | 'it' | 'pt' | 'pl';

export type HomeWidgetId =
  | 'clock'
  | 'stats'
  | 'quickLaunch'
  | 'schedule'
  | 'tasks'
  | 'habits'
  | 'routine'
  | 'calendar'
  | 'highlights';

export type CustomWidgetKind = 'note' | 'checklist' | 'links';

export interface CustomHomeLink {
  label: string;
  url: string;
}

export interface CustomHomeWidget {
  id: string;
  kind: CustomWidgetKind;
  title: string;
  content?: string;
  items?: string[];
  links?: CustomHomeLink[];
}

export interface HomeConfig {
  title: string;
  widgets: string[];
  hidden: HomeWidgetId[];
  routine: string[];
  customWidgets?: CustomHomeWidget[];
}

export interface Settings {
  uiLanguage: UILanguage;
  newVaultNotice?: boolean;
  richLinkPreviews?: boolean;
  updateCheck?: boolean;
  startupScreen?: ActiveView;
  /** 'auto' follows the interface language. */
  timeFormat?: 'auto' | '12' | '24';
  dateFormat?: 'auto' | DateFormat;
  weekStart?: 'monday' | 'sunday';
  lanAccess?: boolean;
  homeConfig?: HomeConfig;
  voiceEngine: VoiceEngine;
  whisperModel: string;
  voiceDevice?: 'auto' | 'cuda' | 'amd' | 'cpu';
  /** 'auto' or a Whisper language code (see lib/languages.ts). */
  whisperLanguage: DictationLanguage;
  /** Auto-detect chooses only between these. Empty: English and the interface language, or any. */
  spokenLanguages?: DictationLanguage[];
  whisperMixed: boolean;
  /** Local speech becomes text while the user speaks. Only with a graphics card. */
  voiceLive?: boolean;
  saveAudioClips: boolean;
  streamOrder: 'chat' | 'feed';
  accent: string;
  userName: string;
  ttsEnabled?: boolean;
  ttsRate: number;
  ttsVoice?: string;
}

export const activeViews = ['home', 'docs', 'stream', 'brain', 'canvas', 'calendar'] as const;
export type ActiveView = typeof activeViews[number];

export function startupView(settings: Settings): ActiveView {
  const view = settings.startupScreen;
  return view && activeViews.includes(view) ? view : 'home';
}

/** A long-form document; `body` is present only when one doc is loaded for editing. */
export interface DocSummary {
  id: string;
  title: string;
  /** Folder path such as "Writing/Essays"; "" is the top level. */
  folder: string;
  created: string;
  updated: string;
  tags: string[];
  links: string[];
  words: number;
  excerpt: string;
  path: string;
  /** The page shows only the text. Lists still use `title`. */
  noTitle?: boolean;
  /** Only for docs in the Trash. */
  deletedAt?: string;
  originalFolder?: string;
}

export interface Doc extends DocSummary {
  body: string;
}

export interface DocsLibrary {
  docs: DocSummary[];
  folders: string[];
  trash: DocSummary[];
}

export interface BootstrapData {
  revision?: string;
  vaultId?: string;
  pairingId?: string;
  scopeId?: string;
  pendingTranscripts?: number;
  settings: Settings;
  channelsDoc: ChannelsDoc;
  memos: Memo[];
  notes: Note[];
  canvases: CanvasSummary[];
  stats: StatsData;
  whisper: WhisperStatus;
  vaultPath: string;
  /** Another PC that kept this synced vault open within the last few minutes. */
  otherWriter?: { device: string; lastSeen: string } | null;
  // Set on the host PC while the app runs on a vault it just created.
  newVault?: { edition: 'standalone' | 'setup'; otherVault: string } | null;
  /** Where this edition gets its updates. Null on a phone. */
  updates?: 'github' | 'store' | null;
  /** False on the PC until a phone or another computer connects. Null on a phone. */
  deviceConnected?: boolean | null;
  screenPenAvailable: boolean;
}

export interface AuthStatus {
  remote: boolean;
  needsPair: boolean;
  vaultId?: string;
  pairingId?: string;
  scopeId?: string;
}

export interface PhoneInfo {
  lanAccess: boolean;
  ip: string;
  port: number;
  url: string;
  pin: string;
  pairUrl: string;
  /** This run of the server accepts phones. Changing the switch needs a restart. */
  listening: boolean;
  noNetwork: boolean;
  otherUrls: string[];
  configError: string;
}
