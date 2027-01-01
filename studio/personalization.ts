// Shared by Studio and the OBS overlay.
(function () {
  'use strict';
  interface SoundEvent {
    enabled: boolean;
    volume: number;
    sound: string;
  }
  interface AudioOptions {
    enabled?: boolean;
    volume?: number;
    cooldown?: number;
    events?: Record<string, Partial<SoundEvent>>;
  }
  interface Appearance {
    opacity?: number;
    avatar?: boolean;
    badges?: boolean;
    spacing?: number;
    speed?: number;
    maxMessages?: number;
    shadow?: boolean;
    colors?: Record<string, string>;
  }
  const presets = ['theme', 'classic', 'persona5', 'persona3reload', 'persona4golden',
    'cyberpunk2077', 'amongus', 'aceattorney', 'undertale', 'hades'];
  const roles = ['owner', 'mod', 'member', 'chat', 'superchat'];
  const bool = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback;
  const integer = (value: unknown, fallback: number, min = 0, max = 100) =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

  function audio(input?: AudioOptions, base?: AudioOptions) {
    const events: Record<string, SoundEvent> = {};
    for (const id of [...roles, 'membership']) {
      const value = input?.events?.[id];
      const prev = base?.events?.[id];
      const sound = value?.sound;
      events[id] = {
        enabled: bool(value?.enabled, prev?.enabled ?? true),
        volume: integer(value?.volume, prev?.volume ?? 50),
        sound: typeof sound === 'string' && (presets.includes(sound) || /^[a-f0-9]{64}$/.test(sound))
          ? sound : prev?.sound ?? 'theme',
      };
    }
    return {
      enabled: bool(input?.enabled, base?.enabled ?? false),
      volume: integer(input?.volume, base?.volume ?? 40),
      cooldown: integer(input?.cooldown, base?.cooldown ?? 1000, 0, 10000),
      events,
    };
  }

  function appearance(input?: Appearance, base?: Appearance) {
    const colors: Record<string, string> = {};
    for (const id of roles) {
      const value = input?.colors?.[id];
      colors[id] = typeof value === 'string' && (!value || /^#[0-9a-f]{6}$/i.test(value))
        ? value : base?.colors?.[id] ?? '';
    }
    return {
      opacity: integer(input?.opacity, base?.opacity ?? 100),
      avatar: bool(input?.avatar, base?.avatar ?? true),
      badges: bool(input?.badges, base?.badges ?? true),
      spacing: integer(input?.spacing, base?.spacing ?? 0, 0, 40),
      speed: integer(input?.speed, base?.speed ?? 100, 25, 300),
      maxMessages: integer(input?.maxMessages, base?.maxMessages ?? 0),
      shadow: bool(input?.shadow, base?.shadow ?? false),
      colors,
    };
  }

  const api = { audio, appearance };
  (window as typeof window & { KYDefaults: typeof api }).KYDefaults = api;
})();
