/// <reference path="./dashboard.types.d.ts" />
/**
 * KY-Poni - Dashboard Client Logic
 * Live Customization (Scale, Font Size, Font Family, Text Color)
 * & User Preferences Persistence (/api/config)
 */

/**
 * Escape teks sebelum dimasukkan ke template HTML.
 *
 * Dashboard banyak memakai innerHTML untuk membangun kartu tema. Data seperti
 * `name`, `tags`, dan `downloadUrl` berasal dari katalog (remote atau berkas
 * lokal yang bisa ditambahkan user), jadi tidak boleh dipercaya. Tanpa escape,
 * nama tema berisi `<img onerror=...>` akan dieksekusi di dashboard.
 */
function escapeHtml(value: unknown) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Escape untuk nilai yang masuk ke atribut JS inline, mis.
 *   onclick="installTheme('${escapeJsAttr(t.id)}', this)"
 *
 * Nilai berada di dalam string berkutip TUNGGAL di dalam atribut HTML berkutip
 * ganda. Jadi yang harus di-escape adalah:
 *   1. backslash (agar tidak jadi escape sequence)
 *   2. kutip tunggal (agar tidak menutup string JS)
 *   3. karakter HTML & < > " (agar tidak menutup atribut)
 *
 * JANGAN memakai JSON.stringify di sini: hasilnya menambahkan kutip ganda sendiri
 * sehingga `installTheme('"undertale"', ...)` — id menjadi `"undertale"` dan
 * gagal validasi isValidThemeId. Pemasangan tema jadi selalu gagal.
 */
function escapeJsAttr(value: unknown) {
  const s = String(value === undefined || value === null ? '' : value);
  return s
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const selectTheme = document.getElementById('select-theme') as HTMLSelectElement;
const selectLayout = document.getElementById('select-layout') as HTMLSelectElement;
const inputFade = document.getElementById('input-fade') as HTMLInputElement;
const selectKeep = document.getElementById('select-keep') as HTMLSelectElement;
const selectTransition = document.getElementById('select-transition') as HTMLSelectElement;
const obsUrlInput = document.getElementById('obs-url') as HTMLInputElement;
const btnCopyUrl = document.getElementById('btn-copy-url') as HTMLButtonElement;
const previewFrame = document.getElementById('preview-frame') as HTMLIFrameElement;
const previewWrapper = document.getElementById('preview-wrapper');
const previewResolution = document.getElementById('preview-resolution');

/**
 * URL OBS statis — satu-satunya string yang perlu ditempel pengguna ke Browser Source,
 * dan tidak pernah berubah saat tema atau preferensi diganti.
 *
 * Diturunkan dari origin halaman ini (bukan hardcode) supaya tetap benar bila port
 * diubah lewat env PORT. Nilainya stabil untuk satu instalasi, karena port aplikasi
 * tidak berubah selama masa pakai.
 */
// Keep theme scripts on a separate origin from the desktop bridge.
const previewOrigin = window.kyDesktop ? window.location.origin.replace('127.0.0.1','localhost') : window.location.origin;
const STATIC_OVERLAY_URL = `${previewOrigin}/overlay`;

// Customization Controls
const inputScale = document.getElementById('input-scale') as HTMLInputElement;
const labelScaleVal = document.getElementById('label-scale-val');
const labelFsizeVal = document.getElementById('label-fsize-val');
const selectFont = document.getElementById('select-font') as HTMLSelectElement;
const inputColor = document.getElementById('input-color') as HTMLInputElement;
const inputColorHex = document.getElementById('input-color-hex') as HTMLInputElement;

const FONT_SIZE_PRESETS = [
  { value: 14, label: 'Kecil' },
  { value: 16, label: 'Sedang' },
  { value: 20, label: 'Besar' },
];

function snapFontSizePreset(rawSize: unknown) {
  const n = Number(rawSize);
  if (!Number.isFinite(n) || n <= 0) return 16;
  if (n <= 14) return 14;
  if (n <= 17) return 16;
  return 20;
}

function fontSizePresetLabel(px: number) {
  const found = FONT_SIZE_PRESETS.find(p => p.value === px);
  return found ? `${found.label} (${found.value}px)` : `${px}px`;
}

const ytTargetInput = document.getElementById('yt-target') as HTMLInputElement;
const btnConnect = document.getElementById('btn-connect') as HTMLButtonElement;
// Markup asli tombol Connect (SVG + label) disimpan sekali supaya status sementara
// ("Menghubungkan...") bisa dipulihkan tanpa menduplikasi markup di dua tempat.
const CONNECT_DEFAULT_HTML = btnConnect ? btnConnect.innerHTML : '';
const btnDisconnect = document.getElementById('btn-disconnect') as HTMLButtonElement;
const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');
const streamInfo = document.getElementById('stream-info')!;
const infoLiveId = document.getElementById('info-liveid')!;
const infoMsgCount = document.getElementById('info-msgcount')!;

// Channel Profile UI Elements
const ytProfileView = document.getElementById('yt-profile-view');
const ytInputView = document.getElementById('yt-input-view');
const profileAvatar = document.getElementById('profile-avatar') as HTMLImageElement;
const profileAvatarStatus = document.getElementById('profile-avatar-status');
const profileTitle = document.getElementById('profile-title');
const profileHandle = document.getElementById('profile-handle');
const profileChannelBadge = document.getElementById('profile-channel-badge');
const btnEditTarget = document.getElementById('btn-edit-target') as HTMLButtonElement;
const btnCancelEdit = document.getElementById('btn-cancel-edit') as HTMLButtonElement;

let currentChannelProfile: StudioChannel | null = null;
let currentTarget = '';
let targetConfirmed = false;

// UI edit lock.
//
// Background heartbeats (`pollStatus()` every 5s and the SYSTEM_STATUS WebSocket message)
// both call applyStreamStatus(), which re-renders the channel profile card. Without a lock
// that re-render fires 1-5s after the user clicks "Ganti" and force-closes the input form,
// throwing away whatever they were typing. While this flag is true the background status
// feed may still update badges/dots/liveId, but it must not touch the profile/input layout.
let isEditingTarget = false;

// Channel Profile UI Helpers
function renderChannelProfile(profile: StudioChannel | null, targetFallback = '') {
  // Rendering the card is the deliberate end of edit mode (boot, connect, cancel).
  isEditingTarget = false;
  const target = targetFallback || (ytTargetInput ? ytTargetInput.value.trim() : '');
  const title = (profile && profile.title) || target || 'YouTube Channel';
  const handle = (profile && profile.handle) || target || '';
  const avatar = (profile && profile.avatar) || '';

  if (profileTitle) profileTitle.textContent = title;
  if (profileHandle) profileHandle.textContent = handle;
  if (profileAvatar) {
    if (avatar) {
      profileAvatar.src = avatar;
    } else {
      profileAvatar.src = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='44' height='44' viewBox='0 0 24 24' fill='%23888'><circle cx='12' cy='8' r='4'/><path d='M12 14c-6.1 0-8 4-8 4v2h16v-2s-1.9-4-8-4z'/></svg>";
    }
  }

  if (ytProfileView) ytProfileView.style.display = 'block';
  if (ytInputView) ytInputView.style.display = 'none';
  if (profileChannelBadge) profileChannelBadge.style.display = 'inline-block';
}

/**
 * Shows the handle input form.
 *
 * @param {boolean} allowCancel  whether the "Batal" button is offered
 * @param {boolean} markEditing  raise the edit lock so the background status feed cannot
 *                               steal the form back. Boot passes false: an empty form is
 *                               just the resting state there, and a later autoconnect
 *                               SYSTEM_STATUS must still be allowed to paint the card.
 */
function showTargetInputForm(allowCancel = true, markEditing = true) {
  // Kunci dulu sebelum menyentuh DOM: heartbeat bisa mendarat di antara dua baris ini.
  if (markEditing) isEditingTarget = true;
  if (ytProfileView) ytProfileView.style.display = 'none';
  if (ytInputView) ytInputView.style.display = 'block';
  if (btnConnect) btnConnect.style.display = 'inline-flex';
  if (btnCancelEdit) btnCancelEdit.style.display = (allowCancel && currentTarget) ? 'inline-flex' : 'none';
  if (ytTargetInput) ytTargetInput.focus();
}

if (btnEditTarget) {
  btnEditTarget.addEventListener('click', () => {
    showTargetInputForm(true);
  });
}

if (btnCancelEdit) {
  btnCancelEdit.addEventListener('click', () => {
    isEditingTarget = false;
    ytTargetInput.value = currentTarget;
    renderChannelProfile(currentChannelProfile, currentTarget);
  });
}

let currentPos = 'bottom-left';
let currentFontSize = 16;
let currentNameVariant = 'cyan';
const rememberToggle = document.getElementById('remember-theme-preferences') as HTMLInputElement;
let rememberThemePreferences = true;
let themePreferences: Record<string, StudioLook> = {};
let saveConfigTimeout: ReturnType<typeof setTimeout> | null = null;

function setFontSizeUI(rawSize: unknown) {
  currentFontSize = snapFontSizePreset(rawSize);
  if (labelFsizeVal) labelFsizeVal.textContent = fontSizePresetLabel(currentFontSize);
  document.querySelectorAll<HTMLElement>('#fsize-selector .btn-fsize').forEach(b => {
    b.classList.toggle('active', Number(b.getAttribute('data-fsize')) === currentFontSize);
  });
}

function normalizeNameVariant(rawVariant: unknown) {
  const v = String(rawVariant || '').trim().toLowerCase();
  return v === 'white' ? 'white' : 'cyan';
}

function setNameVariantUI(rawVariant: unknown) {
  currentNameVariant = normalizeNameVariant(rawVariant);
  const labelNvarVal = document.getElementById('label-nvar-val');
  if (labelNvarVal) {
    labelNvarVal.textContent = currentNameVariant === 'white' ? 'Putih' : 'Cyan';
  }
  document.querySelectorAll<HTMLElement>('#name-variant-selector .btn-nvar').forEach(b => {
    if (!b || !b.classList) return;
    b.classList.toggle('active', b.getAttribute('data-nvar') === currentNameVariant);
  });
}

function syncNameVariantVisibility(themeId: string) {
  const group = document.getElementById('p3r-name-variant-group');
  if (!group) return;
  const isP3R = String(themeId || '').trim() === 'persona3reload';
  group.hidden = !isP3R;
  if (group.style) {
    group.style.display = isP3R ? '' : 'none';
  }
}

// Boot guard: never persist during initial load. Only real user interaction may write.
let isBootstrapping = true;

// Handle Position Selector Buttons
document.querySelectorAll<HTMLElement>('#position-selector .btn-pos').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll<HTMLElement>('#position-selector .btn-pos').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentPos = btn.getAttribute('data-pos') || 'bottom-left';
    updateOverlayParams();
  });
});

// Handle Font Size Preset Buttons (Small / Medium / Large)
document.querySelectorAll<HTMLElement>('#fsize-selector .btn-fsize').forEach(btn => {
  btn.addEventListener('click', () => {
    setFontSizeUI(btn.getAttribute('data-fsize'));
    updateOverlayParams();
  });
});

// Handle Persona 3 Reload Name Color Preset Buttons (Cyan / Putih)
document.querySelectorAll<HTMLElement>('#name-variant-selector .btn-nvar').forEach(btn => {
  if (!btn || !btn.addEventListener) return;
  btn.addEventListener('click', () => {
    setNameVariantUI(btn.getAttribute('data-nvar'));
    updateOverlayParams();
  });
});

// Sync Range Sliders & Value Labels
if (inputScale) {
  inputScale.addEventListener('input', () => {
    if (labelScaleVal) labelScaleVal.textContent = `${inputScale.value}%`;
    updateOverlayParams();
  });
}

if (selectFont) {
  selectFont.addEventListener('change', updateOverlayParams);
}

// Color Picker & Hex Input Sync
if (inputColor && inputColorHex) {
  inputColor.addEventListener('input', () => {
    inputColorHex.value = inputColor.value.toUpperCase();
    updateOverlayParams();
  });

  inputColorHex.addEventListener('input', () => {
    let val = inputColorHex.value.trim();
    if (!val.startsWith('#')) val = `#${val}`;
    if (/^#[0-9A-Fa-f]{6}$/.test(val)) {
      inputColor.value = val;
      inputColorHex.value = val;
      updateOverlayParams();
    }
  });
}

// Quick Swatch Clickers
document.querySelectorAll<HTMLElement>('.btn-swatch').forEach(swatch => {
  swatch.addEventListener('click', () => {
    const col = swatch.getAttribute('data-color');
    if (col && inputColor && inputColorHex) {
      inputColor.value = col;
      inputColorHex.value = col.toUpperCase();
      updateOverlayParams();
    }
  });
});

// Dynamic 1:1 Scaled Canvas Preview (1000 x 1000 px Virtual Viewport)
function updatePreviewZoom() {
  const viewport = document.querySelector<HTMLElement>('.canvas-viewport');
  if (!viewport) return;
  const rect = viewport.getBoundingClientRect();
  const pad = 32;
  const availW = Math.max(100, rect.width - pad);
  const availH = Math.max(100, rect.height - pad);
  const size = Math.min(availW, availH);
  const zoom = Math.max(0.15, Math.min(1.0, size / 1000));

  viewport.style.setProperty('--preview-zoom', zoom.toFixed(4));
  if (previewWrapper) {
    const pxSize = Math.round(1000 * zoom);
    previewWrapper.style.width = `${pxSize}px`;
    previewWrapper.style.height = `${pxSize}px`;
  }
}

// Observe canvas viewport resize for auto-fit zoom
const viewportEl = document.querySelector<HTMLElement>('.canvas-viewport');
if (viewportEl && window.ResizeObserver) {
  const ro = new ResizeObserver(() => updatePreviewZoom());
  ro.observe(viewportEl);
}
window.addEventListener('resize', updatePreviewZoom);

// ===========================================================================
// Opsi A — Studio Interaction Layer (presentational only)
// ===========================================================================
//
// Seluruh helper di blok ini SENGAJA tidak melakukan fetch/POST dan tidak pernah
// memanggil saveUserConfig(): mereka hanya membaca nilai kontrol yang sudah ada
// lalu menuliskannya ke elemen tampilan (kartu tema, toggle arah, badge anchor,
// kotak ringkasan). Persistensi tetap satu pintu lewat scheduleSave().

const POSITION_LABELS: Record<string, string> = {
  'top-left': 'Kiri Atas',
  'top-right': 'Kanan Atas',
  'bottom-left': 'Kiri Bawah',
  'bottom-right': 'Kanan Bawah',
};

const THEME_SHORT_CODES: Record<string, string> = {
  persona5: 'P5',
  persona3reload: 'P3R',
  classic: 'CL',
  undertale: 'UT',
  cyberpunk2077: 'CP',
  aceattorney: 'AA',
};

const THEME_BANNER_CLASSES: Record<string, string> = {
  persona5: 'theme-banner-p5',
  persona3reload: 'theme-banner-p3r',
  classic: 'theme-banner-classic',
  undertale: 'theme-banner-undertale',
  cyberpunk2077: 'theme-banner-cyberpunk',
};

function positionLabel(pos: string) {
  return POSITION_LABELS[pos] || POSITION_LABELS['bottom-left'];
}

function themeShortCode(themeId: string) {
  const id = String(themeId || '');
  const meta = (typeof installedThemesMap !== 'undefined' && installedThemesMap)
    ? installedThemesMap.get(id)
    : null;
  if (meta && typeof meta.shortCode === 'string') {
    const custom = meta.shortCode.replace(/[^a-z0-9]/gi, '').slice(0, 3).toUpperCase();
    if (custom) return custom;
  }
  if (THEME_SHORT_CODES[id]) return THEME_SHORT_CODES[id];
  const fallback = id.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase();
  return fallback || 'TH';
}

/** Nama tema terpilih, tanpa penanda "(Kustom)" milik loadThemes(). */
function selectedThemeName() {
  if (!selectTheme) return '';
  const options = Array.from(selectTheme.options || []);
  const found = options.find(o => o && o.value === selectTheme.value);
  const raw = found ? (found.textContent || found.value || '') : '';
  const cleaned = String(raw).replace(/\(Kustom\)/i, '').replace(/\s+/g, ' ').trim();
  if (cleaned) return cleaned;
  return String(selectTheme.value || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim();
}

/** Label pendek font aktif: "Optima Nova (Official Persona 5)" -> "Optima Nova". */
function selectedFontShortName() {
  if (!selectFont) return '';
  const options = Array.from(selectFont.options || []);
  const found = options.find(o => o && o.value === selectFont.value);
  const raw = found ? String(found.textContent || '') : '';
  const stripped = raw.split('(')[0].replace(/\s+/g, ' ').trim();
  if (stripped) return stripped;
  return String(selectFont.value || '').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
}

function fadeSummaryLabel() {
  const raw = inputFade ? String(inputFade.value).trim() : '8';
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 'Tanpa batas waktu';
  return `${n} dtk`;
}

function currentLayoutValue() {
  const raw = selectLayout ? String(selectLayout.value || '') : '';
  return raw.startsWith('horizontal') ? 'horizontal' : 'vertical';
}

/**
 * Menyegarkan seluruh cermin visual dari kontrol tersembunyi.
 * Dipanggil dari updateOverlayParams(), applyConfigToUI(), dan loadThemes().
 */
function syncStudioVisualControls() {
  try {
    // 1) Kartu pemilih tema (kode + nama) + visibilitas kontrol khusus tema P3R.
    const activeThemeId = selectTheme ? selectTheme.value : '';
    const pickerName = document.getElementById('theme-picker-name');
    if (pickerName) pickerName.textContent = selectedThemeName();
    const pickerCode = document.getElementById('theme-picker-code');
    if (pickerCode) pickerCode.textContent = themeShortCode(activeThemeId);
    syncNameVariantVisibility(activeThemeId);

    // 2) Toggle arah aliran.
    const layout = currentLayoutValue();
    document.querySelectorAll<HTMLElement>('.btn-flow').forEach(btn => {
      if (!btn || !btn.classList) return;
      btn.classList.toggle('active', btn.getAttribute('data-layout') === layout);
    });

    // 3) Sudut overlay: label + badge di kanvas preview.
    const posLabel = positionLabel(currentPos);
    const labelPosVal = document.getElementById('label-pos-val');
    if (labelPosVal) labelPosVal.textContent = posLabel;
    const anchorBadge = document.getElementById('preview-anchor-badge');
    if (anchorBadge) anchorBadge.textContent = posLabel;

    // 4) Swatch warna aktif mengikuti hex yang sedang dipakai.
    const hex = String(inputColorHex && inputColorHex.value ? inputColorHex.value : '').trim().toUpperCase();
    document.querySelectorAll<HTMLElement>('.btn-swatch').forEach(swatch => {
      if (!swatch || !swatch.classList) return;
      const swatchColor = String(swatch.getAttribute('data-color') || '').trim().toUpperCase();
      swatch.classList.toggle('active', !!swatchColor && swatchColor === hex);
    });

    // 5) Kotak ringkasan di kedua sub-tab.
    const scaleVal = inputScale ? inputScale.value : '100';
    const summaryCustom = document.getElementById('summary-custom-text');
    const timerHint = document.getElementById('timer-hint');
    if (timerHint && inputFade && selectKeep) {
      const seconds = Number(inputFade.value);
      const count = Number(selectKeep.value);
      selectKeep.disabled = seconds === 0;
      timerHint.textContent = seconds === 0
        ? 'Durasi 0 detik mematikan timer. Pesan baru tetap bisa menggeser pesan lama.'
        : count === 0
          ? `Setiap pesan hilang setelah ${seconds} detik.`
          : `Pesan lama hilang setelah ${seconds} detik. ${count} pesan terakhir tetap tampil.`;
    }
    if (summaryCustom) {
      summaryCustom.textContent = `${fontSizePresetLabel(currentFontSize)} · ${selectedFontShortName()} · ${fadeSummaryLabel()}`;
    }
    const summaryLayout = document.getElementById('summary-layout-text');
    if (summaryLayout) {
      const layoutText = layout === 'horizontal' ? 'Horizontal' : 'Vertikal';
      summaryLayout.textContent = `${selectedThemeName()} · ${layoutText} · ${posLabel} · ${scaleVal}%`;
    }

    // 6) Isi track slider skala (CSS memakai variabel --range-pct).
    if (inputScale && inputScale.style && typeof inputScale.style.setProperty === 'function') {
      const min = Number(inputScale.min || 25);
      const max = Number(inputScale.max || 150);
      const value = Number(scaleVal);
      if (Number.isFinite(value) && max > min) {
        const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
        inputScale.style.setProperty('--range-pct', `${pct.toFixed(1)}%`);
      }
    }
  } catch (e) {
    console.warn('[KY-Poni] Gagal menyinkronkan panel Studio:', e);
  }
}

// --- Sub-tab Studio (Theme & Layout / Customization) -----------------------
function switchStudioSubtab(subtabId: string) {
  if (!subtabId) return;

  document.querySelectorAll<HTMLElement>('#studio-subtabs .subtab-btn').forEach(btn => {
    if (!btn || !btn.classList) return;
    const isTarget = btn.getAttribute('data-subtab') === subtabId;
    btn.classList.toggle('active', isTarget);
    if (btn.setAttribute) btn.setAttribute('aria-selected', isTarget ? 'true' : 'false');
  });

  document.querySelectorAll<HTMLElement>('.subtab-pane').forEach(pane => {
    if (!pane || !pane.classList) return;
    pane.classList.toggle('active', pane.id === subtabId);
  });
}

document.querySelectorAll<HTMLElement>('#studio-subtabs .subtab-btn').forEach(btn => {
  if (!btn || !btn.addEventListener) return;
  btn.addEventListener('click', () => {
    const target = (btn.dataset && btn.dataset.subtab) || btn.getAttribute('data-subtab');
    if (target) switchStudioSubtab(target);
  });
});

// --- Toggle arah aliran (Vertikal / Horizontal) ---------------------------
document.querySelectorAll<HTMLElement>('.btn-flow').forEach(btn => {
  if (!btn || !btn.addEventListener) return;
  btn.addEventListener('click', () => {
    const target = String(btn.getAttribute('data-layout') || 'vertical');
    if (selectLayout) {
      selectLayout.value = target.startsWith('horizontal') ? 'horizontal' : 'vertical';
    }
    syncStudioVisualControls();
    updateOverlayParams();
  });
});

// --- Reset preset resmi tema aktif ---------------------------------------
const btnResetThemePreset = document.getElementById('btn-reset-theme-preset') as HTMLButtonElement;
if (btnResetThemePreset && btnResetThemePreset.addEventListener) {
  btnResetThemePreset.addEventListener('click', () => {
    const themeId = selectTheme ? selectTheme.value : '';
    if (themeId) resetThemePresets(themeId);
  });
}

// --- Toggle latar preview (murni state UI lokal, tidak disimpan) ---------
const PREVIEW_BG_MODES = ['game', 'transparent'];

function applyPreviewBackground(mode: string) {
  const target = PREVIEW_BG_MODES.indexOf(mode) !== -1 ? mode : 'game';

  if (previewWrapper && previewWrapper.classList) {
    previewWrapper.classList.toggle('bg-game', target === 'game');
    previewWrapper.classList.toggle('bg-transparent', target === 'transparent');
  }

  document.querySelectorAll<HTMLElement>('#preview-bg-toggle .btn-bg-mode').forEach(btn => {
    if (!btn || !btn.classList) return;
    btn.classList.toggle('active', btn.getAttribute('data-bg') === target);
  });
}

document.querySelectorAll<HTMLElement>('#preview-bg-toggle .btn-bg-mode').forEach(btn => {
  if (!btn || !btn.addEventListener) return;
  btn.addEventListener('click', () => {
    applyPreviewBackground(String(btn.getAttribute('data-bg') || 'game'));
  });
});

// --- Preview-only "Coba Transisi" & Reduced-Motion Feedback --------------
const TRANSITION_LABELS: Record<string, string> = {
  pop: 'Pop Up',
  'slide-x': 'Slide Menyamping',
  'slide-y': 'Slide Vertikal',
  zoom: 'Zoom In',
  fade: 'Fade In',
};

const btnTestTransition = document.getElementById('btn-test-transition') as HTMLButtonElement;
const transitionPreviewStatus = document.getElementById('transition-preview-status');
const transitionMotionNote = document.getElementById('transition-motion-note');
const TEST_TRANSITION_DEFAULT_LABEL = (btnTestTransition && btnTestTransition.textContent && btnTestTransition.textContent.trim())
  ? btnTestTransition.textContent.trim()
  : 'Coba Transisi';

let previewFrameReady = false;
let previewSuspended = false;
window.kyDesktop?.onVisibility?.(visible => {
  if (previewSuspended === !visible) return;
  previewSuspended = !visible;
  previewFrameReady = false;
  if (!visible) previewFrame.src = 'about:blank';
  else if (lastPreviewUrl) previewFrame.src = lastPreviewUrl;
});
let lastPreviewUrl = '';
let previewReadyHref = '';
let previewReducedMotion: boolean | null = null;
let transitionTestRequestSeq = 0;
let activeTransitionRequestId: number | null = null;
let pendingTransitionRequest: {requestId: number; transition: string; targetUrl: string} | null = null;
let transitionTestTimeout: ReturnType<typeof setTimeout> | null = null;

function transitionLabel(id: string) {
  return TRANSITION_LABELS[id] || String(id || 'Pop Up');
}

function detectDashboardReducedMotion() {
  try {
    return Boolean(
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch (e) {
    return false;
  }
}

function isPreviewInReducedMotion() {
  return previewReducedMotion !== null ? previewReducedMotion : detectDashboardReducedMotion();
}

function updateTransitionMotionNote() {
  if (!transitionMotionNote) return;
  const reduced = isPreviewInReducedMotion();
  if (reduced) {
    transitionMotionNote.textContent = 'Preview memakai gerak minimal (prefers-reduced-motion: reduce), jadi semua transisi di Preview tampil sebagai Fade In. Pilihan tetap disimpan; OBS mengikuti preferensi gerak browser OBS sendiri.';
    transitionMotionNote.hidden = false;
    if (transitionMotionNote.style) transitionMotionNote.style.display = 'block';
  } else {
    transitionMotionNote.textContent = '';
    transitionMotionNote.hidden = true;
    if (transitionMotionNote.style) transitionMotionNote.style.display = 'none';
  }
}

function showTransitionPreviewStatus(text: string, isError = false) {
  if (!transitionPreviewStatus) return;
  transitionPreviewStatus.textContent = text;
  if (transitionPreviewStatus.classList) {
    transitionPreviewStatus.classList.toggle('is-error', Boolean(isError));
  }
  transitionPreviewStatus.hidden = !text;
  if (transitionPreviewStatus.style) {
    transitionPreviewStatus.style.display = text ? 'block' : 'none';
  }
}

function setTestTransitionLoading(loading: boolean) {
  if (!btnTestTransition) return;
  btnTestTransition.disabled = Boolean(loading);
  if (typeof btnTestTransition.setAttribute === 'function') {
    btnTestTransition.setAttribute('aria-busy', loading ? 'true' : 'false');
  }
  btnTestTransition.textContent = loading ? 'Menyiapkan...' : TEST_TRANSITION_DEFAULT_LABEL;
}

function clearTransitionTestTimer() {
  if (transitionTestTimeout) {
    clearTimeout(transitionTestTimeout);
    transitionTestTimeout = null;
  }
}

function armTransitionTestTimeout() {
  clearTransitionTestTimer();
  transitionTestTimeout = setTimeout(() => {
    transitionTestTimeout = null;
    pendingTransitionRequest = null;
    activeTransitionRequestId = null;
    setTestTransitionLoading(false);
    showTransitionPreviewStatus('Preview belum siap. Coba klik lagi setelah Preview selesai dimuat.', true);
  }, 4000);
}

function previewUrlsMatch(actualHref: string, expectedUrl: string) {
  if (!expectedUrl) return true;
  if (!actualHref) return false;
  if (actualHref === expectedUrl) return true;
  if (typeof URL !== 'function') return actualHref === expectedUrl;
  try {
    const a = new URL(actualHref, window.location.origin);
    const b = new URL(expectedUrl, window.location.origin);
    if (a.origin !== b.origin || a.pathname !== b.pathname) return false;
    const keys = ['preview', 'theme', 'layout', 'pos', 'scale', 'fsize', 'font', 'color', 'fade', 'keep', 'trans', 'nvar'];
    return keys.every(k => (a.searchParams.get(k) || '') === (b.searchParams.get(k) || ''));
  } catch (e) {
    return actualHref === expectedUrl;
  }
}

function postToPreviewFrame(payload: object) {
  if (!previewFrame || !previewFrame.contentWindow || typeof previewFrame.contentWindow.postMessage !== 'function') {
    return false;
  }
  try {
    previewFrame.contentWindow.postMessage(payload, previewOrigin);
    return true;
  } catch (e) {
    return false;
  }
}

function pingPreviewFrame() {
  postToPreviewFrame({ type: 'KYP_PREVIEW_PING' });
}

function onPreviewUrlUpdated(nextUrl: string, nextTransition: string) {
  const changed = lastPreviewUrl !== nextUrl;
  lastPreviewUrl = nextUrl;
  if (!changed) return false;

  previewFrameReady = false;
  previewReadyHref = '';

  if (activeTransitionRequestId !== null) {
    activeTransitionRequestId = null;
    if (!pendingTransitionRequest) {
      clearTransitionTestTimer();
      setTestTransitionLoading(false);
    }
  }

  if (pendingTransitionRequest) {
    pendingTransitionRequest.transition = nextTransition || (selectTransition ? selectTransition.value : 'pop');
    pendingTransitionRequest.targetUrl = nextUrl;
    showTransitionPreviewStatus(`Menyiapkan Preview untuk ${transitionLabel(pendingTransitionRequest.transition)}...`, false);
    armTransitionTestTimeout();
  }
  return true;
}

function dispatchPreviewTransitionTest(requestId: number, transition: string) {
  activeTransitionRequestId = requestId;
  const sent = postToPreviewFrame({
    type: 'KYP_PREVIEW_TEST_TRANSITION',
    requestId,
    transition,
  });
  if (!sent) {
    activeTransitionRequestId = null;
    clearTransitionTestTimer();
    setTestTransitionLoading(false);
    showTransitionPreviewStatus('Preview belum siap. Coba klik lagi setelah Preview selesai dimuat.', true);
    return false;
  }
  armTransitionTestTimeout();
  return true;
}

function triggerPreviewTransitionTest() {
  const transition = selectTransition ? selectTransition.value : 'pop';
  const label = transitionLabel(transition);

  if (!previewFrame || !previewFrame.contentWindow || typeof previewFrame.contentWindow.postMessage !== 'function') {
    showTransitionPreviewStatus('Preview belum siap. Coba klik lagi setelah Preview selesai dimuat.', true);
    return;
  }

  transitionTestRequestSeq += 1;
  const requestId = transitionTestRequestSeq;

  const isLatestFrameReady = previewFrameReady && previewUrlsMatch(previewReadyHref, lastPreviewUrl);
  if (isLatestFrameReady) {
    pendingTransitionRequest = null;
    dispatchPreviewTransitionTest(requestId, transition);
    return;
  }

  pendingTransitionRequest = {
    requestId,
    transition,
    targetUrl: lastPreviewUrl,
  };
  setTestTransitionLoading(true);
  showTransitionPreviewStatus(`Menyiapkan Preview untuk ${label}...`, false);
  armTransitionTestTimeout();
  pingPreviewFrame();
}

if (btnTestTransition && btnTestTransition.addEventListener) {
  btnTestTransition.addEventListener('click', triggerPreviewTransitionTest);
}

if (previewFrame && previewFrame.addEventListener) {
  previewFrame.addEventListener('load', pingPreviewFrame);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('message', (event) => {
    if (!event || event.origin !== previewOrigin) return;
    if (!previewFrame || !previewFrame.contentWindow || event.source !== previewFrame.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'KYP_PREVIEW_MOTION_STATE') {
      if (typeof data.reducedMotion === 'boolean') {
        previewReducedMotion = data.reducedMotion;
        updateTransitionMotionNote();
      }
      return;
    }

    if (data.type === 'KYP_PREVIEW_READY') {
      if (lastPreviewUrl && typeof data.href === 'string' && !previewUrlsMatch(data.href, lastPreviewUrl)) {
        return;
      }
      previewFrameReady = true;
      previewReadyHref = data.href || lastPreviewUrl;
      if (typeof data.reducedMotion === 'boolean') {
        previewReducedMotion = data.reducedMotion;
        updateTransitionMotionNote();
      }
      if (pendingTransitionRequest) {
        const queued = pendingTransitionRequest;
        pendingTransitionRequest = null;
        const latestTransition = selectTransition ? selectTransition.value : queued.transition;
        dispatchPreviewTransitionTest(queued.requestId, latestTransition);
      }
      return;
    }

    if (data.type === 'KYP_PREVIEW_SAMPLE_SHOWN' && pendingCustom && pendingCustom.id === data.id) {
      if (customMessageInput.value === pendingCustom.value) customMessageInput.value = '';
      pendingCustom = null;
      return;
    }

    if (data.type === 'KYP_PREVIEW_TRANSITION_RESULT') {
      if (typeof data.reducedMotion === 'boolean') {
        previewReducedMotion = data.reducedMotion;
        updateTransitionMotionNote();
      }
      if (activeTransitionRequestId === null || data.requestId !== activeTransitionRequestId) {
        return;
      }
      clearTransitionTestTimer();
      activeTransitionRequestId = null;
      setTestTransitionLoading(false);

      const label = transitionLabel(data.transition);
      if (data.reducedMotion) {
        showTransitionPreviewStatus(`Preview saja: ${label} tampil sebagai Fade In (gerak minimal Preview, bukan OBS).`, false);
      } else {
        showTransitionPreviewStatus(`Preview saja: contoh ${label} diputar (tidak dikirim ke OBS).`, false);
      }
    }
  });
}

if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  try {
    const motionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onDashboardMotionChange = (ev: MediaQueryListEvent) => {
      previewReducedMotion = Boolean(ev && ev.matches);
      updateTransitionMotionNote();
    };
    if (motionMql && typeof motionMql.addEventListener === 'function') {
      motionMql.addEventListener('change', onDashboardMotionChange);
    } else if (motionMql && typeof motionMql.addListener === 'function') {
      motionMql.addListener(onDashboardMotionChange);
    }
  } catch (e) {
    // Abaikan bila matchMedia tidak mendukung listener di lingkungan uji
  }
}

updateTransitionMotionNote();
pingPreviewFrame();

// Update OBS URL & Live Preview Frame
// NOTE: this function renders state. Persisting is a separate concern — see scheduleSave().
function updateOverlayParams() {
  const theme = selectTheme.value;
  let layout = selectLayout.value;
  if (layout.startsWith('horizontal')) {
    layout = 'horizontal';
  } else {
    layout = 'vertical';
  }
  const fade = inputFade ? inputFade.value : '8';
  const keep = selectKeep ? selectKeep.value : '1';
  const trans = selectTransition ? selectTransition.value : 'pop';
  const scale = inputScale ? inputScale.value : '100';
  const fsize = String(currentFontSize || 16);
  const font = selectFont ? selectFont.value : 'OptimaNova';
  const color = inputColorHex ? inputColorHex.value.replace('#', '') : 'FFFFFF';
  const nvar = normalizeNameVariant(currentNameVariant);
  syncThemeLook(theme, { fontFamily: font, fontSize: Number(fsize), textColor: '#' + color, nameVariant: nvar });

  // Penanda preview: iframe memakai parameter URL sebagai sumber kebenaran supaya
  // slider terasa instan tanpa menunggu simpan ke disk. Instance di OBS tidak memakai
  // penanda ini, sehingga ia mengikuti config tersimpan.
  const params = new URLSearchParams({
    preview: '1',
    theme,
    layout,
    pos: currentPos,
    scale,
    fsize,
    font,
    color,
    fade,
    keep,
    trans,
    nvar,
  });

  if (window.kyDesktop) params.set('studio','desktop');
  const previewUrl = `${previewOrigin}/overlay?${params.toString()}`;

  // URL yang disalin ke OBS SELALU statis. Preferensi sudah tinggal di config server,
  // jadi pengguna tidak perlu lagi memperbarui URL setiap kali mengganti tema.
  obsUrlInput.value = STATIC_OVERLAY_URL;
  if ((onPreviewUrlUpdated(previewUrl, trans) || previewFrame.src !== previewUrl) && !previewSuspended) {
    previewFrame.src = previewUrl;
  }

  const obsDimTip = document.getElementById('obs-dim-tip');
  if (previewResolution) {
    const layoutLabel = layout === 'horizontal' ? 'Horizontal' : 'Vertikal';
    previewResolution.textContent = `1000 × 1000 px · ${layoutLabel}`;
  }
  if (obsDimTip) {
    obsDimTip.textContent = `Browser Source OBS: Width 1000 x Height 1000 px`;
  }

  updatePreviewZoom();

  // Cermin visual panel Studio (kartu tema, toggle arah, badge anchor, ringkasan).
  // Murni render — persistensi tetap di scheduleSave() di bawah.
  syncStudioVisualControls();

  // Auto-Save User Preferences (debounced 500ms) — skipped while bootstrapping
  scheduleSave();
}

/**
 * Debounced persistence. Called from every real user interaction handler.
 * During boot we deliberately do nothing: loading saved preferences must never
 * write back to disk, otherwise a not-yet-populated dropdown silently overwrites
 * the user's stored theme/font with a default value.
 */
function scheduleSave() {
  if (isBootstrapping) return;
  markEditing(true);
  profileTools?.pending();
  showSaveState('Menunggu simpan…');
  if (saveConfigTimeout) clearTimeout(saveConfigTimeout);
  saveConfigTimeout = setTimeout(saveUserConfig, 500);
}


if (rememberToggle) rememberToggle.addEventListener('change', () => {
  rememberThemePreferences = rememberToggle.checked;
  if (rememberThemePreferences && themePreferences[selectTheme.value]) {
    applyThemePresets(selectTheme.value);
  }
  updateOverlayParams();
  saveUserConfig();
});

selectTheme.addEventListener('change', () => {
  applyThemePresets(selectTheme.value);
  updateOverlayParams();
  renderCatalogGrid();
});
selectLayout.addEventListener('change', updateOverlayParams);
if (inputFade) inputFade.addEventListener('input', updateOverlayParams);
if (selectKeep) selectKeep.addEventListener('change', updateOverlayParams);
if (selectTransition) selectTransition.addEventListener('change', updateOverlayParams);
// Draf hanya ada di form sampai server menerima permintaan koneksi.
if (ytTargetInput) {
  ytTargetInput.addEventListener('input', () => {
    isEditingTarget = true;
    if (currentTarget && !targetConfirmed) btnConnect.innerHTML = CONNECT_DEFAULT_HTML;
  });
  ytTargetInput.addEventListener('keydown', (e) => {
    if (e && e.key === 'Enter' && btnConnect && !btnConnect.disabled) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      btnConnect.click();
    }
  });
}

// Save User Configuration
//
// PENTING: hanya field yang BENAR-BENAR diubah pengguna yang dikirim.
//
// Versi lama mengirim seluruh field dari DOM setiap kali menyimpan. Kalau satu field saja
// belum sempat dipulihkan dari config tersimpan (boot belum selesai, tema belum termuat,
// atau dashboard dibuka sebelum /api/config menjawab), satu interaksi kecil — menggeser
// slider skala, misalnya — akan menuliskan nilai default ke SEMUA field dan menghapus
// preferensi streamer secara permanen. Kejadian nyata: config profil tertimpa default
// hanya karena aplikasi sempat dibuka lalu ditutup.
//
// `lastKnownConfig` adalah snapshot terakhir yang diketahui benar (dari server). Field yang
// nilainya masih sama dengan snapshot tidak ikut dikirim, sehingga tidak mungkin menimpa.
let lastKnownConfig: StudioConfig | null = null;
let saveQueue = Promise.resolve(true);
let profileTools: StudioProfiles | undefined;
let editing = false;
function markEditing(pending: boolean) {
  if (editing === pending) return;
  editing = pending;
  window.kyDesktop?.invoke('editing',{pending}).catch(console.warn);
}

let profilePending = false;
let syncingProfile = false;
async function syncDesktopProfile() {
  if (!profileTools || syncingProfile) return;
  syncingProfile = true;
  try {
    while (profilePending) {
      profilePending = false;
      await saveQueue;
      const response = await fetch('/api/profiles', {signal:AbortSignal.timeout(5000)});
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (editing || profilePending) continue;
      await applyProfile(result.config, 'activate');
      profileTools.refresh();
    }
  } catch {
    showSaveState('Gagal memuat profil. Buka ulang Studio.');
  } finally {
    syncingProfile = false;
  }
}
window.kyDesktop?.onProfile?.(() => {
  profilePending = true;
  syncDesktopProfile();
});
let undoPatch: StudioPatch | null | undefined;
const personalization: Pick<StudioConfig, 'audio' | 'appearance'> = {};
window.savePersonalization = (key, value) => {
  if (isBootstrapping) return;
  personalization[key] = structuredClone(value);
  scheduleSave();
};
window.flushPersonalization = () => saveConfigTimeout ? saveUserConfig() : saveQueue;


// Only revert the display fields touched by this edit. Other Studio windows
// may have saved unrelated theme preferences while this one was open.
function rememberEdit(before: StudioConfig, after: StudioConfig) {
  const patch: StudioPatch = {};
  for (const key of ['theme', 'layout', 'pos', 'scale', 'fade', 'keep', 'transition',
    'fontFamily', 'fontSize', 'textColor', 'nameVariant', 'rememberThemePreferences'] as const) {
    if (before[key] !== after[key]) (patch as Record<string, unknown>)[key] = before[key];
  }
  for (const key of ['audio', 'appearance'] as const) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) patch[key] = before[key];
  }
  const oldLooks = before.themePreferences || {};
  const looks = after.themePreferences || {};
  for (const id of new Set([...Object.keys(oldLooks), ...Object.keys(looks)])) {
    if (JSON.stringify(oldLooks[id]) !== JSON.stringify(looks[id])) {
      patch.themePreferences ??= {};
      patch.themePreferences[id] = oldLooks[id] ?? null;
    }
  }
  if (Object.keys(patch).length) undoPatch = patch;
}

async function applyProfile(config: StudioConfig, action: string) {
  if (['resetLayout', 'resetText'].includes(action)) rememberEdit(lastKnownConfig!, config);
  else if (!['save', 'rename'].includes(action)) undoPatch = null;

  isBootstrapping = true;
  try {
    if (!installedThemesMap.has(config.theme)) selectTheme.value = selectTheme.options[0].value;
    await applyConfigToUI(config, true);
    lastKnownConfig = config;
    renderCatalogGrid();
    if (action === 'import' || action === 'restore') {
      document.dispatchEvent(new CustomEvent('ky:config', { detail: config }));
    }
  } finally {
    isBootstrapping = false;
  }
}

async function undoStudioEdit() {
  if (!undoPatch) return;
  const res = await fetch('/api/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(undoPatch), signal: AbortSignal.timeout(8000),
  });
  const saved = await res.json();
  if (!res.ok || !saved.success || !saved.config) throw new Error('Gagal mengurungkan perubahan.');
  await applyProfile(saved.config, 'undo');
}

let saveRevision = 0;
// Respons bisa hilang setelah server menulis berkas. Kirim ulang hanya
// kolom yang belum terkonfirmasi, sekalipun nilainya kembali seperti semula.
const unconfirmed = new Set<string>();
const pendingThemes = new Set<string>();
let clearThemePreferences = false;
const saveStatus = document.getElementById('save-status');
const retrySave = document.getElementById('retry-save') as HTMLButtonElement;

function showSaveState(text: string, failed = false) {
  if (saveStatus) saveStatus.textContent = text;
  window.streamCheck?.saved(text);
  if (retrySave) retrySave.hidden = !failed;
}

if (retrySave) retrySave.addEventListener('click', () => {
  if (isBootstrapping) window.location.reload();
  else saveUserConfig();
});

async function saveUserConfig() {
  if (isBootstrapping || !lastKnownConfig) return false;
  if (saveConfigTimeout) {
    clearTimeout(saveConfigTimeout);
    saveConfigTimeout = null;
  }

  let layoutVal = selectLayout ? selectLayout.value : 'vertical';
  if (layoutVal.startsWith('horizontal')) {
    layoutVal = 'horizontal';
  } else {
    layoutVal = 'vertical';
  }

  const current = {
    ...personalization,
    target: currentTarget,
    targetConfirmed,
    channelProfile: currentChannelProfile,
    theme: selectTheme ? selectTheme.value : 'persona5',
    rememberThemePreferences,
    themePreferences: { ...themePreferences },
    clearThemePreferences,
    layout: layoutVal,
    pos: currentPos,
    scale: inputScale ? parseInt(inputScale.value, 10) : 100,
    fontSize: currentFontSize || 16,
    fontFamily: selectFont ? selectFont.value : 'OptimaNova',
    textColor: inputColorHex ? inputColorHex.value : '#FFFFFF',
    fade: inputFade ? parseInt(inputFade.value, 10) : 8,
    keep: selectKeep ? parseInt(selectKeep.value, 10) : 1,
    transition: selectTransition ? selectTransition.value : 'pop',
    nameVariant: normalizeNameVariant(currentNameVariant),
  };

  // Ambil nilai saat pengguna mengubah kontrol, tetapi hitung selisih setelah
  // respons sebelumnya. Menggeser 100 -> 120 -> 100 pun harus tersimpan berurutan.
  markEditing(true);
  const revision = ++saveRevision;
  showSaveState('Menyimpan…');
  saveQueue = saveQueue.then(() => persistChanges(current)).catch(error => {
    console.warn('Gagal menyimpan setelan:', error);
    return false;
  });
  const ok = await saveQueue;
  if (revision === saveRevision && !saveConfigTimeout) {
    showSaveState(ok ? 'Tersimpan' : 'Gagal simpan', !ok);
    if (ok) { markEditing(false); profileTools?.refresh(); }
  }
  return ok;
}

function clearAppliedPersonalization(current: Omit<StudioConfig, 'themePreferences'>) {
  for (const key of ['audio', 'appearance'] as const) {
    if (JSON.stringify(current[key]) === JSON.stringify(personalization[key])) delete personalization[key];
  }
}

async function persistChanges({ themePreferences: looks, clearThemePreferences: reset, ...current }: StudioConfig & {clearThemePreferences: boolean}) {
  if (!lastKnownConfig) return false;
  const payload: StudioPatch & Record<string, unknown> = {};
  for (const [key, value] of Object.entries(current)) {
    const changed = ['audio','appearance','channelProfile'].includes(key)
      ? JSON.stringify(value || null) !== JSON.stringify(lastKnownConfig[key as keyof StudioConfig] || null)
      : value !== lastKnownConfig[key as keyof StudioConfig];
    if (changed || unconfirmed.has(key)) payload[key] = value;
  }
  const previous = lastKnownConfig.themePreferences || {};
  for (const id of new Set([...Object.keys(previous), ...Object.keys(looks)])) {
    if (JSON.stringify(looks[id]) !== JSON.stringify(previous[id])) pendingThemes.add(id);
  }
  if (reset) payload.clearThemePreferences = true;
  if (pendingThemes.size || reset) {
    payload.themePreferences = reset ? looks
      : Object.fromEntries([...pendingThemes].map(id => [id, looks[id] ?? null]));
  }

  if (Object.keys(payload).length === 0) {
    clearAppliedPersonalization(current);
    return true;
  }
  for (const key of Object.keys(payload)) unconfirmed.add(key);
  const res = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(8000) } : {}),
  });
  if (!res.ok) return false;
  const saved = await res.json();
  if (!saved?.success || !saved.config) return false;
  const confirmed = saved.config.themePreferences || {};
  for (const [id, look] of Object.entries(payload.themePreferences || {})) {
    if (JSON.stringify(confirmed[id] ?? null) !== JSON.stringify(look)) return false;
  }
  if (reset) clearThemePreferences = false;
  // Compare future edits against this Studio's snapshot, not another tab's changes.
  rememberEdit(lastKnownConfig, { ...lastKnownConfig, ...current, themePreferences: looks });
  lastKnownConfig = { ...saved.config, themePreferences: looks };
  clearAppliedPersonalization(current);
  pendingThemes.clear();
  unconfirmed.clear();
  return Object.keys(payload).every(key => ['channelProfile', 'themePreferences', 'clearThemePreferences'].includes(key)
    || (['audio','appearance'].includes(key)
      ? JSON.stringify(lastKnownConfig![key as keyof StudioConfig]) === JSON.stringify(payload[key])
      : lastKnownConfig![key as keyof StudioConfig] === payload[key]));
}

// Load Saved Configuration on Startup
// Pure read path: populates the DOM only. Callers must run loadThemes() FIRST so every
// dynamic <option> (downloaded themes, theme-provided fonts) already exists before we
// assign .value — otherwise the browser silently blanks the field.
// This function must never trigger a write; see scheduleSave() for the guard.
async function loadSavedConfig() {
  try {
    const res = await fetch('/api/config');
    if (!res.ok) return;
    const cfg = await res.json();
    await applyConfigToUI(cfg);
  } catch (e) {
    console.warn('Gagal memuat config tersimpan:', e);
  }
}

/**
 * Applies a config object to the dashboard DOM.
 * Contains zero network writes and zero persistence side effects.
 * @param {object} cfg configuration as returned by GET /api/config
 */
async function applyConfigToUI(cfg: StudioConfig, displayOnly = false) {
  if (!cfg) return;
  window.KYAudioUI?.set(cfg.audio);
  window.KYLook?.set(cfg.appearance);
  rememberThemePreferences = cfg.rememberThemePreferences !== false;
  if (rememberToggle) rememberToggle.checked = rememberThemePreferences;
  themePreferences = { ...cfg.themePreferences };

  if (!displayOnly) {
    currentTarget = cfg.target || '';
    targetConfirmed = !!currentTarget && cfg.targetConfirmed !== false;
    currentChannelProfile = cfg.channelProfile || null;
    if (ytTargetInput) ytTargetInput.value = currentTarget;
  }
  if (cfg.theme && selectTheme) {
    // Only assign when the option genuinely exists; keeps the current selection otherwise.
    if (Array.from(selectTheme.options).some(o => o.value === cfg.theme)) {
      selectTheme.value = cfg.theme;
    }
  }
  if (cfg.layout && selectLayout) {
    const norm = cfg.layout.startsWith('horizontal') ? 'horizontal' : 'vertical';
    selectLayout.value = norm;
  }

  if (cfg.pos) {
    currentPos = cfg.pos;
    document.querySelectorAll<HTMLElement>('#position-selector .btn-pos').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-pos') === currentPos);
    });
  }

  if (cfg.scale && inputScale) {
    inputScale.value = String(cfg.scale);
    if (labelScaleVal) labelScaleVal.textContent = `${cfg.scale}%`;
  }
  if (cfg.fontSize) {
    setFontSizeUI(cfg.fontSize);
  }
  restoreSavedFont(cfg.fontFamily);
  if (cfg.textColor && inputColor && inputColorHex) {
    inputColor.value = cfg.textColor;
    inputColorHex.value = cfg.textColor.toUpperCase();
  }
  if (cfg.fade !== undefined && inputFade) inputFade.value = String(cfg.fade);
  if (cfg.keep !== undefined && selectKeep) selectKeep.value = String(cfg.keep);
  if (cfg.transition && selectTransition) {
    // Hanya dipasang bila opsinya benar-benar ada, supaya config dari versi lebih
    // baru (transisi yang belum dikenal build ini) tidak mengosongkan dropdown.
    if (Array.from(selectTransition.options).some(o => o.value === cfg.transition)) {
      selectTransition.value = cfg.transition;
    }
  }
  setNameVariantUI(cfg.nameVariant || 'cyan');
  if (cfg.theme && selectTheme && cfg.theme !== selectTheme.value && !installedThemesMap.has(cfg.theme)) {
    applyThemePresets(selectTheme.value);
  }

  if (!displayOnly) {
    if (targetConfirmed) {
      renderChannelProfile(currentChannelProfile, currentTarget);
    } else {
      if (currentTarget) btnConnect.textContent = 'Hubungkan ulang';
      // Belum ada target tersimpan: form kosong adalah keadaan diam, bukan sesi edit.
      // Jangan pasang kunci supaya autoconnect tetap boleh menggambar kartu profil.
      showTargetInputForm(false, false);
    }
  }
  syncStudioVisualControls();
  updateOverlayParams();
}

const COPY_URL_DEFAULT_HTML = btnCopyUrl ? btnCopyUrl.innerHTML : '';

// Copy URL
btnCopyUrl.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(obsUrlInput.value);
    if (btnCopyUrl) {
      btnCopyUrl.classList.add('is-copied');
      btnCopyUrl.innerHTML = 'Tersalin!';
    }
    setTimeout(() => {
      if (btnCopyUrl) {
        btnCopyUrl.classList.remove('is-copied');
        if (COPY_URL_DEFAULT_HTML) btnCopyUrl.innerHTML = COPY_URL_DEFAULT_HTML;
      }
    }, 1800);
  } catch (e) {
    obsUrlInput.select();
    document.execCommand('copy');
    alert('URL OBS telah disalin!');
  }
});

// YouTube Connection API
btnConnect.addEventListener('click', async () => {
  const target = ytTargetInput.value.trim();
  if (!target) {
    alert('Masukkan handle YouTube, Channel ID, atau URL live stream terlebih dahulu.');
    return;
  }

  btnConnect.disabled = true;
  ytTargetInput.disabled = true;
  if (btnCancelEdit) btnCancelEdit.disabled = true;
  btnConnect.innerHTML = 'Menghubungkan...';
  setUIStatus('connecting', `Menghubungkan ke ${target}...`);

  try {
    const res = await fetch('/api/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal terhubung');

    // Koneksi berhasil = niat mengedit sudah selesai. Lepas kunci sebelum render supaya
    // kartu profil tidak bisa tertahan di form input bila render melempar error.
    isEditingTarget = false;
    currentTarget = target;
    targetConfirmed = true;
    ytTargetInput.value = target;
    currentChannelProfile = data.profile || null;
    renderChannelProfile(currentChannelProfile, target);

    // Jangan mengklaim "Terhubung" sebelum server melaporkan status sebenarnya.
    // Server bisa langsung 'connected', atau 'waiting' bila kanal belum menyiarkan.
    saveUserConfig();
    await pollStatus();
  } catch (err) {
    // Gagal terhubung berarti pengguna MASIH mengedit: biarkan kunci terpasang agar
    // heartbeat tidak menutup form sebelum ia memperbaiki target atau menekan Cancel.
    alert(`Error koneksi: ${(err as Error).message}`);
    setUIStatus('error', (err as Error).message);
  } finally {
    btnConnect.disabled = false;
    ytTargetInput.disabled = false;
    if (btnCancelEdit) btnCancelEdit.disabled = false;
    btnConnect.innerHTML = CONNECT_DEFAULT_HTML || 'Hubungkan';
  }
});

btnDisconnect.addEventListener('click', async () => {
  try {
    await fetch('/api/disconnect', { method: 'POST' });
    setUIStatus('idle', 'Belum terhubung');
    btnConnect.style.display = 'inline-flex';
    btnDisconnect.style.display = 'none';
    streamInfo.style.display = 'none';
  } catch (e) {
    console.error(e);
  }
});

function setUIStatus(state: string, label: string) {
  if (statusDot) statusDot.className = `status-dot ${state}`;
  if (statusText) statusText.textContent = label;
  const settingsStatus = document.getElementById('settings-status-text');
  if (settingsStatus) {
    settingsStatus.textContent = label;
    if (state === 'connected') settingsStatus.style.color = 'var(--accent-green)';
    else if (state === 'connecting') settingsStatus.style.color = 'var(--accent-yellow)';
    else if (state === 'error') settingsStatus.style.color = 'var(--red-text)';
    else settingsStatus.style.color = 'var(--text-muted)';
  }
}

// Topbar Tab Navigation
function switchTab(tabId: string) {
  document.querySelectorAll<HTMLElement>('.top-nav .nav-tab').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId);
  });

  document.querySelectorAll<HTMLElement>('.tab-content').forEach(pane => {
    pane.classList.toggle('active', pane.id === tabId);
  });

  if (tabId === 'tab-catalog') {
    loadCatalog();
  }
}

async function selectThemeFromCatalog(themeId: string) {
  if (selectTheme) {
    // Langsung simpan agar OBS berganti seketika.
    selectTheme.value = themeId;
    applyThemePresets(themeId);
    updateOverlayParams();
    renderCatalogGrid();
    switchTab('tab-studio');
    await saveUserConfig();
  }
}

/**
 * Explicit "reset to this theme's official look" action (Studio -> Customization).
 * Berguna bila pengguna sudah mengubah font/ukuran/warna lalu ingin kembali ke preset tema aktif.
 */
function resetThemePresets(themeId: string) {
  if (!confirm(`Kembalikan font, ukuran, warna teks, dan warna nama ke preset tema "${selectedThemeName()}"?`)) return;
  delete themePreferences[themeId];
  applyThemePresets(themeId);
  updateOverlayParams();
  renderCatalogGrid();
  saveUserConfig();
}

async function resetAllPreferences() {
  if (!confirm('Hapus pilihan tampilan semua tema dan kembalikan overlay ke setelan awal Persona 5?')) return;

  themePreferences = {};
  clearThemePreferences = true;
  rememberThemePreferences = true;
  if (rememberToggle) rememberToggle.checked = true;
  if (selectTheme) {
    if (Array.from(selectTheme.options || []).some(o => o && o.value === 'persona5')) {
      selectTheme.value = 'persona5';
    } else if (selectTheme.options && selectTheme.options.length > 0) {
      selectTheme.value = selectTheme.options[0].value;
    } else {
      selectTheme.value = 'persona5';
    }
  }
  if (selectLayout) selectLayout.value = 'vertical';
  if (inputScale) inputScale.value = String(100);
  if (labelScaleVal) labelScaleVal.textContent = '100%';
  setFontSizeUI(16);
  if (selectFont) selectFont.value = 'OptimaNova';
  if (inputColor) inputColor.value = '#ffffff';
  if (inputColorHex) inputColorHex.value = '#FFFFFF';
  if (inputFade) inputFade.value = String(8);
  if (selectKeep) selectKeep.value = '1';
  if (selectTransition) selectTransition.value = 'pop';
  setNameVariantUI('cyan');

  currentPos = 'bottom-left';
  document.querySelectorAll<HTMLElement>('#position-selector .btn-pos').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-pos') === 'bottom-left');
  });

  updateOverlayParams();
  renderCatalogGrid();
  if (await saveUserConfig()) {
    alert('Tampilan kembali ke setelan awal.');
  }
}

// Simulator Trigger
let sampleSequence = 0;
let pendingCustom: {id: string; value: string} | null = null;

function sendPreviewSample(payload: StudioSample) {
  const item = {
    id: 'preview-sample-' + (++sampleSequence),
    type: payload.type,
    author: {
      name: payload.author,
      channelId: '',
      avatar: payload.avatar || '',
      badges: payload.badges || [],
    },
    rawText: payload.message,
    message: escapeHtml(payload.message),
    superchat: payload.amount ? { amount: payload.amount, color: '#E60012' } : null,
    timestamp: Date.now(),
  };
  if (!previewFrameReady || !previewUrlsMatch(previewReadyHref, lastPreviewUrl) ||
      !postToPreviewFrame({ type: 'KYP_PREVIEW_SAMPLE', item })) {
    alert('Preview belum siap. Coba lagi setelah Preview dimuat.');
    return null;
  }
  return item.id;
}

document.getElementById('clear-preview')?.addEventListener('click', () => {
  clearTransitionTestTimer();
  pendingTransitionRequest = null;
  activeTransitionRequestId = null;
  setTestTransitionLoading(false);
  showTransitionPreviewStatus('');
  postToPreviewFrame({ type: 'KYP_PREVIEW_CLEAR' });
});

function simulateEvent(preset: string) {
  let payload: Partial<StudioSample> = {};

  if (preset === 'chat_ryuji') {
    payload = {
      type: 'chat',
      author: 'ViewerOne',
      avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=ViewerOne',
      message: 'Halo streamer! Keren banget overlay live chat-nya!',
    };
  } else if (preset === 'chat_morgana') {
    payload = {
      type: 'chat',
      author: 'MilkyPoni',
      avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=MilkyPoni',
      badges: [{ type: 'owner', label: 'OWNER' }],
      message: 'Halo semuanya, selamat datang di live stream!',
    };
  } else if (preset === 'chat_makoto') {
    payload = {
      type: 'chat',
      author: 'ModTeam',
      avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=ModTeam',
      badges: [{ type: 'mod', label: 'MOD' }],
      message: 'Mohon jaga ketertiban dan patuhi aturan stream ya.',
    };
  } else if (preset === 'member_ann') {
    payload = {
      type: 'membership',
      author: 'MemberStar',
      avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=MemberStar',
      badges: [{ type: 'member', label: 'MEMBER' }],
      message: 'Baru saja bergabung menjadi Member Tier 1!',
    };
  } else if (preset === 'superchat_50k') {
    payload = {
      type: 'superchat',
      author: 'Supporter',
      avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=Supporter',
      amount: 'Rp 50.000',
      message: 'Semangat terus live streaming-nya, Bos!',
    };
  }

  if (payload.type) sendPreviewSample(payload as StudioSample);
}

function simulateCustom() {
  const value = customMessageInput?.value;
  if (!value?.trim()) {
    customMessageInput?.focus();
    return;
  }
  const id = sendPreviewSample({ type: 'chat', author: 'MilkyViewer', message: value.trim() });
  pendingCustom = id ? { id, value } : null;
}

async function testObs(button: HTMLButtonElement) {
  if (!confirm('Tampilkan “TES KY-Poni” di overlay selama 4 detik? Penonton dapat melihatnya jika kamu sedang siaran.')) return;
  button.disabled = true;
  button.textContent = 'Mengirim…';
  try {
    const response = await fetch('/api/test-overlay', { method: 'POST' });
    if (!response.ok) throw new Error();
    button.textContent = 'TES dikirim';
    await new Promise(resolve => setTimeout(resolve, 4000));
  } catch (e) {
    alert('Gagal mengirim tes ke overlay. Coba lagi.');
  } finally {
    button.textContent = 'Uji OBS';
    button.disabled = false;
  }
}

const customMessageInput = document.getElementById('custom-message') as HTMLInputElement;
if (customMessageInput && customMessageInput.addEventListener) {
  customMessageInput.addEventListener('keydown', (e) => {
    if (e && e.key === 'Enter' && !e.isComposing) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      simulateCustom();
    }
  });
}

// Theme Management & Presets (Phase 5/6)
let installedThemesMap = new Map<string, StudioTheme>();

function officialThemeLook(themeId: string) {
  const p = installedThemesMap.get(themeId)?.presets || {};
  return {
    fontFamily: p.fontFamily || 'OptimaNova',
    fontSize: snapFontSizePreset(p.fontSize || 16),
    textColor: (p.textColor || '#FFFFFF').toUpperCase(),
    nameVariant: normalizeNameVariant(p.nameVariant),
  };
}

function syncThemeLook(themeId: string, look: StudioLook) {
  if (!themeId) return;
  const preset = officialThemeLook(themeId);
  look.textColor = look.textColor.toUpperCase();
  const custom = (Object.keys(preset) as (keyof StudioLook)[]).some(key => look[key] !== preset[key]);
  const status = document.getElementById('theme-style-status');
  if (status) status.textContent = custom ? 'Kustom' : 'Preset resmi';
  // Simpan di memori sebelum debounce agar perpindahan cepat tidak membuang edit.
  if (!rememberThemePreferences) return;
  if (custom) themePreferences[themeId] = look;
  else delete themePreferences[themeId];
}

function applyThemePresets(themeId: string) {
  const themeMeta = installedThemesMap.get(themeId);
  if (!themeMeta) return;
  const saved = rememberThemePreferences && themePreferences[themeId];
  const p = { ...officialThemeLook(themeId), ...saved };

  // Terapkan preset visual resmi tema (font, ukuran teks, warna teks).
  // Arah aliran (Vertikal/Horizontal) sengaja TIDAK diubah di sini supaya
  // layout OBS yang sudah dipilih streamer tetap terjaga saat berganti tema.
  if (p.fontFamily && selectFont) {
    const opts = Array.from(selectFont.options || []);
    if (!opts.some(o => o && o.value === p.fontFamily)) {
      const fontMeta = Array.isArray(themeMeta.fonts)
        ? themeMeta.fonts.find(f => f && f.name === p.fontFamily)
        : null;
      const opt = document.createElement('option');
      opt.value = p.fontFamily;
      opt.textContent = (fontMeta && fontMeta.label) || p.fontFamily;
      selectFont.appendChild(opt);
    }
    selectFont.value = p.fontFamily;
  }
  if (p.fontSize) {
    setFontSizeUI(p.fontSize);
  }
  if (p.textColor && inputColor && inputColorHex) {
    inputColor.value = p.textColor;
    inputColorHex.value = p.textColor.toUpperCase();
  }
  setNameVariantUI(p.nameVariant || 'cyan');
}

function restoreSavedFont(font: string) {
  if (!font || !selectFont) return;
  if (!Array.from(selectFont.options).some(o => o.value === font)) {
    const opt = document.createElement('option');
    opt.value = font;
    opt.textContent = `${font} (Tersimpan)`;
    selectFont.appendChild(opt);
  }
  selectFont.value = font;
}

function updateFontDropdown(themes: StudioTheme[]) {
  if (!selectFont) return;
  const currentFont = selectFont.value;

  const baseFonts = [
    { name: 'OptimaNova', label: 'Optima Nova (Official Persona 5)' },
    { name: 'Space Grotesk', label: 'Space Grotesk (Default Anime)' },
    { name: 'Inter', label: 'Inter (Clean Ultra Legible)' },
    { name: 'Bebas Neue', label: 'Bebas Neue (Punchy Comic All-Caps)' },
    { name: 'Bangers', label: 'Bangers (Western Comic)' },
    { name: 'Montserrat', label: 'Montserrat (Modern Bold)' },
    { name: 'VT323', label: 'VT323 (Retro 8-Bit Pixel)' },
  ];

  const themeFonts: StudioFont[] = [];
  const seen = new Set(baseFonts.map(f => f.name));

  (themes || []).forEach(t => {
    if (Array.isArray(t.fonts)) {
      t.fonts.forEach(f => {
        if (!seen.has(f.name)) {
          seen.add(f.name);
          themeFonts.push(f);
        }
      });
    }
  });

  selectFont.innerHTML = [
    ...themeFonts.map(f => `<option value="${f.name}">${f.label || f.name}</option>`),
    ...baseFonts.map(f => `<option value="${f.name}">${f.label || f.name}</option>`),
  ].join('');

  restoreSavedFont(currentFont);
}

/**
 * Populates the theme dropdown from installed themes.
 * @param {string|null} preferredTheme  theme id to keep selected (falls back to current DOM value)
 * The dropdown is rebuilt from scratch each call, so we must re-select deliberately:
 * an empty <select> would otherwise resolve to the first option and silently change the theme.
 */
async function loadThemes(preferredTheme: string | null = null) {
  if (!selectTheme) return;
  try {
    const res = await fetch('/api/themes');
    const data: {themes: StudioTheme[]} = await res.json();
    if (!data.themes || data.themes.length === 0) return;

    installedThemesMap = new Map(data.themes.map(t => [t.id, t]));
    updateFontDropdown(data.themes);

    const wanted = preferredTheme || selectTheme.value;
    const exists = data.themes.some(t => t.id === wanted);
    // Keep the stored theme when it is still installed; only then fall back.
    const resolved = exists ? wanted : data.themes[0].id;

    selectTheme.innerHTML = data.themes.map(t => `
      <option value="${escapeHtml(t.id)}" ${t.id === resolved ? 'selected' : ''}>
        ${escapeHtml(t.name)} ${t.isBuiltIn ? '' : '(Kustom)'}
      </option>
    `).join('');

    selectTheme.value = resolved;
    // Dropdown dibangun ulang → cermin visual (kartu tema + ringkasan) harus ikut segar.
    syncStudioVisualControls();
    return resolved;
  } catch (e) {
    console.error('Failed to load themes:', e);
  }
}

async function installTheme(themeId: string, downloadUrl: string, btn: HTMLButtonElement) {
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = 'Mengunduh &amp; Memasang...';
  }

  try {
    const res = await fetch('/api/themes/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ themeId, downloadUrl }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal memasang tema');

    await loadThemes(themeId);
    selectTheme.value = themeId;
    applyThemePresets(themeId);
    updateOverlayParams();
    // Flush the new preference immediately instead of waiting for the debounce,
    // so a fast window close right after install cannot lose the selection.
    const activated = await saveUserConfig();
    await loadCatalog();
    switchTab('tab-studio');
    alert(activated ? 'Tema terpasang dan aktif.' : 'Tema terpasang. Klik Coba lagi untuk menyimpan pilihan tema.');
  } catch (err) {
    alert(`Error pemasangan tema: ${(err as Error).message}`);
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = 'Unduh &amp; Pasang';
    }
  }
}

async function deleteTheme(themeId: string, btn: HTMLButtonElement) {
  if (!confirm(`Hapus tema "${themeId}" beserta seluruh preset dan font bawaannya?`)) return;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = 'Menghapus...';
  }

  try {
    const res = await fetch('/api/themes/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ themeId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus tema');

    // Tangkap status aktif SEBELUM loadThemes() menulis ulang selectTheme.value.
    // Sebelumnya pengecekan dilakukan sesudah loadThemes(), sehingga kondisi
    // `selectTheme.value === themeId` selalu false dan config/OBS tetap nyangkut
    // di tema yang sudah dihapus.
    const wasActive = !!(selectTheme && selectTheme.value === themeId);
    const remaining = await loadThemes();
    if (wasActive || !remaining) {
      const fallback = remaining || 'persona5';
      if (selectTheme) selectTheme.value = fallback;
      applyThemePresets(fallback);
      updateOverlayParams();
      await saveUserConfig();
    }
    await loadCatalog();
    alert(`Tema "${themeId}" berhasil dihapus.`);
  } catch (e) {
    alert(`Error: ${(e as Error).message}`);
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = 'Hapus';
    }
  }
}

async function openThemesFolder() {
  console.log('Themes are managed dynamically via In-App Catalog.');
}

// ===========================================================================
// Tab Katalog (Opsi A): filter instan dari cache + kartu tanpa emoji
// ===========================================================================
//
// `currentCatalogFilter` dan `cachedCatalogThemes` sengaja disimpan di level modul
// supaya klik filter tidak memicu request baru: server hanya dipanggil sekali per
// loadCatalog()/refresh, sisanya render ulang dari memori.

let currentCatalogFilter = 'all';
let cachedCatalogThemes: StudioTheme[] = [];

const CATALOG_FILTERS = ['all', 'installed', 'online'];

/** Satu-satunya definisi "terpasang" — katalog mengirim `installed`, API lain `isInstalled`. */
function isCatalogThemeInstalled(theme: StudioTheme) {
  return !!(theme && (theme.isInstalled === true || theme.installed === true));
}

function catalogStatusBadge(theme: StudioTheme, installed: boolean) {
  const activeId = selectTheme ? selectTheme.value : '';
  if (theme && theme.id === activeId) return '<span class="theme-status-badge is-active">Aktif</span>';
  if (installed) return '<span class="theme-status-badge is-installed">Terpasang</span>';
  return '<span class="theme-status-badge is-online">Online</span>';
}

function catalogSourceMeta(theme: StudioTheme, installed: boolean) {
  if (!installed) return 'Gratis · Unduh otomatis';
  if (theme && theme.isBuiltIn === true) return 'Bawaan aplikasi';
  return 'Terpasang lokal';
}

// Ikon stroke kecil (seragam dengan index.html) menggantikan emoji.
const ICON_TRASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>';
const ICON_DOWNLOAD = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';

/**
 * Allowlist URL gambar pratinjau katalog (`previewImage`).
 *
 * `previewImage` datang dari katalog remote (raw.githubusercontent.com) atau dari
 * `theme.json` tema lokal yang bisa saja ditulis user. Nilainya masuk ke atribut
 * `src`, jadi tanpa validasi ketat nilai seperti `javascript:alert(1)`,
 * `data:image/svg+xml,...` atau URL eksternal bebas akan jadi permukaan XSS /
 * pelacakan. Fungsi ini fail-closed: apa pun yang tidak persis memenuhi kontrak
 * resmi di bawah menghasilkan `null` dan pemanggil memakai fallback mockup.
 *
 * Kontrak yang diterima HANYA:
 *   - `https://raw.githubusercontent.com/Milkyponi/ky-poni-themes/...` (aset katalog resmi)
 *   - path lokal `/themes/...` (aset tema yang dipasang di mesin ini)
 * dengan ekstensi `.png`, `.webp`, atau `.jpg` (query string diabaikan), tanpa
 * `..`, tanpa spasi/kutip/newline/backslash.
 */
const CATALOG_PREVIEW_ALLOWED_HOST = 'raw.githubusercontent.com';
const CATALOG_PREVIEW_PATH_PREFIX = '/Milkyponi/ky-poni-themes/';
const CATALOG_PREVIEW_EXTENSIONS = ['.png', '.webp', '.jpg'];

function safeCatalogPreviewUrl(rawUrl: unknown) {
  if (typeof rawUrl !== 'string') return null;

  const raw = rawUrl.trim();
  if (!raw || raw.length > 512) return null;
  // Spasi, kutip, backtick, newline, karakter kontrol, kurung sudut, backslash:
  // semua ini tidak pernah muncul pada URL aset resmi dan hanya membuka celah
  // injeksi atribut.
  if (/[\s"'`<>\\]/.test(raw)) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(raw)) return null;
  // Protocol-relative ("//evil.example/x.png") bukan path lokal.
  if (raw.startsWith('//')) return null;

  const hasAllowedExtension = (value: string) => {
    const pathOnly = String(value).split('?')[0].split('#')[0].toLowerCase();
    return CATALOG_PREVIEW_EXTENSIONS.some(ext => pathOnly.endsWith(ext));
  };

  // A. Path lokal: /themes/<themeId>/...
  if (raw.startsWith('/')) {
    if (!raw.startsWith('/themes/')) return null;
    if (raw.includes('..')) return null;
    if (!hasAllowedExtension(raw)) return null;
    return raw;
  }

  // B. URL absolut: wajib https + host + prefix repo resmi.
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (e) {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.hostname !== CATALOG_PREVIEW_ALLOWED_HOST) return null;
  if (!parsed.pathname.startsWith(CATALOG_PREVIEW_PATH_PREFIX)) return null;
  if (parsed.pathname.includes('..')) return null;
  if (!hasAllowedExtension(parsed.pathname)) return null;

  return raw;
}

/**
 * Mockup mini di dalam banner kartu. Hanya memakai kelas banner dari dashboard.css
 * (theme-banner-p5/p3r/classic/undertale/cyberpunk) — tidak ada teks dinamis di sini,
 * jadi tidak ada permukaan XSS tambahan.
 *
 * Menerima objek tema penuh (agar `previewImage` resmi bisa dipakai) atau string
 * `themeId` untuk kompatibilitas pemanggil lama.
 */
function themeBannerVisual(theme: StudioTheme | string) {
  const t: StudioTheme = (theme && typeof theme === 'object') ? theme : { id: theme as string };
  const previewUrl = safeCatalogPreviewUrl(t.previewImage);
  if (previewUrl) {
    return `<img class="theme-banner-img" src="${escapeHtml(previewUrl)}" alt="${escapeHtml(t.name || t.id || 'Theme preview')}" loading="lazy" onerror="this.style.display='none'">`;
  }
  const themeId = t.id;

  if (themeId === 'persona5') {
    return `
      <div style="position: relative; width: 92%; height: 104px; filter: drop-shadow(3px 3px 0 rgba(0, 0, 0, 0.92));">
        <div style="position: absolute; inset: 0; display: flex; flex-direction: row; pointer-events: none;">
          <div style="width: 34.3%; height: 100%; background: url('/themes/persona5/assets/bubble_left.png') no-repeat left top; background-size: 100% 100%; flex-shrink: 0;"></div>
          <div style="flex: 1; height: 100%; background: url('/themes/persona5/assets/bubble_mid.png') no-repeat center top; background-size: 100% 100%; margin: 0 -1px;"></div>
          <div style="width: 34.6%; height: 100%; background: url('/themes/persona5/assets/bubble_right.png') no-repeat right top; background-size: 100% 100%; flex-shrink: 0;"></div>
        </div>
        <div style="position: absolute; top: 15px; left: 17%; display: flex; align-items: center; z-index: 5; font-family: 'P5Hatty', sans-serif; font-size: 11px; font-weight: 900; letter-spacing: 0.8px; transform: skewX(-14deg);">
          <span style="color: #000;">R</span>
          <span style="background: #D03D3D; color: #FFF; padding: 0 3px; margin: 0 1px; border: 1px solid #000; box-shadow: 1px 1px 0 #000; transform: rotate(-2deg);">Y</span>
          <span style="color: #000;">U</span>
          <span style="color: #000;">J</span>
          <span style="color: #000;">I</span>
        </div>
        <div style="position: absolute; top: 38px; bottom: 12px; left: 18%; right: 17%; z-index: 5; display: flex; align-items: center;">
          <div style="color: #FFFFFF; font-family: 'OptimaNova', 'Space Grotesk', sans-serif; font-size: 0.8rem; font-weight: 900; line-height: 1.22; word-break: break-word;">For real?! Lookin' cool, Joker!</div>
        </div>
      </div>
    `;
  }

  if (themeId === 'persona3reload') {
    return `
      <div style="position: relative; width: 92%; height: 104px; filter: drop-shadow(0 6px 12px rgba(0, 10, 30, 0.7));">
        <div style="position: absolute; inset: 0; display: flex; flex-direction: row; pointer-events: none;">
          <div style="width: 32.6%; height: 100%; background: url('/themes/persona3reload/assets/slices/bubble_left.png') no-repeat left top; background-size: 100% 100%; flex-shrink: 0;"></div>
          <div style="flex: 1; height: 100%; background: url('/themes/persona3reload/assets/slices/bubble_mid.png') no-repeat center top; background-size: 100% 100%; margin: 0 -1px;"></div>
          <div style="width: 31.9%; height: 100%; background: url('/themes/persona3reload/assets/slices/bubble_right.png') no-repeat right top; background-size: 100% 100%; flex-shrink: 0;"></div>
        </div>
        <div style="position: absolute; top: 20px; left: 15%; display: flex; align-items: baseline; gap: 6px; z-index: 5;">
          <span style="color: #FFFFFF; font-family: 'Agane', sans-serif; font-size: 11.5px; font-weight: 700;">Makoto Yuki</span>
          <span style="color: #00D2FF; font-family: 'Agane', sans-serif; font-size: 8px; font-weight: 800; letter-spacing: 1.2px;">TALK</span>
        </div>
        <div style="position: absolute; top: 38px; bottom: 12px; left: 15%; right: 14%; z-index: 5; display: flex; align-items: center;">
          <div style="color: #FFFFFF; font-family: 'Agane', sans-serif; font-size: 0.8rem; font-weight: 400; line-height: 1.25; word-break: break-word;">I will burn my dread and face tomorrow.</div>
        </div>
      </div>
    `;
  }

  if (themeId === 'undertale') {
    return `
      <div style="background: #000; border: 3px solid #FFF; padding: 7px 12px; width: 82%; margin-top: 18px; display: flex; flex-direction: column; gap: 4px; box-sizing: border-box;">
        <div style="display: flex; align-items: center; gap: 6px; border-bottom: 1px dashed rgba(255,255,255,0.3); padding-bottom: 3px;">
          <span style="width: 10px; height: 10px; background: #FF0000; clip-path: polygon(50% 0%, 100% 35%, 82% 100%, 50% 75%, 18% 100%, 0% 35%);"></span>
          <span style="color: #FFFF00; font-family: 'VT323', monospace; font-size: 1rem; font-weight: 700; text-transform: uppercase;">FRISK</span>
        </div>
        <div style="color: #FFFFFF; font-family: 'VT323', monospace; font-size: 1.05rem; letter-spacing: 0.5px; line-height: 1.25;">* You feel your DETERMINATION.</div>
      </div>
    `;
  }

  if (themeId === 'cyberpunk2077') {
    return `
      <div style="background: rgba(18, 24, 36, 0.95); border: 1.5px solid #FFE600; box-shadow: 0 0 14px rgba(255, 230, 0, 0.3); clip-path: polygon(0 0, calc(100% - 12px) 0, 100% 12px, 100% 100%, 12px 100%, 0 calc(100% - 12px)); padding: 7px 12px; width: 82%; margin-top: 16px; display: flex; flex-direction: column; gap: 4px; box-sizing: border-box;">
        <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(255,230,0,0.3); padding-bottom: 3px;">
          <span style="color: #00F0FF; font-family: monospace; font-size: 0.62rem;">// COMMS //</span>
          <span style="color: #FFF; font-family: 'Chakra Petch', sans-serif; font-size: 0.78rem; font-weight: 800;">NETRUNNER</span>
        </div>
        <div style="color: #FFE600; font-family: 'Chakra Petch', sans-serif; font-size: 0.85rem; font-weight: 700; line-height: 1.3;">Wake up Samurai, we have a city to burn.</div>
      </div>
    `;
  }

  // classic + tema kustom apa pun
  return `
    <div style="background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.16); backdrop-filter: blur(8px); padding: 10px 16px; border-radius: 8px; box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5); display: flex; align-items: center; gap: 11px; width: 86%; box-sizing: border-box;">
      <div style="width: 26px; height: 26px; border-radius: 50%; background: #2563EB; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path></svg>
      </div>
      <div style="min-width: 0;">
        <div style="color: #60A5FA; font-weight: 700; font-size: 0.72rem;">MilkyViewer</div>
        <div style="color: #F3F4F6; font-size: 0.8rem; line-height: 1.3;">Clean minimalist translucent style...</div>
      </div>
    </div>
  `;
}

/** Kartu satu tema. Semua data katalog di-escape sebelum masuk template. */
function catalogCardHtml(t: StudioTheme) {
  const activeId = selectTheme ? selectTheme.value : '';
  const installed = isCatalogThemeInstalled(t);
  const isActive = !!t && t.id === activeId;
  const bannerClass = THEME_BANNER_CLASSES[t.id] || 'theme-banner-classic';
  // Preview asli (previewImage) hanya dipakai bila lolos allowlist; kalau tidak,
  // banner tetap memakai mockup CSS bawaan.
  const hasPreviewImg = !!safeCatalogPreviewUrl(t && t.previewImage);
  const tags = (t.tags || []).map(tag => `<span class="theme-tag">${escapeHtml(tag)}</span>`).join('');

  let actions = '';
  if (isActive) {
    // Tema aktif: memakai tema sudah otomatis menerapkan preset resminya;
    // tombol Reset Preset tersedia satu tempat di Studio -> Customization.
    actions = '<button type="button" class="btn btn-theme-used" disabled>Dipakai</button>';
  } else if (installed) {
    if (t.isBuiltIn !== true) {
      actions += `<button type="button" class="btn btn-danger-soft" onclick="deleteTheme('${escapeJsAttr(t.id)}', this)" title="Hapus tema beserta font bawaannya">${ICON_TRASH}<span>Hapus</span></button>`;
    }
    actions += `<button type="button" class="btn btn-primary" onclick="selectThemeFromCatalog('${escapeJsAttr(t.id)}')"><span>Gunakan Tema</span></button>`;
  } else {
    actions = `<button type="button" class="btn btn-primary" onclick="installTheme('${escapeJsAttr(t.id)}', '${escapeJsAttr(t.downloadUrl)}', this)">${ICON_DOWNLOAD}<span>Unduh &amp; Pasang</span></button>`;
  }

  return `
    <div class="theme-card-large ${isActive ? 'active-theme' : ''}">
      <div class="theme-banner-preview ${bannerClass}${hasPreviewImg ? ' has-preview-img' : ''}">
        ${themeBannerVisual(t)}
        ${catalogStatusBadge(t, installed)}
      </div>
      <div class="theme-body">
        <div class="theme-name-row">
          <div class="theme-name">${escapeHtml(t.name)}</div>
        </div>
        <div class="theme-tag-row">
          ${tags}
        </div>
      </div>
      <div class="theme-card-footer">
        <span class="theme-source-meta">${catalogSourceMeta(t, installed)}</span>
        <div class="theme-card-actions">
          ${actions}
        </div>
      </div>
    </div>
  `;
}

/** Counter di bar filter katalog. */
function updateCatalogCounters() {
  const total = cachedCatalogThemes.length;
  const installed = cachedCatalogThemes.filter(isCatalogThemeInstalled).length;
  const counts: Record<string, number> = {
    'count-all': total,
    'count-installed': installed,
    'count-online': total - installed,
  };
  Object.keys(counts).forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(counts[id]);
  });
}

/** Render ulang grid dari cache (instan, tanpa request). */
function renderCatalogGrid() {
  const container = document.getElementById('catalog-showcase-grid');
  if (!container) return;

  let list = cachedCatalogThemes;
  if (currentCatalogFilter === 'installed') {
    list = cachedCatalogThemes.filter(isCatalogThemeInstalled);
  } else if (currentCatalogFilter === 'online') {
    list = cachedCatalogThemes.filter(theme => !isCatalogThemeInstalled(theme));
  }

  const cards = list.map(theme => catalogCardHtml(theme)).join('');

  if (!cards) {
    // Kelas CSS-nya belum ada di stylesheet, jadi gaya dasar diberikan inline
    // supaya kondisi kosong tetap rapi tanpa mengubah dashboard.css.
    container.innerHTML = '<div class="catalog-empty-note" style="grid-column: 1 / -1; padding: 40px 0; text-align: center; font-size: 13px; color: var(--text-muted);">Belum ada tema pada filter ini.</div>';
    return;
  }
  container.innerHTML = cards;
}

document.querySelectorAll<HTMLElement>('.btn-catalog-filter').forEach(btn => {
  if (!btn || !btn.addEventListener) return;
  btn.addEventListener('click', () => {
    const wanted = String(btn.getAttribute('data-filter') || 'all');
    currentCatalogFilter = CATALOG_FILTERS.indexOf(wanted) !== -1 ? wanted : 'all';
    document.querySelectorAll<HTMLElement>('.btn-catalog-filter').forEach(other => {
      if (!other || !other.classList) return;
      other.classList.toggle('active', other === btn);
    });
    renderCatalogGrid();
  });
});

const btnRefreshCatalog = document.getElementById('btn-refresh-catalog') as HTMLButtonElement;
const REFRESH_CATALOG_DEFAULT_HTML = btnRefreshCatalog ? btnRefreshCatalog.innerHTML : '';
if (btnRefreshCatalog && btnRefreshCatalog.addEventListener) {
  btnRefreshCatalog.addEventListener('click', async () => {
    btnRefreshCatalog.disabled = true;
    btnRefreshCatalog.innerHTML = 'Memuat...';
    try {
      await loadCatalog(true);
    } finally {
      btnRefreshCatalog.disabled = false;
      if (REFRESH_CATALOG_DEFAULT_HTML) btnRefreshCatalog.innerHTML = REFRESH_CATALOG_DEFAULT_HTML;
      else btnRefreshCatalog.textContent = 'Muat Ulang';
    }
  });
}

// Fetch Catalog and render showcase grid in Tab 2
async function loadCatalog(forceRefresh = false) {
  try {
    const url = forceRefresh ? '/api/catalog?refresh=1' : '/api/catalog';
    const res = await fetch(url);
    const data = await res.json();
    if (!data || !Array.isArray(data.themes)) return;

    // Cache dipakai ulang oleh klik filter; hanya request ini yang boleh menulisnya.
    cachedCatalogThemes = data.themes;
    updateCatalogCounters();
    renderCatalogGrid();
  } catch (e) {
    console.error('Failed to load catalog:', e);
  }
}

/**
 * Satu-satunya tempat yang menerjemahkan status ingest ke tampilan dashboard.
 *
 * Sebelumnya logika ini terduplikasi di pollStatus() dan setupUpdaterWS(), dan keduanya
 * tidak menangani status 'error' maupun 'waiting' — akibatnya kegagalan koneksi tampil
 * sebagai "Disconnected" biasa tanpa penjelasan.
 */
function applyStreamStatus(data: StudioStatus) {
  if (!data || !data.status) return;
  window.streamCheck?.update(data);

  // Layout kartu profil HANYA boleh ditimpa saat pengguna tidak sedang mengedit target.
  // Tanpa penjaga ini, heartbeat (poll 5s / WS) menutup form input beberapa detik setelah
  // "Ganti" ditekan dan mengembalikan profil lama dari server.
  // Badge, dot avatar, dan liveId di bawah tetap diperbarui walau sedang mengedit.
  const matchesTarget = !currentTarget || !data.target || data.target === currentTarget;
  if (data.profile && !isEditingTarget && matchesTarget && data.status !== 'error') {
    currentChannelProfile = data.profile;
    renderChannelProfile(data.profile, data.target || (ytTargetInput ? ytTargetInput.value.trim() : ''));
  }

  const showConnected = () => {
    if (!isEditingTarget) btnConnect.style.display = 'none';
    btnDisconnect.style.display = 'inline-flex';
    streamInfo.style.display = 'block';
  };

  switch (data.status) {
    case 'connected':
      setUIStatus('connected', `Live: ${data.target || ''}`.trim());
      showConnected();
      if (data.liveId) infoLiveId.textContent = data.liveId;
      if (typeof data.messageCount === 'number') infoMsgCount.textContent = String(data.messageCount);
      if (profileAvatarStatus) profileAvatarStatus.style.background = '#00ff88';
      if (profileChannelBadge) {
        profileChannelBadge.textContent = 'Live';
        profileChannelBadge.style.color = '#ff4444';
        profileChannelBadge.style.background = 'rgba(255, 68, 68, 0.15)';
        profileChannelBadge.style.borderColor = 'rgba(255, 68, 68, 0.3)';
      }
      break;

    case 'waiting':
      // Kanal dikenali, siaran belum dimulai. Bukan error: aplikasi akan menyambung sendiri.
      setUIStatus('connecting', 'Menunggu siaran dimulai...');
      showConnected();
      infoLiveId.textContent = data.channelId ? `menunggu (${data.channelId})` : 'menunggu siaran';
      if (profileAvatarStatus) profileAvatarStatus.style.background = '#00f0ff';
      if (profileChannelBadge) {
        profileChannelBadge.textContent = 'Standby';
        profileChannelBadge.style.color = 'var(--accent-cyan)';
        profileChannelBadge.style.background = 'rgba(0, 240, 255, 0.15)';
        profileChannelBadge.style.borderColor = 'rgba(0, 240, 255, 0.3)';
      }
      break;

    case 'connecting':
      setUIStatus('connecting', data.liveId ? 'Siaran ditemukan, menyambungkan chat...' : 'Menghubungkan...');
      showConnected();
      if (profileAvatarStatus) profileAvatarStatus.style.background = '#ffaa00';
      break;

    case 'reconnecting':
      setUIStatus('connecting', 'Sinyal drop, memulihkan koneksi stream...');
      showConnected();
      if (profileAvatarStatus) profileAvatarStatus.style.background = '#ffaa00';
      break;

    case 'error':
      // Tampilkan alasan sebenarnya, bukan sekadar "Disconnected".
      setUIStatus('error', data.error || 'Gagal terhubung ke YouTube.');
      btnConnect.style.display = 'inline-flex';
      btnDisconnect.style.display = 'none';
      streamInfo.style.display = 'none';
      if (profileAvatarStatus) profileAvatarStatus.style.background = '#888888';
      if (profileChannelBadge) {
        profileChannelBadge.textContent = 'Error';
        profileChannelBadge.style.color = 'var(--text-dim)';
        profileChannelBadge.style.background = 'rgba(255, 255, 255, 0.05)';
        profileChannelBadge.style.borderColor = 'var(--border-color)';
      }
      break;

    case 'idle':
    default:
      setUIStatus('idle', 'Belum terhubung');
      btnConnect.style.display = 'inline-flex';
      btnDisconnect.style.display = 'none';
      streamInfo.style.display = 'none';
      if (profileAvatarStatus) profileAvatarStatus.style.background = '#888888';
      if (profileChannelBadge) {
        profileChannelBadge.textContent = 'Offline';
        profileChannelBadge.style.color = 'var(--text-dim)';
        profileChannelBadge.style.background = 'rgba(255, 255, 255, 0.05)';
        profileChannelBadge.style.borderColor = 'var(--border-color)';
      }
      break;
  }
}

// Badge versi tersebar di tiga tempat (header, kartu Pengaturan, modal update).
// Satu helper supaya ketiganya tidak pernah menampilkan versi berbeda.
function applyVersionLabels(version: string) {
  if (!version) return;
  const label = `v${version}`;
  ['header-version-badge', 'settings-current-ver', 'modal-current-version'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = label;
  });
}

/** Sumber versi otoritatif saat boot: /api/version (bukan versi yang di-hardcode di HTML). */
async function loadVersionInfo() {
  try {
    const res = await fetch('/api/version');
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.version) applyVersionLabels(data.version);
  } catch (e) {
    // Versi bukan hal kritis: biarkan badge memakai nilai dari HTML.
  }
}

// Discard an older HTTP snapshot if a newer poll or a stream event arrived.
let statusRevision = 0;
let overlayRevision = 0;
let messageRevision = 0;
async function pollStatus() {
  const revision = ++statusRevision;
  const overlays = overlayRevision;
  const messages = messageRevision;
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(4000) : undefined;
    const res = await fetch('/api/status', { signal });
    if (!res.ok) throw new Error('Status tidak tersedia');
    const data = await res.json();
    if (revision !== statusRevision) return;
    if (overlays !== overlayRevision) delete data.overlayCount;
    if (messages !== messageRevision) delete data.lastMessageAt;
    if (data.version) applyVersionLabels(data.version);
    applyStreamStatus(data);
  } catch (e) {
    if (revision !== statusRevision) return;
    window.streamCheck?.offline();
    setUIStatus('error', 'Server terputus');
  }
}

// In-App Auto-Updater Logic
let currentUpdateInfo: StudioUpdate | null = null;
// Info update terakhir yang diketahui (walau modalnya sudah di-dismiss user), supaya
// tombol "Lihat Update" di tab Pengaturan selalu bisa membuka ulang modalnya.
let latestUpdateInfo: StudioUpdate | null = null;

/**
 * Menyalakan penanda pembaruan di seluruh UI: titik di tab Pengaturan, badge
 * "Tersedia vX", dan tombol buka modal. Dipanggil baik oleh cek otomatis maupun manual.
 */
function syncUpdateAvailabilityUI(info: StudioUpdate) {
  if (!info || !info.updateAvailable) return;
  latestUpdateInfo = info;
  const ver = info.latestVersion || '';

  const navDot = document.getElementById('nav-update-dot');
  if (navDot) navDot.hidden = false;

  const settingsBadge = document.getElementById('settings-update-badge');
  if (settingsBadge) {
    settingsBadge.style.display = 'inline-flex';
    settingsBadge.textContent = ver ? `Tersedia v${ver}` : 'Tersedia';
  }

  const openBtn = document.getElementById('btn-open-update-modal') as HTMLButtonElement;
  if (openBtn) openBtn.style.display = 'inline-flex';
}

const btnOpenUpdateModal = document.getElementById('btn-open-update-modal') as HTMLButtonElement;
if (btnOpenUpdateModal && btnOpenUpdateModal.addEventListener) {
  btnOpenUpdateModal.addEventListener('click', () => {
    const info = currentUpdateInfo || latestUpdateInfo;
    if (info) showUpdateModal(info);
  });
}

async function checkUpdateAuto() {
  try {
    const res = await fetch('/api/updater/check');
    if (!res.ok) return;
    const data = await res.json();

    applyVersionLabels(data.currentVersion);

    if (data.updateAvailable) {
      // Penanda UI dinyalakan SEBELUM cek dismiss: user yang pernah menutup modal
      // tetap harus punya jalan membuka update-nya lagi.
      syncUpdateAvailabilityUI(data);

      // Modal otomatis hanya muncul bila versi ini belum pernah di-dismiss.
      const dismissedVer = localStorage.getItem('ky_dismissed_update_version');
      if (dismissedVer === data.latestVersion) {
        console.log(`[KY-Poni Updater] Update v${data.latestVersion} was previously dismissed by user.`);
        return;
      }
      currentUpdateInfo = data;
      showUpdateModal(data);
    }
  } catch (e) {
    // silently ignore background check error
  }
}

async function checkUpdateManual() {
  const btn = document.getElementById('btn-check-update') as HTMLButtonElement;
  const origText = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = 'Mengecek...';
  }

  try {
    const res = await fetch('/api/updater/check');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal mengecek update');

    applyVersionLabels(data.currentVersion);

    if (data.updateAvailable) {
      syncUpdateAvailabilityUI(data);
      currentUpdateInfo = data;
      showUpdateModal(data);
    } else {
      alert(`Anda sudah menggunakan versi terbaru (v${data.currentVersion}).\nTidak ada pembaruan baru di GitHub.`);
    }
  } catch (err) {
    alert(`Gagal mengecek pembaruan: ${(err as Error).message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origText;
    }
  }
}

function showUpdateModal(info: StudioUpdate) {
  const modal = document.getElementById('update-modal');
  const versionEl = document.getElementById('modal-update-version');
  const notesEl = document.getElementById('modal-update-notes');
  const progressContainer = document.getElementById('update-progress-container');
  const btnContainer = document.getElementById('update-modal-buttons');

  if (versionEl) versionEl.textContent = `KY-Poni v${info.latestVersion}`;
  if (notesEl) notesEl.textContent = info.releaseNotes || 'Pembaruan stabilitas dan fitur baru.';
  if (progressContainer) progressContainer.style.display = 'none';
  if (btnContainer) btnContainer.style.display = 'flex';

  if (modal) modal.style.display = 'flex';
}

function dismissUpdateModal() {
  if (currentUpdateInfo && currentUpdateInfo.latestVersion) {
    localStorage.setItem('ky_dismissed_update_version', currentUpdateInfo.latestVersion);
  }
  const modal = document.getElementById('update-modal');
  if (modal) modal.style.display = 'none';
}

async function startInAppUpdate() {
  if (!currentUpdateInfo || !currentUpdateInfo.assetUrl) {
    alert('URL unduhan pembaruan tidak ditemukan.');
    return;
  }

  const btnContainer = document.getElementById('update-modal-buttons');
  const progressContainer = document.getElementById('update-progress-container');
  const progressBar = document.getElementById('update-progress-bar');
  const progressPct = document.getElementById('update-progress-pct');
  const progressStatus = document.getElementById('update-progress-status');

  if (btnContainer) btnContainer.style.display = 'none';
  if (progressContainer) progressContainer.style.display = 'flex';

  // Tombol "Update Sekarang" hidup di dalam modal; beri umpan balik langsung dan
  // pulihkan bila unduhan gagal supaya user bisa mencoba lagi tanpa menutup modal.
  const btnDoUpdate = document.getElementById('btn-do-update') as HTMLButtonElement;
  const btnDoUpdateHtml = btnDoUpdate ? btnDoUpdate.innerHTML : '';
  if (btnDoUpdate) {
    btnDoUpdate.disabled = true;
    btnDoUpdate.textContent = 'Mengunduh...';
  }

  try {
    const res = await fetch('/api/updater/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        downloadUrl: currentUpdateInfo.assetUrl,
        assetName: currentUpdateInfo.assetName,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal mengunduh');

    if (progressBar) progressBar.style.width = '100%';
    if (progressPct) progressPct.textContent = '100%';
    if (progressStatus) progressStatus.textContent = `Berhasil diunduh: ${data.fileName || ''}`;

    if (btnContainer) {
      btnContainer.innerHTML = `
        <button type="button" class="btn btn-secondary" onclick="dismissUpdateModal()">Tutup</button>
        <button type="button" class="btn btn-secondary" onclick="openDownloadedFile('${escapeJsAttr(data.filePath)}')">Buka folder</button>
        <button type="button" class="btn btn-primary" style="background: linear-gradient(135deg, #10B981, #059669); border-color: #059669;" onclick="installAndRestart('${escapeJsAttr(data.filePath)}')"><span>Pasang &amp; Mulai Ulang</span></button>
      `;
      btnContainer.style.display = 'flex';
    }
  } catch (err) {
    alert(`Error unduhan: ${(err as Error).message}`);
    if (btnContainer) btnContainer.style.display = 'flex';
    if (progressContainer) progressContainer.style.display = 'none';
    if (btnDoUpdate) {
      btnDoUpdate.disabled = false;
      if (btnDoUpdateHtml) btnDoUpdate.innerHTML = btnDoUpdateHtml;
      else btnDoUpdate.textContent = 'Perbarui Sekarang';
    }
  }
}

async function installAndRestart(filePath: string) {
  const btnContainer = document.getElementById('update-modal-buttons');
  const progressStatus = document.getElementById('update-progress-status');

  if (btnContainer) btnContainer.style.display = 'none';
  if (progressStatus) progressStatus.textContent = 'Memasang pembaruan & memuat ulang aplikasi...';

  try {
    const res = await fetch('/api/updater/restart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal memulai ulang');
    console.log('[Updater] Restart triggered:', data);
  } catch (err) {
    alert(`Gagal memasang pembaruan: ${(err as Error).message}`);
    if (btnContainer) btnContainer.style.display = 'flex';
  }
}

async function openDownloadedFile(filePath: string) {
  try {
    const res = await fetch('/api/updater/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath }),
    });
    if (!res.ok) throw new Error((await res.json()).error);
  } catch (e) {
    alert('Gagal membuka folder. ' + (e as Error).message);
  }
}

// WebSocket Listen for Update Progress & Realtime Stream Status
function setupUpdaterWS() {
  try {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    ws.onclose = () => setTimeout(setupUpdaterWS, 3000);
    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === 'SOUND_REMOVED') {
          window.KYAudioUI?.forget(payload.id);
        } else if (payload.type === 'UPDATE_DOWNLOAD_PROGRESS') {
          const progressBar = document.getElementById('update-progress-bar');
          const progressPct = document.getElementById('update-progress-pct');
          if (progressBar) progressBar.style.width = `${payload.pct}%`;
          if (progressPct) progressPct.textContent = `${payload.pct}%`;
        } else if (payload.type === 'OVERLAY_COUNT') {
          overlayRevision++;
          window.streamCheck?.overlayCount(payload.count);
        } else if (payload.type === 'CHAT_MESSAGE') {
          messageRevision++;
          window.streamCheck?.lastMessage(payload.lastMessageAt);
        } else if (payload.type === 'SYSTEM_STATUS') {
          statusRevision++;
          applyStreamStatus(payload.data);
        }
      } catch (e) {}
    };
  } catch (e) {}
}

// Startup Initialization
// ORDER MATTERS. Theme/font dropdowns must be fully populated BEFORE saved values are
// assigned, otherwise assigning .value for a downloaded theme silently resolves to ""
// and the next debounced save would overwrite the user's real preference with a default.
(async () => {
  try {
    const savedRes = await fetch('/api/config');
    if (savedRes.ok) {
      const savedCfg = await savedRes.json();
      // 1) Populate every dynamic option first, keeping the saved theme if it is installed.
      const localTheme = await loadThemes(savedCfg.theme || null);
      if (!localTheme) throw new Error('Tema lokal belum terbaca.');
      // 2) Now assign the saved values onto the fully-built DOM.
      await applyConfigToUI(savedCfg);
      lastKnownConfig = { ...savedCfg };
      isBootstrapping = false;
      showSaveState('Siap');
      profileTools = window.mountProfiles?.({
        hasTheme: id => installedThemesMap.has(id),
        canUndo: () => Boolean(undoPatch),
        flush: () => saveConfigTimeout ? saveUserConfig() : saveQueue,
        apply: applyProfile,
        undo: undoStudioEdit,
      });
      profileTools?.refresh();
      if (profilePending) syncDesktopProfile();
      document.querySelectorAll<HTMLElement>('.tab-content').forEach(panel => { panel.inert = false; });
    } else {
      throw new Error('Setelan belum terbaca.');
    }
  } catch (e) {
    showSaveState('Gagal memuat', true);
    console.warn('[KY-Poni] Startup initialisation failed:', e);
  }

  // Katalog jaringan boleh lambat tanpa menunda penyimpanan setelan lokal.
  loadCatalog();
  setupUpdaterWS();
  loadVersionInfo();
  checkUpdateAuto();
  document.getElementById('stream-check')?.addEventListener('toggle', event => {
    if (event.newState === 'open') pollStatus();
  });
  setInterval(pollStatus, 5000);
})();
