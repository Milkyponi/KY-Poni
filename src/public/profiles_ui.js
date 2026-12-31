// Studio owns autosave and preview. The server owns named snapshots and backup validation.
window.mountProfiles = function mountProfiles(studio) {
  const el = id => document.getElementById(id);
  const tools = el('profile-tools');
  const backups = el('backup-tools');
  if (!tools || !backups) return;

  tools.innerHTML = `
    <div class="profile-row">
      <label for="profile-select">Profil</label>
      <select id="profile-select" disabled></select>
      <button class="btn btn-primary" id="profile-save" disabled>Simpan</button>
      <button class="btn btn-secondary" id="profile-new" disabled>Baru</button>
    </div>
    <div class="profile-row">
      <span id="profile-status" role="status">Memuat profil…</span>
      <button class="btn btn-secondary" id="profile-undo" disabled>Urungkan</button>
      <button class="btn btn-secondary" id="profile-manage" aria-controls="profile-actions" aria-expanded="false" disabled>Kelola</button>
    </div>
    <div id="profile-actions" class="profile-row" hidden>
      <button class="btn btn-secondary" id="profile-copy">Duplikat</button>
      <button class="btn btn-secondary" id="profile-rename">Ganti nama</button>
      <button class="btn btn-danger" id="profile-delete">Hapus</button>
      <button class="btn btn-secondary" id="profile-reset-layout">Reset tata letak</button>
      <button class="btn btn-secondary" id="profile-reset-text">Reset teks</button>
      <button class="btn btn-secondary" id="profile-revert">Muat ulang profil</button>
    </div>
    <p id="profile-warning" role="status"></p>
    <p id="profile-error" role="alert"></p>
    <button class="btn btn-secondary" id="profile-retry" hidden>Muat ulang Studio</button>
    <dialog id="profile-dialog" aria-labelledby="profile-title">
      <form id="profile-form">
        <h3 id="profile-title"></h3>
        <label for="profile-name">Nama profil</label>
        <input id="profile-name" type="text" maxlength="48" required pattern=".*\\S.*" autofocus>
        <div class="profile-row">
          <button class="btn btn-secondary" type="button" id="profile-cancel">Batal</button>
          <button class="btn btn-primary" type="submit">Simpan</button>
        </div>
      </form>
    </dialog>`;
  backups.classList.add('settings-card');
  backups.innerHTML = `
    <h2 class="settings-card-title">Cadangan KY-Poni</h2>
    <p class="settings-reset-desc">Cadangan JSON berisi setelan audio, tampilan, semua profil dan filter chat. Data kanal dan berkas tema tidak disertakan.</p>
    <div class="profile-row">
      <label><input type="checkbox" id="backup-sounds"> Sertakan berkas suara kustom</label>
      <button class="btn btn-secondary" id="backup-all">Ekspor semua</button>
      <button class="btn btn-secondary" id="backup-profile">Ekspor profil tersimpan</button>
      <button class="btn btn-secondary" id="backup-import">Impor JSON</button>
      <input type="file" accept=".json,application/json" id="profile-file" hidden>
      <button class="btn btn-secondary" id="backup-restore" disabled>Batalkan impor terakhir</button>
    </div>
    <p id="backup-status" role="status"></p>
    <button class="btn btn-secondary" id="backup-retry" hidden>Muat ulang Studio</button>`;

  const select = el('profile-select');
  const dialog = el('profile-dialog');
  const field = el('profile-name');
  const file = el('profile-file');
  const error = el('profile-error');
  const status = el('backup-status');
  let state;
  let busy = false;
  let revision = 0;

  function render(next) {
    state = next;
    select.replaceChildren(...state.profiles.map(name => {
      const option = document.createElement('option');
      option.value = option.textContent = name;
      return option;
    }));
    select.value = state.active;
    select.disabled = el('profile-new').disabled = el('profile-manage').disabled = false;
    el('profile-status').textContent = state.dirty ? 'Belum disimpan ke profil' : 'Sesuai profil';
    el('profile-status').dataset.dirty = String(state.dirty);
    el('profile-save').disabled = el('profile-revert').disabled = !state.dirty;
    el('profile-delete').disabled = state.profiles.length < 2;
    el('profile-undo').disabled = !studio.canUndo();
    el('backup-restore').disabled = !state.canRestore;
    el('profile-retry').hidden = true;
    const theme = state.config.theme;
    el('profile-warning').textContent = studio.hasTheme(theme) ? '' :
      `Tema “${theme}” belum terpasang. Pasang lewat Katalog atau pilih tema lain.`;
  }

  async function request(body) {
    const options = { signal: AbortSignal.timeout(body?.data || body?.includeSounds ? 60000 : 10000) };
    if (body) Object.assign(options, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const response = await fetch('/api/profiles', options);
    const result = await response.json();
    if (!response.ok) {
      el('profile-retry').hidden = false;
      el('backup-retry').hidden = false;
      throw new Error(result.error || 'Gagal memproses profil.');
    }
    return result;
  }

  async function refresh() {
    if (busy) return;
    const ticket = ++revision;
    try {
      const result = await request();
      if (ticket !== revision) return;
      render(result);
      error.textContent = '';
    } catch {
      if (ticket !== revision) return;
      error.textContent = 'Profil belum terbaca.';
      el('profile-retry').hidden = false;
    }
  }

  function download(data) {
    const link = document.createElement('a');
    link.download = data.kind === 'profile' ? 'ky-poni-profil.json' : 'ky-poni-cadangan.json';
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  async function run(action, name, data) {
    if (busy) return;
    busy = true;
    revision++;
    const expectedActive = state?.active;
    const feedback = ['import', 'restore', 'export', 'exportProfile'].includes(action) ? status : error;
    feedback.textContent = '';
    const panels = document.querySelectorAll('.tab-content');
    const focus = document.activeElement;
    panels.forEach(panel => { panel.inert = true; });
    try {
      if (!await studio.flush()) throw new Error('Gagal menyimpan tampilan. Coba lagi.');
      if (['activate', 'duplicate'].includes(action)) {
        const latest = await request();
        if (latest.active !== expectedActive) {
          el('profile-retry').hidden = false;
          throw new Error('Profil aktif berubah di jendela lain. Muat ulang Studio.');
        }
        render(latest);
        if (state.dirty && !confirm('Perubahan belum disimpan ke profil. Lanjutkan dengan versi tersimpan?')) return;
      }
      if (action === 'undo') {
        await studio.undo();
        render(await request());
        return;
      }
      const result = await request({ action, name, data, expectedActive,
        includeSounds: action.startsWith('export') && el('backup-sounds').checked === true });
      if (action === 'export' || action === 'exportProfile') {
        download(result.data);
        render(await request());
        return;
      }
      await studio.apply(result.config, action);
      render(result);
      if (action === 'import' || action === 'restore') {
        status.textContent = (action === 'import' ? 'Impor selesai. ' : 'Impor dibatalkan. ') +
          `Profil aktif “${state.active}”. ` + el('profile-warning').textContent;
      }
    } catch (e) {
      feedback.textContent = e.message;
      if (state) select.value = state.active;
    } finally {
      busy = false;
      panels.forEach(panel => { panel.inert = false; });
      focus?.focus({ preventScroll: true });
    }
  }

  const click = (id, fn) => el(id).addEventListener('click', fn);
  click('profile-retry', () => window.location.reload());
  click('backup-retry', () => window.location.reload());
  click('profile-manage', () => {
    const actions = el('profile-actions');
    actions.hidden = !actions.hidden;
    el('profile-manage').setAttribute('aria-expanded', String(!actions.hidden));
  });
  select.addEventListener('change', () => run('activate', select.value));
  click('profile-revert', () => run('activate', state.active));
  click('profile-save', () => run('save'));
  click('profile-undo', () => run('undo'));
  click('profile-reset-layout', () => run('resetLayout'));
  click('profile-reset-text', () => run('resetText'));
  click('profile-delete', () => {
    if (confirm(`Hapus profil “${state.active}” beserta perubahan tampilannya?`)) return run('delete');
  });

  function edit(action, title, value = '') {
    field.value = value;
    el('profile-title').textContent = title;
    dialog.dataset.action = action;
    dialog.showModal();
    field.select();
  }
  click('profile-new', () => edit('create', 'Profil dari tampilan saat ini'));
  click('profile-copy', () => edit('duplicate', 'Duplikat profil tersimpan'));
  click('profile-rename', () => edit('rename', 'Ganti nama profil', state.active));
  click('profile-cancel', () => dialog.close());
  el('profile-form').addEventListener('submit', event => {
    event.preventDefault();
    dialog.close();
    return run(dialog.dataset.action, field.value.trim());
  });

  click('backup-all', () => run('export'));
  click('backup-profile', () => run('exportProfile'));
  click('backup-restore', () => {
    if (confirm('Pulihkan setelan sebelum impor terakhir? Perubahan setelah impor akan hilang.')) return run('restore');
  });
  click('backup-import', () => file.click());
  file.addEventListener('change', async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    if (selected.size > 42 * 1024 * 1024) {
      status.textContent = 'Ukuran JSON melebihi 42 MB.';
      return;
    }
    let data;
    try {
      data = JSON.parse(await selected.text());
    } catch {
      status.textContent = 'Berkas JSON tidak dapat dibaca.';
      return;
    }
    if (![1, 2].includes(data?.version) || !['profile', 'backup'].includes(data.kind)) {
      status.textContent = 'Format JSON tidak sesuai dengan cadangan KY-Poni.';
      return;
    }
    const question = data.kind === 'profile' ? 'Tambahkan dan aktifkan profil dari berkas ini?' :
      'Ganti tampilan, seluruh profil dan filter chat dengan isi cadangan?';
    if (confirm(question)) return run('import', undefined, data);
  });

  function pending() {
    if (!state || busy) return;
    revision++;
    el('profile-save').disabled = false;
    el('profile-status').textContent = 'Perubahan tertunda';
    el('profile-status').dataset.dirty = 'true';
  }

  return { refresh, pending };
};
