(() => {
  'use strict';
  type Rule = { scene: string; profile: string; hide: boolean; mute: boolean };
  type Flag = 'autoConnect' | 'reconnect' | 'sceneSync' | 'startChat' | 'stopChat' | 'clearOnStop'
    | 'standbyOnClose' | 'hotkeysEnabled' | 'minimizeToTray' | 'closeToTray' | 'startMinimized'
    | 'login' | 'rememberBounds' | 'alwaysOnTop' | 'confirmExit';
  type Settings = Record<Flag, boolean> & {
    host: string; port: number; mappings: Rule[]; fallback: string; startProfile: string;
    hotkeys: Record<string, string>;
  };
  type Obs = {
    connected: boolean; connecting?: boolean; scenes: string[]; scene?: string; source?: string; error?: string;
    streaming?: boolean | null; recording?: boolean | null; visible?: boolean | null;
    muted?: boolean | null; urlOk?: boolean | null; sizeOk?: boolean | null;
  };
  type State = {
    settings: Settings; obs: Obs; profiles: string[]; active: string; missingThemes?: string[];
    desktop: { tray: boolean; loginError?: string; failed: string[]; registered: string[] };
    history: string[]; locked: boolean; suspended: boolean; secure: boolean; hasPassword: boolean; sourceName?: string;
  };
  type Action = 'get' | 'save' | 'lock' | 'suspend' | 'connect' | 'test' | 'forget'
    | 'disconnect' | 'setup' | 'recording' | 'shortcut';
  type Bridge = {
    invoke(action: Action, data: Record<string, unknown>): Promise<State>;
    onState(callback: (state: State) => void): void;
  };
  const studio = window as Window & { kyDesktop?: Bridge; kyIntegrationState?: State; switchTab(id: string): void };
  const bridge: Bridge | undefined = studio.kyDesktop;
  if (!bridge) return;

  type Control<Id> = Id extends 'host' | 'port' | 'password' | 'remember' | 'name' ? HTMLInputElement
    : Id extends 'scene' | 'position' | 'fallback' | 'start' ? HTMLSelectElement
    : Id extends 'connection' | 'setup' ? HTMLDetailsElement
    : Id extends 'add' | 'configure' | 'connect' | 'test' | 'disconnect' | 'create' | 'repair' | 'new-rule' ? HTMLButtonElement
    : HTMLElement;
  const el = <Id extends string>(id: Id) => document.getElementById('obs-' + id) as Control<Id>;
  const panel = document.getElementById('integration')!;
  const text = (id: string, value: string) => { el(id).textContent = value; };
  const node = <T extends keyof HTMLElementTagNameMap>(tag: T, value: string) => {
    const element = document.createElement(tag);
    element.textContent = value;
    return element;
  };
  let state: State;
  let toastTimer: ReturnType<typeof setTimeout>;
  let recording: string | null = null;
  let rulesKey: string | null = null;
  let historyKey: string | undefined;
  function notify(message: string) {
    clearTimeout(toastTimer);
    text('toast', message);
    el('toast').hidden = false;
    toastTimer = setTimeout(() => { el('toast').hidden = true; }, 4500);
  }

  async function invoke(action: Action, data: Record<string, unknown> = {}, success?: string) {
    try {
      render(await bridge!.invoke(action, data));
      if (success) notify(success);
      return true;
    } catch (error) {
      if (state) render(state);
      const message = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      if (action === 'test' || action === 'connect') text('error', message);
      notify(message);
      return false;
    }
  }

  panel.addEventListener('change', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement)) return;
    if (input.dataset.pref) {
      invoke('save', { [input.dataset.pref]: input instanceof HTMLInputElement && input.type === 'checkbox' ? input.checked : input.value });
    }
  });
  function go(section: 'connection' | 'setup') {
    el('monitor').hidePopover();
    studio.switchTab('tab-settings');
    const target = el(section);
    target.open = true;
    target.querySelector('summary')!.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start' });
  }
  el('configure').onclick = () => go('connection');
  el('add').onclick = () => go(state.obs.connected ? 'setup' : 'connection');
  el('lock').onclick = () => invoke('lock');
  el('suspend').onclick = () => invoke('suspend');
  for (const action of ['connect', 'test'] as const) {
    el(action).onclick = async () => {
      if (!el('host').reportValidity() || !el('port').reportValidity()) return;
      const data = {
        host: el('host').value.trim(), port: el('port').valueAsNumber,
        password: el('password').value, remember: el('remember').checked
      };
      el(action).disabled = true;
      text('error', action === 'test' ? 'Menguji koneksi…' : 'Menghubungkan OBS…');
      const ok = await invoke(action, data, action === 'test' ? 'Uji koneksi berhasil.' : '');
      el(action).disabled = false;
      if (ok && action === 'connect' && el('password').value === data.password) el('password').value = '';
    };
  }
  el('forget').onclick = () => invoke('forget', {}, 'Sandi tersimpan dihapus.');
  el('disconnect').onclick = () => invoke('disconnect');
  for (const action of ['create', 'repair'] as const) {
    el(action).onclick = async () => {
      const name = el('name').value.trim();
      const scene = el('scene').value;
      if (!name || !scene) return notify('Pilih scene dan isi nama sumber.');
      const repair = action === 'repair';
      if (repair && !window.confirm('Perbarui URL dan ukuran sumber yang cocok dengan nama “' + name +
        '” atau URL KY-Poni di scene “' + scene + '”? Scene lain yang memakai sumber ini juga terpengaruh. Jika belum ada, sumber baru akan ditambahkan.')) return;
      el(action).disabled = true;
      await invoke('setup', { name, scene, position: el('position').value, repair }, 'Sumber siap di ' + scene + '.');
      el(action).disabled = false;
    };
  }

  function options(select: HTMLSelectElement, values: string[], current: string, emptyLabel?: string) {
    const key = JSON.stringify([values, current, emptyLabel]);
    if (key !== select.dataset.options) {
      select.dataset.options = key;
      const options = values.map(value => new Option(value, value));
      if (emptyLabel) options.unshift(new Option(emptyLabel, ''));
      if (current && !values.includes(current)) options.push(new Option(current + ' (hilang)', current));
      select.replaceChildren(...options);
    }
    select.value = current || '';
  }

  function renderRules({ settings, obs, profiles }: State) {
    const scenes = obs.connected ? obs.scenes : [];
    for (const id of ['fallback', 'start'] as const) {
      const input = el(id);
      options(input, profiles, settings[input.dataset.pref as 'fallback' | 'startProfile'], 'Pertahankan profil aktif');
    }
    const mappings = settings.mappings;
    const key = JSON.stringify([scenes, profiles, mappings]);
    if (rulesKey === key) return;
    rulesKey = key;
    const available = scenes.filter(scene => !mappings.some(rule => rule.scene === scene));
    el('new-rule').disabled = !available.length;
    el('new-rule').onclick = () => invoke('save', {
      mappings: [...mappings, { scene: available[0], profile: '', hide: false, mute: false }]
    });
    const container = el('mappings');
    const focusIndex = [...container.querySelectorAll<HTMLElement>('input, select, button')].indexOf(document.activeElement as HTMLElement);
    container.replaceChildren(...mappings.map((rule, index) => {
      const row = node('div', '');
      row.className = 'obs-rule';
      for (const [field, label] of Object.entries({scene: 'Scene', profile: 'Profil', hide: 'Sembunyikan', mute: 'Bisukan'})) {
        let control: HTMLInputElement | HTMLSelectElement;
        const wrapper = node('label', label);
        if (field === 'hide' || field === 'mute') {
          control = document.createElement('input');
          control.type = 'checkbox';
          control.checked = rule[field];
          wrapper.prepend(control);
        } else {
          control = document.createElement('select');
          if (field === 'scene') options(control, [...new Set([rule.scene, ...available])], rule.scene);
          else options(control, profiles, rule.profile, 'Profil aktif');
          wrapper.append(control);
        }
        control.onchange = () => {
          const updated = mappings.slice();
          updated[index] = { ...rule, [field]: control instanceof HTMLInputElement ? control.checked : control.value };
          rulesKey = null;
          invoke('save', { mappings: updated });
        };
        row.append(wrapper);
      }
      const remove = node('button', 'Hapus');
      remove.className = 'btn btn-secondary';
      remove.setAttribute('aria-label', 'Hapus aturan ' + rule.scene);
      remove.onclick = () => invoke('save', { mappings: mappings.filter((_, i) => i !== index) });
      row.append(remove);
      return row;
    }));
    if (focusIndex >= 0) (container.querySelectorAll<HTMLElement>('input, select, button')[focusIndex] || el('new-rule')).focus();
  }

  const actions: Record<string, string> = {
    hide: 'Sembunyikan overlay', pause: 'Jeda pesan', mute: 'Bisukan suara',
    clear: 'Bersihkan overlay', studio: 'Tampilkan atau sembunyikan Studio',
    profile1: 'Profil 1', profile2: 'Profil 2', profile3: 'Profil 3'
  };
  function accelerator(event: KeyboardEvent) {
    let key = event.key;
    if (key === ' ') key = 'Space';
    else if (/^[a-z0-9]$/i.test(key)) key = key.toUpperCase();
    else if (!/^F([1-9]|1\d|2[0-4])$/.test(key)) return '';
    return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift',
      event.metaKey && 'Super', key].filter(Boolean).join('+');
  }
  function endRecording() {
    if (!recording) return;
    recording = null;
    renderKeys(state);
    invoke('recording', { enabled: false });
  }
  for (const [name, label] of Object.entries(actions)) {
    const row = node('div', '');
    row.className = 'obs-key';
    const button = node('button', '');
    button.className = 'btn btn-secondary';
    button.setAttribute('aria-label', 'Ubah pintasan ' + label);
    button.onclick = async () => {
      if (recording) return endRecording();
      recording = name;
      renderKeys(state);
      if (!await invoke('recording', { enabled: true })) endRecording();
    };
    button.onblur = endRecording;
    row.append(node('span', label), button, node('span', ''));
    row.dataset.name = name;
    el('keys').append(row);
  }
  window.addEventListener('blur', endRecording);
  window.addEventListener('keydown', event => {
    if (!state || event.isComposing) return;
    const { hotkeys, hotkeysEnabled } = state.settings;
    const shortcut = accelerator(event);
    const target = event.target as HTMLElement | null;
    if (recording) {
      if (event.key === 'Tab') return endRecording();
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.key === 'Escape') return endRecording();
      if (!shortcut && !['Delete', 'Backspace'].includes(event.key)) return;
      if (shortcut && !event.ctrlKey && !event.altKey && !event.metaKey && !/^F\d+$/.test(event.key)) {
        return notify('Tambahkan Ctrl, Alt atau Super agar pintasan tidak mengganggu pengetikan.');
      }
      const conflict = shortcut && Object.keys(actions).find(name => name !== recording && hotkeys[name] === shortcut);
      if (conflict) return notify('Pintasan sudah dipakai untuk ' + actions[conflict] + '.');
      const name = recording;
      endRecording();
      invoke('save', { hotkeys: { ...hotkeys, [name]: shortcut } });
    } else if (hotkeysEnabled && shortcut && !event.repeat && !target?.isContentEditable &&
      !target?.closest?.('input, textarea, select')) {
      const name = state.desktop.failed.find(name => hotkeys[name] === shortcut);
      if (name) {
        event.preventDefault();
        invoke('shortcut', { name });
      }
    }
  }, true);

  function renderKeys({ desktop, settings, profiles }: State) {
    for (const row of el('keys').children) {
      const name = (row as HTMLElement).dataset.name!;
      const [label, button, status] = row.children;
      if (name.startsWith('profile')) label.textContent = actions[name] + ' · ' + (profiles[Number(name.at(-1)) - 1] || 'Belum dibuat');
      button.textContent = recording === name ? 'Tekan kombinasi…' : settings.hotkeys[name] || 'Atur pintasan';
      const local = desktop.failed.includes(name);
      status.textContent = local ? 'Lokal saja' : desktop.registered.includes(name) ? 'Global' : 'Nonaktif';
      status.classList.toggle('obs-local', local);
    }
  }

  function renderStatus({ obs, settings, desktop, profiles, active, missingThemes = [], suspended }: State) {
    const warnings = [];
    for (const rule of settings.mappings) {
      if (obs.connected && !obs.scenes.includes(rule.scene)) warnings.push('Scene hilang: ' + rule.scene);
    }
    const used = new Set([settings.startProfile, settings.fallback, ...settings.mappings.map(rule => rule.profile)]);
    for (const name of used) {
      if (name && !profiles.includes(name)) warnings.push('Profil hilang: ' + name);
    }
    for (const name of missingThemes) warnings.push('Tema profil hilang: ' + name);
    text('rule-errors', warnings.join(' · '));
    if (obs.error) warnings.push(obs.error);
    if (obs.connected) {
      if (!obs.source) warnings.push('Sumber KY-Poni tidak ditemukan di scene aktif.');
      if (obs.urlOk === false) warnings.push('URL sumber berbeda.');
      if (obs.sizeOk === false) warnings.push('Ukuran sumber bukan 1000 × 1000.');
      if (obs.visible === false) warnings.push('Sumber tersembunyi.');
      if (obs.muted === true) warnings.push('Audio sumber dibisukan.');
    }
    if (desktop.failed.length) warnings.push('Pintasan lokal saja: ' + desktop.failed.map(name => actions[name]).join(', '));
    text('warnings', warnings.join(' '));
    const connection = obs.connected ? 'Terhubung' : obs.connecting ? 'Menghubungkan…' : 'Terputus';
    text('summary', connection);
    text('status', 'OBS · ' + connection + (warnings.length ? ' · ' + warnings.length + ' peringatan' : ''));
    el('status').dataset.online = String(obs.connected);
    el('status').dataset.warning = String(warnings.length > 0);
    const sync = suspended ? 'Otomatisasi dijeda' : !settings.sceneSync ? 'Manual' : obs.connected ? 'Otomatis' : 'Menunggu OBS';
    text('auto', sync + ' · ' + active);
    el('auto').title = el('auto').textContent ?? '';
    const unknown = 'Belum diketahui';
    const read = (value: boolean | null | undefined, yes = 'Aktif', no = 'Nonaktif') => !obs.connected || value == null ? unknown : value ? yes : no;
    const automation = [
      settings.startChat && 'hubungkan chat', settings.startProfile && 'ganti profil',
      settings.stopChat && 'putuskan chat', settings.clearOnStop && 'bersihkan overlay',
      settings.standbyOnClose && 'siaga saat OBS ditutup'
    ].filter(Boolean);
    const readings = {
      Siaran: read(obs.streaming), Rekaman: read(obs.recording), Scene: obs.scene || unknown,
      Sumber: obs.source || (obs.connected ? 'Tidak ditemukan' : unknown),
      Tampilan: read(obs.visible, 'Terlihat', 'Tersembunyi'), Audio: read(obs.muted, 'Dibisukan', 'Aktif'),
      URL: read(obs.urlOk, 'Sesuai', 'Berbeda'), Ukuran: read(obs.sizeOk, '1000 × 1000', 'Berbeda'),
      Profil: sync + ' · ' + active,
      Pintasan: settings.hotkeysEnabled ? desktop.registered.length + ' global, ' + desktop.failed.length + ' lokal' : 'Nonaktif',
      Otomatisasi: suspended ? 'Dijeda' : automation.join(', ') || 'Nonaktif'
    };
    el('readings').replaceChildren(...Object.entries(readings).flatMap(([label, value]) => [node('dt', label), node('dd', value)]));
  }

  function render(next: State) {
    const prev = state;
    state = studio.kyIntegrationState = next;
    const { settings, desktop, obs, locked, suspended, history, secure, hasPassword } = next;
    if (prev && prev.obs.connected !== obs.connected) notify(obs.connected ? 'OBS terhubung.' : 'Koneksi OBS terputus.');
    panel.hidden = el('strip').hidden = false;
    document.body.classList.toggle('obs-locked', locked);
    // Profile operations own .tab-content.inert. Lock independent descendants so finishing a save cannot unlock them.
    document.querySelectorAll<HTMLElement>('.controls-panel, .settings-grid, .catalog-page, #integration').forEach(item => { item.inert = locked; });
    text('lock', locked ? 'Buka kunci' : 'Kunci pengaturan');
    el('lock').setAttribute('aria-pressed', String(locked));
    el('add').disabled = el('configure').disabled = locked;
    text('suspend', suspended ? 'Lanjutkan otomatisasi' : 'Jeda otomatisasi');
    for (const input of panel.querySelectorAll<HTMLInputElement>('[data-pref][type=checkbox]')) input.checked = settings[input.dataset.pref as Flag];
    if (!prev || prev.hasPassword !== hasPassword) el('remember').checked = secure && hasPassword;
    el('remember').disabled = !secure;
    el('forget').hidden = !hasPassword;
    el('password').placeholder = hasPassword ? 'Tersimpan untuk ' + settings.host + ':' + settings.port : '';
    text('security', secure ? '' : 'Penyimpanan terenkripsi tidak tersedia. Sandi hanya dapat dipakai untuk sesi ini.');
    text('error', obs.error || '');
    el('disconnect').disabled = !obs.connected && !obs.connecting && !obs.error;
    if (!prev) {
      el('host').value = settings.host;
      el('port').value = String(settings.port);
      el('name').value = next.sourceName || 'KY-Poni';
    }
    const scenes = obs.connected ? obs.scenes : [];
    const target = el('scene').value;
    options(el('scene'), scenes, scenes.includes(target) ? target : obs.scene || scenes[0]);
    const local = /^(localhost|127\.0\.0\.1|::1)$/.test(settings.host);
    el('create').disabled = el('repair').disabled = !local || !scenes.length;
    text('setup-hint', !local ? 'Pemasangan otomatis hanya tersedia untuk OBS di PC ini.' :
      obs.connected ? 'Sumber memakai URL lokal KY-Poni dan ukuran 1000 × 1000 piksel. Posisi hanya berlaku saat menambahkan sumber ke scene.' : 'Hubungkan OBS untuk memilih scene tujuan.');
    text('tray', [desktop.tray ? 'Tray aktif.' : 'Tray tidak tersedia.', desktop.loginError].filter(Boolean).join(' '));
    if (historyKey !== JSON.stringify(history)) {
      historyKey = JSON.stringify(history);
      el('history').replaceChildren(...(history.length ? history : ['Belum ada aktivitas integrasi.']).map(line => node('li', line)));
    }
    renderStatus(next);
    renderRules(next);
    renderKeys(next);
  }
  bridge.onState(render);
  invoke('get');
})();
