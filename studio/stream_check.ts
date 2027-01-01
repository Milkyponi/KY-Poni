// Only aggregate state belongs here. Never copy chat, URLs, IDs or error details.
(() => {
  type Status = { status: string; overlayCount?: number; lastMessageAt?: number | null };
  type Diagnostics = {
    obs: { connected: boolean; streaming?: boolean; recording?: boolean; visible?: boolean; muted?: boolean };
    desktop: { failed: string[] };
    settings: { sceneSync: boolean };
    suspended: boolean;
  };
  const studio = window as Window & {
    kyIntegrationState?: Diagnostics;
    streamCheck?: { update: typeof update; offline: typeof offline; overlayCount: typeof overlayCount;
      lastMessage: typeof lastMessage; saved: typeof saved };
  };
  const el = (id: string) => document.getElementById(id)!;
  const labels: Record<string, string> = {
    idle: 'Belum terhubung', connecting: 'Menghubungkan…', waiting: 'Menunggu siaran',
    connected: 'Terhubung', reconnecting: 'Menghubungkan kembali…', error: 'Gagal terhubung',
  };
  const notice = el('connection-notice');
  let recovering = false;
  let noticeTimer: ReturnType<typeof setTimeout>;
  let copyTimer: ReturnType<typeof setTimeout>;
  let online = false;

  function overlayCount(count: number | null) {
    el('check-overlays').textContent = !online || count === null || !Number.isInteger(count) ? 'Belum diketahui'
      : count > 0 ? count + ' terhubung' : 'Belum terhubung';
  }

  function lastMessage(stamp: number | null) {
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

  function update(data: Status) {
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

  function saved(text: string) {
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
    const native = studio.kyIntegrationState;
    if (native) {
      const {obs,desktop,settings,suspended} = native;
      const flag = (value?: boolean | null) => value == null ? '?' : value ? 'ya' : 'tidak';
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

  studio.streamCheck = { update, offline, overlayCount, lastMessage, saved };
})();
