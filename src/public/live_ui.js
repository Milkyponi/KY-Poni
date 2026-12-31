(() => {
  const byId = id => document.getElementById(id);
  const pause = byId('live-pause');
  const hide = byId('live-hide');
  const mute = byId('live-mute');
  const clear = byId('live-clear');
  const feedback = byId('live-feedback');
  const panel = byId('stream-check');
  const form = byId('filter-form');
  const result = byId('filter-result');

  async function request(path, data) {
    const response = await fetch('/api/' + path, {
      signal: AbortSignal.timeout(5000),
      ...(data && {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)})
    });
    if (!response.ok) throw new Error('Permintaan gagal');
    return response.json();
  }

  function toggle(button, pressed, label) {
    button.setAttribute('aria-pressed', String(pressed));
    button.querySelector('span').textContent = label;
    button.title = pressed ? label : button.dataset.hint;
  }

  function duration(seconds) {
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds % 60)]
      .map(n => String(n).padStart(2, '0')).join(':');
  }

  let generation = 0;
  let pending = false;
  pause.dataset.hint = pause.title;
  mute.dataset.hint = mute.title;
  hide.dataset.hint = hide.title;
  async function refresh(action) {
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
        const key = field.id.slice(5);
        field.textContent = key === 'elapsed' ? duration(state.elapsed) : state[key];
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
  window.kyDesktop?.onState?.(state => {
    toggle(pause, state.paused, state.paused ? 'Lanjutkan' : 'Jeda');
    toggle(mute, state.muted, state.muted ? 'Bunyikan' : 'Bisukan');
    toggle(hide, state.hidden, state.hidden ? 'Tampilkan' : 'Sembunyikan');
  });

  const lists = ['blockedWords', 'blockedUsers'];
  const numbers = ['duplicateSeconds', 'emojiLimit'];
  const switches = ['blockLinks', 'exemptOwner', 'exemptModerator', 'exemptMember'];
  const fields = form.elements;
  function populate({filters}) {
    for (const key of lists) { fields[key].value = filters[key].join('\n'); fields[key].setCustomValidity(''); }
    for (const key of numbers) fields[key].value = filters[key];
    for (const key of switches) fields[key].checked = filters[key];
    byId('filter-test').disabled = byId('filter-save').disabled = false;
    result.textContent = '';
  }
  function read() {
    const filters = {};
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
  document.addEventListener('ky:config', event => populate(event.detail));
  request('config').then(populate).catch(() => { result.textContent = 'Gagal memuat filter. Buka ulang Studio.'; });
  form.addEventListener('input', () => { result.textContent = ''; });
  form.onsubmit = async event => {
    event.preventDefault();
    const save = byId('filter-save');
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
  byId('filter-test').onclick = async () => {
    if (!form.reportValidity()) return;
    const text = byId('test-message').value;
    const author = byId('test-author').value;
    if (!text.trim() && !author.trim()) {
      result.textContent = 'Isi nama atau contoh pesan untuk menguji filter.';
      return;
    }
    try {
      const role = byId('test-role').value;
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
