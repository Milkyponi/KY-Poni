// Shared by Studio and the OBS overlay. Theme defaults stay in the theme stylesheets.
(function () {
  'use strict';
  interface Appearance {
    opacity: number;
    avatar: boolean;
    badges: boolean;
    spacing: number;
    speed: number;
    maxMessages: number;
    shadow: boolean;
    colors: Record<string, string>;
  }
  const normalize = (window as typeof window & {
    KYDefaults: { appearance(input?: unknown, base?: Partial<Appearance>): Appearance };
  }).KYDefaults.appearance;
  const roles = Object.keys(normalize().colors);

  let current = normalize();
  function set(value: unknown) {
    current = normalize(value);
    const canvas = document.getElementById('chat-canvas');
    if (!canvas) return;
    canvas.style.setProperty('--ky-alpha', String(current.opacity / 100));
    canvas.style.setProperty('--ky-gap', current.spacing + 'px');
    canvas.classList.toggle('ky-translucent', current.opacity < 100);
    canvas.classList.toggle('ky-hide-avatar', !current.avatar);
    canvas.classList.toggle('ky-hide-badges', !current.badges);
    canvas.classList.toggle('ky-shadow', current.shadow);
    for (const role of roles) {
      canvas.classList.toggle('ky-custom-' + role, !!current.colors[role]);
      canvas.style.setProperty('--ky-' + role, current.colors[role]);
    }
  }

  function apply(entry: HTMLElement, role: string) {
    entry.dataset.kyRole = roles.includes(role) ? role : 'chat';
  }

  const api = { set, apply, normalize, read: () => current };
  (window as typeof window & { KYAppearance: typeof api }).KYAppearance = api;
})();
