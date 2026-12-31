// Only aggregate state belongs here. Never copy chat, URLs, IDs or error details.
window.streamCheck = (() => {
  const el = id => document.getElementById(id);
  const labels = {
    idle: 'Belum terhubung', connecting: 'Menghubungkan…', waiting: 'Menunggu siaran',
    connected: 'Terhubung', reconnecting: 'Menghubungkan kembali…', error: 'Gagal terhubung',
  };
  const notice = el('connection-notice');
  let recovering = false;
  let noticeTimer;
  let copyTimer;
  let online = false;

  function overlayCount(count) {
    el('check-overlays').textContent = !online || !Number.isInteger(count) ? 'Belum diketahui'
      : count > 0 ? count + ' terhubung' : 'Belum terhubung';
  }

  function lastMessage(stamp) {
    el('check-last').textContent = !online ? 'Belum diketahui' : !stamp ? 'Belum ada pesan'
      : new Date(stamp).toLocaleTimeString('id-ID', { hour12: false });
  }

  function offline() {
    online = false;
    el('check-server').textContent = 'Terputus';
    el('check-youtube').textContent = 'Belum diketahui';
    overlayCount(null);
    lastMessage(null);
    notice.textContent = '';
  }

  function update(data) {
    online = true;
    el('check-server').textContent = 'Aktif';
    el('check-youtube').textContent = labels[data.status] || 'Belum diketahui';
    if (data.overlayCount !== undefined) overlayCount(data.overlayCount);
    if (data.lastMessageAt !== undefined) lastMessage(data.lastMessageAt);
    if (data.status !== 'connected') notice.textContent = '';
    if (recovering && data.status === 'connected') {
      notice.textContent = 'Chat YouTube terhubung kembali.';
      clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => { notice.textContent = ''; }, 4500);
    }
    if (data.status !== 'connecting') recovering = data.status === 'reconnecting';
  }

  function saved(text) {
    el('check-save').textContent = text;
  }

  el('copy-diagnostics').addEventListener('click', async () => {
    const result = el('diagnostic-result');
    const report = [
      'KY-Poni ' + el('header-version-badge').textContent,
      'Server lokal: ' + el('check-server').textContent,
      'YouTube: ' + el('check-youtube').textContent,
      'Overlay eksternal: ' + el('check-overlays').textContent,
      'Pengaturan: ' + el('save-status').textContent,
    ];
    const native = window.kyIntegrationState;
    if (native) {
      const {obs,desktop,settings,suspended} = native;
      const flag = value => value == null ? '?' : value ? 'ya' : 'tidak';
      report.push('OBS: ' + (obs.connected ? 'terhubung' : 'terputus'),
        'Siaran: ' + flag(obs.streaming) + ' · Rekaman: ' + flag(obs.recording),
        'Sumber terlihat: ' + flag(obs.visible) + ' · Dibisukan: ' + flag(obs.muted),
        'Sinkronisasi scene: ' + (suspended ? 'dijeda' : flag(settings.sceneSync)),
        'Pintasan global gagal: ' + desktop.failed.length);
    }
    try {
      await navigator.clipboard.writeText(report.join('\n'));
      result.textContent = 'Diagnostik disalin.';
    } catch {
      result.textContent = 'Gagal menyalin. Periksa izin papan klip.';
    }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { result.textContent = ''; }, 4000);
  });

  return { update, offline, overlayCount, lastMessage, saved };
})();
