// Classic script contracts shared by dashboard.ts and the UI scripts loaded in index.html.
interface StudioChannel {
  title?: string;
  handle?: string;
  avatar?: string;
}

interface StudioLook {
  fontFamily: string;
  fontSize: number;
  textColor: string;
  nameVariant: string;
}

interface StudioFont {
  name: string;
  label?: string;
}

interface StudioTheme {
  id: string;
  name?: string;
  tags?: string[];
  shortCode?: string;
  previewImage?: string;
  downloadUrl?: string;
  isBuiltIn?: boolean;
  isInstalled?: boolean;
  installed?: boolean;
  fonts?: StudioFont[];
  presets?: Partial<StudioLook>;
}

interface StudioConfig extends StudioLook {
  theme: string;
  layout: string;
  pos: string;
  scale: number;
  fade: number;
  keep: number;
  transition: string;
  target: string;
  targetConfirmed: boolean;
  channelProfile: StudioChannel | null;
  rememberThemePreferences: boolean;
  themePreferences: Record<string, StudioLook>;
  audio?: unknown;
  appearance?: unknown;
}

type StudioPatch = Partial<Omit<StudioConfig, 'themePreferences'>> & {
  themePreferences?: Record<string, StudioLook | null>;
  clearThemePreferences?: boolean;
};

interface StudioSample {
  type: 'chat' | 'membership' | 'superchat';
  author: string;
  message: string;
  amount?: string;
  avatar?: string;
  badges?: {type: string; label: string}[];
}

interface StudioStatus {
  status: string;
  target?: string;
  profile?: StudioChannel;
  liveId?: string;
  channelId?: string;
  messageCount?: number;
  error?: string;
}

interface StudioUpdate {
  latestVersion: string;
  updateAvailable: boolean;
  releaseNotes?: string;
  assetUrl?: string;
  assetName?: string;
}

interface StudioProfiles {
  pending(): void;
  refresh(): void;
}

interface Window {
  kyDesktop?: {
    invoke(op: string, data?: unknown): Promise<unknown>;
    onProfile(callback: (name: string) => void): () => Promise<void>;
    onVisibility(callback: (visible: boolean) => void): () => Promise<void>;
    onState(callback: (state: object) => void): () => Promise<void>;
  };
  savePersonalization(key: 'audio' | 'appearance', value: unknown): void;
  flushPersonalization(): Promise<boolean>;
  KYAudioUI?: { set(value: unknown): void; forget(id: string): void };
  KYLook?: { set(value?: unknown): void; read(): StudioAppearance };
  KYAppearance: {
    normalize(value?: unknown, base?: Partial<StudioAppearance>): StudioAppearance;
    set(value: unknown): void;
    apply(entry: HTMLElement, role: string): void;
    read(): StudioAppearance;
  };
  streamCheck?: {
    saved(text: string): void;
    update(data: StudioStatus): void;
    offline(): void;
    overlayCount(count: number): void;
    lastMessage(at: number): void;
  };
  mountProfiles?(callbacks: {
    hasTheme(id: string): boolean;
    canUndo(): boolean;
    flush(): Promise<boolean>;
    apply(config: StudioConfig, action: string): Promise<void>;
    undo(): Promise<void>;
  }): StudioProfiles | undefined;
}

interface StudioAppearance {
  opacity: number;
  spacing: number;
  speed: number;
  maxMessages: number;
  avatar: boolean;
  badges: boolean;
  shadow: boolean;
  colors: Record<string, string>;
}

interface StudioAudio {
  enabled: boolean;
  volume: number;
  cooldown: number;
  events: Record<string, { enabled: boolean; volume: number; sound: string }>;
}

declare const KYDefaults: { audio(value?: unknown): StudioAudio };
declare const KYSounds: {
  create(): {
    stop(): void;
    forget(id: string): void;
    preview(role: string, theme: string, audio: StudioAudio): Promise<boolean>;
  };
};
