(() => {
  type Action = 'pause' | 'resume' | 'hide' | 'show' | 'mute' | 'unmute' | 'clear';
  type Controls = { paused: boolean; hidden: boolean; muted: boolean };
  type Stats = Record<'elapsed' | 'received' | 'displayed' | 'filtered' | 'superChats' | 'memberships' | 'reconnects', number>;
  type Config = { filters: Filters };
  type Probe = { action: 'test'; filters: Filters; text: string; author: string;
    isOwner: boolean; isModerator: boolean; isMember: boolean };
  const studio = window as Window & { kyDesktop?: { onState?(callback: (state: Controls) => void): void } };
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const pause = byId<HTMLButtonElement>('live-pause');
  const hide = byId<HTMLButtonElement>('live-hide');
  const mute = byId<HTMLButtonElement>('live-mute');
  const clear = byId<HTMLButtonElement>('live-clear');
  const feedback = byId('live-feedback');
  const panel = byId('stream-check');
  const form = byId<HTMLFormElement>('filter-form');
  const result = byId('filter-result');

  function request(path: 'config'): Promise<Config>;
  function request(path: 'config', data: Config): Promise<{ config: Config }>;
  function request(path: 'live', data?: { action: Action }): Promise<Controls & Stats>;
  function request(path: 'live', data: Probe): Promise<{ filtered: false } | { filtered: true; reason: keyof typeof reasons }>;
  async function request(path: string, data?: Config | Probe | { action: Action }): Promise<unknown> {
    const response = await fetch('/api/' + path, {
      signal: AbortSignal.timeout(5000),
      ...(data && {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)})
    });
    if (!response.ok) throw new Error('Permintaan gagal');
    return response.json();
  }

  function toggle(button: HTMLButtonElement, pressed: boolean, label: string) {
    button.setAttribute('aria-pressed', String(pressed));
    button.querySelector('span')!.textContent = label;
    button.title = pressed ? label : button.dataset.hint ?? '';
  }

  function duration(seconds: number) {
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds % 60)]
      .map(n => String(n).padStart(2, '0')).join(':');
  }

  let generation = 0;
  let pending = false;
  pause.dataset.hint = pause.title;
  mute.dataset.hint = mute.title;
  hide.dataset.hint = hide.title;
  async function refresh(action?: Action) {
    if (pending) return;
    const current = ++generation;
    if (action) pending = true;
    try {
      const state = await request('live', action && {action});
      if (current !== generation) return;
      toggle(pause, state.paused, state.paused ? 'Lanjutkan' : 'Jeda');
      toggle(mute, state.muted, state.muted ? 'Bunyikan' : 'Bisukan');
      toggle(hide, state.hidden, state.hidden ? 'Tampilkan' : 'Sembunyikan');
      for (const field of panel.querySelectorAll('#live-stats dd')) {
        const key = field.id.slice(5) as keyof Stats;
        field.textContent = key === 'elapsed' ? duration(state.elapsed) : String(state[key]);
      }
      mute.disabled = pause.disabled = hide.disabled = clear.disabled = false;
      feedback.textContent = action === 'clear' ? 'OBS dibersihkan' :
        [state.paused && 'Dijeda', state.hidden && 'Tersembunyi'].filter(Boolean).join(' · ');
    } catch {
      if (current !== generation) return;
      feedback.textContent = 'Server tidak merespons';
      mute.disabled = pause.disabled = hide.disabled = clear.disabled = true;
      for (const field of panel.querySelectorAll('#live-stats dd')) field.textContent = '—';
    } finally {
      if (action) pending = false;
    }
  }
  pause.onclick = () => refresh(pause.getAttribute('aria-pressed') === 'true' ? 'resume' : 'pause');
  hide.onclick = () => refresh(hide.getAttribute('aria-pressed') === 'true' ? 'show' : 'hide');
  mute.onclick = () => refresh(mute.getAttribute('aria-pressed') === 'true' ? 'unmute' : 'mute');
  clear.onclick = () => refresh('clear');
  panel.addEventListener('toggle', () => { if (panel.matches(':popover-open')) refresh(); });
  async function poll() {
    const open = panel.matches(':popover-open');
    if (!document.hidden && (open || byId('tab-studio').classList.contains('active'))) await refresh();
    setTimeout(poll, open ? 1000 : 4000);
  }
  poll();
  studio.kyDesktop?.onState?.((state: Controls) => {
    toggle(pause, state.paused, state.paused ? 'Lanjutkan' : 'Jeda');
    toggle(mute, state.muted, state.muted ? 'Bunyikan' : 'Bisukan');
    toggle(hide, state.hidden, state.hidden ? 'Tampilkan' : 'Sembunyikan');
  });

  const lists = ['blockedWords', 'blockedUsers'] as const;
  const numbers = ['duplicateSeconds', 'emojiLimit'] as const;
  const switches = ['blockLinks', 'exemptOwner', 'exemptModerator', 'exemptMember'] as const;
  type List = typeof lists[number];
  type Numeric = typeof numbers[number];
  type Switch = typeof switches[number];
  type Filters = Record<List, string[]> & Record<Numeric, number> & Record<Switch, boolean>;
  const fields = form.elements as HTMLFormControlsCollection &
    Record<List, HTMLTextAreaElement> & Record<Numeric | Switch, HTMLInputElement>;
  function populate({filters}: Config) {
    for (const key of lists) { fields[key].value = filters[key].join('\n'); fields[key].setCustomValidity(''); }
    for (const key of numbers) fields[key].value = String(filters[key]);
    for (const key of switches) fields[key].checked = filters[key];
    byId<HTMLButtonElement>('filter-test').disabled = byId<HTMLButtonElement>('filter-save').disabled = false;
    result.textContent = '';
  }
  function read() {
    const filters = {} as Filters;
    for (const key of lists) filters[key] = fields[key].value.split('\n').map(s => s.trim()).filter(Boolean);
    for (const key of numbers) filters[key] = fields[key].valueAsNumber;
    for (const key of switches) filters[key] = fields[key].checked;
    return filters;
  }
  for (const key of lists) {
    fields[key].oninput = () => {
      const lines = read()[key];
      fields[key].setCustomValidity(lines.length > 200 || lines.some(line => line.normalize('NFKC').length > 100)
        ? 'Maksimal 200 baris dan 100 karakter per baris.' : '');
    };
  }
  document.addEventListener('ky:config', event => populate((event as CustomEvent<Config>).detail));
  request('config').then(populate).catch(() => { result.textContent = 'Gagal memuat filter. Buka ulang Studio.'; });
  form.addEventListener('input', () => { result.textContent = ''; });
  form.onsubmit = async event => {
    event.preventDefault();
    const save = byId<HTMLButtonElement>('filter-save');
    save.disabled = true;
    try {
      const {config} = await request('config', {filters: read()});
      populate(config);
      result.textContent = 'Filter tersimpan.';
    } catch {
      result.textContent = 'Filter belum tersimpan. Periksa isian dan coba lagi.';
    } finally {
      save.disabled = false;
    }
  };
  const reasons = {word:'kata atau frasa', user:'pengirim', duplicate:'pesan berulang', link:'tautan', emoji:'jumlah emoji'};
  byId<HTMLButtonElement>('filter-test').onclick = async () => {
    if (!form.reportValidity()) return;
    const text = byId<HTMLInputElement>('test-message').value;
    const author = byId<HTMLInputElement>('test-author').value;
    if (!text.trim() && !author.trim()) {
      result.textContent = 'Isi nama atau contoh pesan untuk menguji filter.';
      return;
    }
    try {
      const role = byId<HTMLSelectElement>('test-role').value;
      const test = await request('live', {
        action:'test', filters:read(), text, author,
        isOwner: role === 'owner', isModerator: role === 'mod', isMember: role === 'member'
      });
      result.textContent = test.filtered ? 'Disaring karena ' + reasons[test.reason] + '.' : 'Pesan lolos filter.';
    } catch {
      result.textContent = 'Uji filter gagal. Coba lagi.';
    }
  };
})();
