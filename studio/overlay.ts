/**
 * KY-Poni - Core OBS Overlay Client Engine
 *
 * Open-Closed Architecture:
 * - Core Engine manages canvas positioning, directional horizontal/vertical insertion,
 *   auto-hide expiration timers, retention guards, and WebSocket event ingestion.
 * - Theme-specific DOM construction is delegated to dynamic theme plugins (/themes/:theme/renderer.js)
 *   implementing the standard Theme Plugin Contract (THEME_SPEC.md).
 *
 * Sejak v1.2.0 tampilan TIDAK lagi ditentukan oleh query string URL OBS.
 * Sumber kebenaran adalah config.json milik server lokal (lihat overlay_settings.js),
 * sehingga URL OBS bisa statis: http://localhost:19840/overlay
 *
 * Perubahan preferensi dari dashboard diterima lewat WebSocket (CONFIG_UPDATED):
 *   - perubahan kosmetik   -> diterapkan langsung tanpa reload, tanpa kedipan
 *   - perubahan struktural -> halaman memuat ulang dirinya sendiri
 *
 * v1.3.0 - Animasi MASUK chat dipindahkan dari tema ke kustomisasi pengguna.
 * Modul overlay_transitions.js memutuskan arah gerak (ikut anchor), dan berkas
 * overlay_transitions.css memegang keyframe-nya. Core hanya menandai elemen:
 *   - pesan BARU          -> kelas `kyp-entering` (ikut beranimasi)
 *   - elemen hasil rebuild-> kelas `kyp-static`   (TIDAK beranimasi)
 * Pemisahan itu wajib: tanpa penanda, satu geseran slider skala di dashboard
 * membuat seluruh tumpukan chat terbang masuk lagi di tengah siaran.
 */

(function (host: Window & typeof globalThis) {
  'use strict';

  interface OverlaySettings {
    theme: string;
    layout: string;
    pos: string;
    scale: number;
    fontSize: number;
    fontFamily: string;
    textColor: string;
    fade: number;
    keep: number;
    max: number;
    transition: string;
    nameVariant: string;
    appearance?: unknown;
  }

  type Config = Partial<OverlaySettings> & { audio?: unknown };

  interface ThemeContext extends Omit<OverlaySettings, 'fontSize' | 'fontFamily' | 'textColor' | 'appearance'> {
    fsize: number;
    font: string;
    color: string;
    isHorizontal: boolean;
    isRightPos: boolean;
    isTopPos: boolean;
    isPrependFlow: boolean;
  }

  interface ChatItem {
    id: string;
    type?: string;
    author?: { name: string; channelId?: string; avatar?: string; badges?: unknown[] };
    message?: string;
    rawText?: string;
    timestamp?: number;
  }

  interface ThemeRenderer {
    onLoad?(context: ThemeContext): void;
    renderMessage(item: ChatItem, context: ThemeContext): HTMLElement | null;
  }

  interface SoundPlayer {
    stop(): void;
    forget(id?: string): void;
    preview(role: string, theme: string, audio: unknown): void;
    play(item: ChatItem, theme: string | undefined, audio: unknown): void;
  }

  interface OverlayPlugins {
    KYPoniSettings?: {
      resolveSettings(options: { search: string; config: Config | null; preview: boolean }): OverlaySettings;
      structuralChanged(previous: OverlaySettings, next: OverlaySettings): boolean;
      changedKeys(previous: OverlaySettings, next: OverlaySettings): string[];
    };
    KYPoniTransitions?: {
      normalize(value: unknown): string | undefined;
      resolve(transition: string, pos: string): object;
      applyToCanvas(canvas: HTMLElement, resolution: object, root: HTMLElement): void;
    };
    KYPoniTheme?: ThemeRenderer | null;
    KYAppearance?: {
      normalize(value: unknown): { maxMessages: number };
      set(value: unknown): void;
      read(): { speed: number; maxMessages: number };
      apply(el: HTMLElement, role?: string): void;
    };
    KYSounds?: { create(): SoundPlayer; roleOf(item: ChatItem): string };
  }

  interface PreviewRequest { requestId: unknown; transition: unknown }
  type PreviewMessage =
    | { type: 'KYP_PREVIEW_PING' | 'KYP_PREVIEW_CLEAR' }
    | { type: 'KYP_PREVIEW_SAMPLE'; item: ChatItem }
    | ({ type: 'KYP_PREVIEW_TEST_TRANSITION' } & PreviewRequest);
  type Broadcast =
    | { type: 'SYSTEM_STATUS' | 'LIVE_STATE'; data?: Partial<typeof live> }
    | { type: 'SOUND_REMOVED'; id: string }
    | { type: 'OVERLAY_CLEAR' | 'OVERLAY_TEST' }
    | { type: 'AUDIO_TEST'; data: { role: string; theme: string; audio: unknown } }
    | { type: 'CHAT_MESSAGE'; data: ChatItem; audible?: boolean }
    | { type: 'CONFIG_UPDATED'; config?: Config };

  const window = host as typeof host & OverlayPlugins;

  if (!window.KYPoniSettings) {
    console.error('[KY-Poni Core Overlay] overlay_settings.js tidak termuat. Overlay tidak dapat berjalan.');
    return;
  }

  const Settings = window.KYPoniSettings;

  // Resolver arah transisi. Bila gagal termuat, overlay tetap HARUS jalan:
  // tanpa modul ini semua pesan dirender tanpa animasi masuk, bukan layar kosong.
  var Transitions = window.KYPoniTransitions || null;
  if (!Transitions) {
    console.warn('[KY-Poni Core Overlay] overlay_transitions.js tidak termuat. Animasi masuk dinonaktifkan.');
  }

  var urlParams = new URLSearchParams(window.location.search);

  // Mode preview = iframe di dashboard. Di mode ini parameter URL menang, supaya
  // slider terasa instan tanpa menunggu simpan ke disk.
  var isPreview = urlParams.get('preview') === '1';
  var parentOrigin = urlParams.get('studio') === 'desktop'
    ? window.location.origin.replace('localhost','127.0.0.1') : window.location.origin;

  var player = !isPreview && window.KYSounds ? window.KYSounds.create() : null;
  var audioConfig: unknown = null;
  var live = { muted: false, paused: false, hidden: false };

  function isSilent() {
    return live.muted || live.paused || live.hidden;
  }

  // Cache khusus profil Chromium OBS. Dashboard TIDAK boleh menulis kunci ini:
  // kalau dua sisi menulis, nilai lama bisa menang atas config baru.
  var CACHE_KEY = 'kyp-overlay-settings-cache-v1';

  /** Setelan hasil resolusi (config / URL / default). */
  var settings: OverlaySettings | null = null;

  /**
   * Objek context yang dioper ke plugin tema.
   *
   * PENTING: objek ini dimutasi DI TEMPAT, tidak pernah diganti referensinya.
   * Renderer tema membaca `context.fsize` / `context.color` pada SETIAP pesan
   * (persona5:107, persona3reload:99-112), jadi mengganti referensi saja tidak akan
   * mengubah apa pun pada pesan yang dirender sesudahnya.
   */
  // syncContext mengisi semua properti sebelum tema menerima referensi ini.
  const context = {} as ThemeContext;

  /** Item yang sedang tampil: { item, expiresAt, el }. Urut dari yang paling lama. */
  var visible: { item: ChatItem; expiresAt: number; el: HTMLElement | null }[] = [];

  const canvasNode = document.getElementById('chat-canvas');
  if (!canvasNode) return;
  const canvas = canvasNode;
  const flow = document.getElementById('chat-flow') || canvas;
  var ready = false;
  var pending: ChatItem[] = [];
  var configRetryTimer: ReturnType<typeof setTimeout> | null = null;
  var themePluginLoadedFor: string | null = null;
  var previewPluginReady = false;
  var pendingPreviewTest: PreviewRequest | null = null;
  var previewTestSeq = 0;
  var hasConnectedOnce = false;

  var TRANSITION_SAMPLE_LABELS: Record<string, string> = {
    pop: 'Pop Up',
    'slide-x': 'Slide Menyamping',
    'slide-y': 'Slide Vertikal',
    zoom: 'Zoom In',
    fade: 'Fade In',
  };

  function isEmbeddedPreviewContext() {
    return Boolean(
      isPreview &&
      window.parent &&
      window.parent !== window &&
      window.location &&
      window.location.origin &&
      window.location.origin !== 'null'
    );
  }

  function isPreviewReducedMotion() {
    try {
      return Boolean(
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
    } catch (e) {
      return false;
    }
  }

  function postToPreviewParent(payload: object) {
    if (!isEmbeddedPreviewContext()) return;
    try {
      if (typeof window.parent.postMessage === 'function') {
        window.parent.postMessage(payload, parentOrigin);
      }
    } catch (e) {
      // Abaikan bila parent sudah menutup atau tidak dapat dijangkau.
    }
  }

  function notifyPreviewReady() {
    if (!ready || !previewPluginReady || !settings || !isEmbeddedPreviewContext()) return;
    postToPreviewParent({
      type: 'KYP_PREVIEW_READY',
      transition: settings.transition,
      pos: settings.pos,
      theme: settings.theme,
      reducedMotion: isPreviewReducedMotion(),
      href: window.location.href,
    });
  }

  function buildPreviewTransitionSample(transitionId: string): ChatItem {
    previewTestSeq += 1;
    var label = TRANSITION_SAMPLE_LABELS[transitionId] || transitionId;
    var text = 'Contoh transisi ' + label + ' (Preview saja #' + previewTestSeq + ')';
    return {
      id: 'preview-transition-' + previewTestSeq,
      type: 'chat',
      author: {
        name: 'Preview',
        channelId: '',
        avatar: '',
        badges: [],
      },
      rawText: text,
      message: text,
      timestamp: Date.now(),
    };
  }

  function runPreviewTransitionTest(req: PreviewRequest) {
    if (!isEmbeddedPreviewContext() || !settings) return;
    var requested = Transitions ? Transitions.normalize(req && req.transition) : undefined;
    if (requested && settings.transition !== requested) {
      settings.transition = requested;
      syncContext();
      applyTransitionSettings();
    }
    var activeTransition = settings.transition;
    var reduced = isPreviewReducedMotion();
    var sample = buildPreviewTransitionSample(activeTransition);
    appendChatMessage(sample);
    postToPreviewParent({
      type: 'KYP_PREVIEW_TRANSITION_RESULT',
      requestId: req ? req.requestId : null,
      transition: activeTransition,
      pos: settings.pos,
      reducedMotion: reduced,
      effectiveTransition: reduced ? 'fade' : activeTransition,
      messageId: sample.id,
    });
  }

  function flushPendingPreviewTest() {
    if (!ready || !previewPluginReady || !pendingPreviewTest) return;
    var req = pendingPreviewTest;
    pendingPreviewTest = null;
    runPreviewTransitionTest(req);
  }

  function setupPreviewBridge() {
    // Jalur uji transisi HANYA aktif di iframe preview milik dashboard.
    // Instance OBS (/overlay) atau tab preview top-level tidak pernah mendaftarkan listener ini.
    if (!isEmbeddedPreviewContext()) return;

    window.addEventListener('message', function (event: MessageEvent<PreviewMessage>) {
      if (!isEmbeddedPreviewContext()) return;
      if (!event || event.origin !== parentOrigin) return;
      if (event.source !== window.parent) return;

      var msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'KYP_PREVIEW_PING') {
        notifyPreviewReady();
        return;
      }

      if (msg.type === 'KYP_PREVIEW_CLEAR') {
        pendingPreviewTest = null;
        pending = [];
        visible = [];
        if (flow) flow.replaceChildren();
        return;
      }

      if (msg.type === 'KYP_PREVIEW_SAMPLE') {
        if (ready && previewPluginReady && appendChatMessage(msg.item)) {
          postToPreviewParent({ type: 'KYP_PREVIEW_SAMPLE_SHOWN', id: msg.item.id });
        }
        return;
      }

      if (msg.type === 'KYP_PREVIEW_TEST_TRANSITION') {
        var req = {
          requestId: msg.requestId,
          transition: msg.transition,
        };
        if (!ready || !previewPluginReady) {
          pendingPreviewTest = req;
          return;
        }
        runPreviewTransitionTest(req);
      }
    });

    if (typeof window.matchMedia === 'function') {
      try {
        var mql = window.matchMedia('(prefers-reduced-motion: reduce)');
        var onMotionChange = function (ev: MediaQueryListEvent) {
          postToPreviewParent({
            type: 'KYP_PREVIEW_MOTION_STATE',
            reducedMotion: Boolean(ev && ev.matches),
          });
        };
        if (mql && typeof mql.addEventListener === 'function') {
          mql.addEventListener('change', onMotionChange);
        } else if (mql && typeof mql.addListener === 'function') {
          mql.addListener(onMotionChange);
        }
      } catch (e) {
        // matchMedia listener opsional
      }
    }
  }

  // ---------------------------------------------------------------- cache

  function readCache(): Config | null {
    try {
      var raw = window.localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function writeCache(config: Config) {
    // Mode preview tidak menulis cache: iframe hanya mencerminkan state yang sudah
    // tersimpan di server, bukan sumber kebenaran.
    if (isPreview) return;
    try {
      window.localStorage.setItem(CACHE_KEY, JSON.stringify({
        theme: config.theme,
        layout: config.layout,
        pos: config.pos,
        scale: config.scale,
        fontSize: config.fontSize,
        fontFamily: config.fontFamily,
        textColor: config.textColor,
        fade: config.fade,
        keep: config.keep,
        transition: config.transition,
        appearance: config.appearance,
      }));
    } catch (e) {
      // localStorage penuh/diblokir: overlay tetap jalan dengan config server.
    }
  }

  // ---------------------------------------------------------------- config

  function fetchConfig(timeoutMs: number): Promise<Config | null> {
    const controller = (typeof AbortController === 'function') ? new AbortController() : null;
    var timer: ReturnType<typeof setTimeout> | null = null;

    if (controller) {
      timer = setTimeout(function () { controller.abort(); }, timeoutMs);
    }

    return fetch('/api/config', {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined,
    })
      .then(function (res) {
        if (timer) clearTimeout(timer);
        if (!res.ok) return null;
        return res.json();
      })
      .then(function (cfg) {
        return (cfg && typeof cfg === 'object') ? cfg : null;
      })
      .catch(function () {
        if (timer) clearTimeout(timer);
        return null;
      });
  }

  function resolve(config: Config | null) {
    if (player) {
      if (JSON.stringify(audioConfig) !== JSON.stringify(config?.audio)) player.stop();
      audioConfig = config?.audio;
    }
    var result = Settings.resolveSettings({
      search: window.location.search,
      config: config,
      preview: isPreview,
    });
    result.appearance = config?.appearance;
    result.max = window.KYAppearance?.normalize(result.appearance).maxMessages || result.max;
    return result;
  }

  // ---------------------------------------------------------------- penerapan setelan

  /**
   * Pasang parameter transisi masuk ke kanvas.
   *
   * Sengaja TIDAK memicu rebuild DOM: mengganti transisi hanya mengubah arah
   * animasi pesan berikutnya. Membangun ulang di sini akan memutar ulang animasi
   * seluruh balon yang sedang tampil, terlihat sebagai kedipan di siaran.
   */
  function applyTransitionSettings() {
    if (!Transitions || !settings) return;
    var resolution = Transitions.resolve(settings.transition, settings.pos);
    Transitions.applyToCanvas(canvas, resolution, document.documentElement);
  }

  /**
   * Pasang atribut preset warna nama (khusus tema yang mendukung, mis. P3R).
   * Sengaja TIDAK memicu rebuild DOM: CSS mengubah warna nama langsung di tempat
   * tanpa reload dan tanpa memutar ulang animasi masuk balon yang sedang tampil.
   */
  function applyNameVariantSettings() {
    if (!canvas) return;
    var variant = (settings && settings.nameVariant) ? settings.nameVariant : 'cyan';
    canvas.setAttribute('data-name-variant', variant);
  }

  function applyCssVariables() {
    if (!settings) return;
    var root = document.documentElement;

    root.style.setProperty('--overlay-scale', (settings.scale / 100).toString());
    root.style.setProperty('--canvas-scale', (settings.scale / 100).toString());

    if (settings.fontSize && settings.fontSize > 0) {
      root.style.setProperty('--msg-font-size', settings.fontSize + 'px');
    }
    if (settings.fontFamily) {
      root.style.setProperty('--msg-font-family', "'" + settings.fontFamily + "', sans-serif");
    }
    if (settings.textColor) {
      root.style.setProperty('--msg-font-color', settings.textColor);
    }
  }

  function syncContext() {
    if (!settings) return;
    // Mutasi di tempat. Lihat catatan pada deklarasi `context`.
    context.theme = settings.theme;
    context.layout = settings.layout;
    context.pos = settings.pos;
    context.scale = settings.scale;
    context.fsize = settings.fontSize;
    context.font = settings.fontFamily;
    context.color = settings.textColor;
    context.fade = settings.fade;
    context.keep = settings.keep;
    context.max = settings.max;
    context.transition = settings.transition;
    context.nameVariant = settings.nameVariant;
    context.isHorizontal = settings.layout === 'horizontal';
    context.isRightPos = settings.pos.indexOf('-right') !== -1;
    context.isTopPos = settings.pos.indexOf('top-') === 0;
    context.isPrependFlow = context.isHorizontal ? !context.isRightPos : context.isTopPos;
  }

  function isPrependFlow() {
    return context.isPrependFlow === true;
  }

  function applyCanvasClasses() {
    if (!settings) return;
    canvas.className = '';
    canvas.classList.add(context.isHorizontal ? 'layout-horizontal' : 'layout-vertical');
    if (settings.layout === 'fullscreen') {
      canvas.classList.add('layout-fullscreen');
    }
    canvas.classList.add('pos-' + settings.pos);
  }

  function loadThemePlugin(themeName: string, done: () => void) {
    if (themePluginLoadedFor === themeName && window.KYPoniTheme) {
      if (typeof window.KYPoniTheme.onLoad === 'function') {
        try { window.KYPoniTheme.onLoad(context); } catch (e) { /* tema tidak boleh mematikan core */ }
      }
      done();
      return;
    }

    var scriptId = 'theme-renderer-plugin';
    var existing = document.getElementById(scriptId);
    if (existing) existing.remove();

    // Plugin tema lama menggantung di window.KYPoniTheme sampai script baru selesai
    // dimuat. Dikosongkan agar tidak ada pesan yang dirender dengan tema salah.
    previewPluginReady = false;
    window.KYPoniTheme = null;

    var script = document.createElement('script');
    script.id = scriptId;
    script.src = '/themes/' + themeName + '/renderer.js?v=' + Date.now();
    script.onload = function () {
      themePluginLoadedFor = themeName;
      if (window.KYPoniTheme && typeof window.KYPoniTheme.onLoad === 'function') {
        try { window.KYPoniTheme.onLoad(context); } catch (e) { /* ignore */ }
      }
      done();
    };
    script.onerror = function () {
      themePluginLoadedFor = null;
      console.warn('[KY-Poni Core] Could not load renderer.js for theme "' + themeName + '". Generic fallback will be used.');
      done();
    };
    document.head.appendChild(script);

    var themeLink = document.getElementById('theme-stylesheet') as HTMLLinkElement | null;
    if (themeLink) {
      themeLink.href = '/themes/' + themeName + '/style.css?v=' + Date.now();
    }
  }

  function renderFallbackMessage(item: ChatItem) {
    var entry = document.createElement('div');
    entry.className = 'chat-entry ' + (item.type === 'superchat' ? 'is-superchat' : '');
    entry.id = 'msg-' + item.id;

    var authorSpan = document.createElement('div');
    authorSpan.style.fontWeight = 'bold';
    authorSpan.textContent = (item.author && item.author.name) || 'User';

    var textSpan = document.createElement('div');
    textSpan.innerHTML = item.message || '';

    entry.appendChild(authorSpan);
    entry.appendChild(textSpan);
    return entry;
  }

  function buildEntry(item: ChatItem) {
    var el = renderEntry(item);
    if (el && window.KYAppearance) {
      var role = window.KYSounds?.roleOf(item);
      window.KYAppearance.apply(el, role === 'membership' ? 'member' : role);
    }
    return el;
  }

  function renderEntry(item: ChatItem) {
    if (window.KYPoniTheme && typeof window.KYPoniTheme.renderMessage === 'function') {
      try {
        return window.KYPoniTheme.renderMessage(item, context);
      } catch (e) {
        console.error('[KY-Poni Core] renderer tema melempar error, memakai fallback:', e);
      }
    }
    return renderFallbackMessage(item);
  }

  /**
   * Bangun ulang seluruh DOM dari state `visible`.
   *
   * Diperlukan karena renderer tema menulis ukuran font & warna sebagai INLINE STYLE
   * per pesan. Mengubah CSS variable saja tidak akan memperbarui pesan yang sudah
   * tampil — khususnya persona3reload, yang menulis `context.color` langsung ke style
   * elemen (persona3reload/renderer.js:111-113).
   */
  /**
   * Tandai elemen sebagai hasil rebuild: tidak boleh beranimasi masuk.
   * Kelas `kyp-entering` dari pemakaian sebelumnya juga dibuang, kalau tidak
   * elemen baru akan tetap beranimasi karena atribut kanvas masih terpasang.
   */
  function markStatic(el: HTMLElement) {
    if (!el || !el.classList) return;
    el.classList.remove('kyp-entering');
    el.classList.add('kyp-static');
  }

  /**
   * Tandai elemen sebagai pesan BARU sehingga lapisan transisi memutar animasi masuk.
   * Kelas dilepas setelah animasi selesai supaya `will-change` tidak menumpuk pada
   * tumpukan chat yang panjang (biaya memori compositor di Browser Source OBS).
   */
  function markEntering(el: HTMLElement) {
    if (!el || !el.classList) return;
    el.classList.remove('kyp-static');
    if (!Transitions) return;

    el.classList.add('kyp-entering');

    var cleared = false;
    var clear = function () {
      if (cleared) return;
      cleared = true;
      el.classList.remove('kyp-entering');
    };

    el.addEventListener('animationend', clear);
    // Jaring pengaman: bila `animationend` tidak pernah datang (animasi dibatalkan
    // karena halaman tidak dirender, durasi 0, dsb), kelas tetap dibersihkan.
    setTimeout(clear, 1200 * Math.max(1, 100 / (window.KYAppearance?.read().speed || 100)));
  }

  function rebuildDom() {
    flow.textContent = '';
    for (var i = 0; i < visible.length; i++) {
      var entry = visible[i];
      var el = buildEntry(entry.item);
      entry.el = el;
      if (!el) continue;

      // Penanda WAJIB: elemen ini lahir dari perubahan kosmetik (skala, font,
      // warna), bukan dari pesan baru. Tanpa `kyp-static` seluruh tumpukan chat
      // memutar ulang animasi masuk secara serentak — terlihat seperti semua
      // balon terbang masuk lagi di tengah siaran.
      markStatic(el);

      if (isPrependFlow()) {
        flow.prepend(el);
      } else {
        flow.appendChild(el);
      }
    }
    scrollToAnchor();
  }

  function scrollToAnchor() {
    if (!canvas) return;
    if (context.isHorizontal) {
      canvas.scrollTo({ left: context.isRightPos ? canvas.scrollWidth : 0, behavior: 'smooth' });
    } else {
      canvas.scrollTop = context.isTopPos ? 0 : canvas.scrollHeight;
    }
  }

  function animateAndRemove(el: HTMLElement) {
    if (!el) return;
    if (el.classList.contains('is-exiting')) return;
    el.classList.add('is-exiting');
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 450);
  }

  /**
   * Terapkan setelan hasil resolusi.
   *
   * @param {object}  next       setelan hasil resolveSettings
   * @param {boolean} firstPaint true saat boot (belum ada pesan yang bisa hilang)
   */
  function applySettings(next: OverlaySettings, firstPaint: boolean) {
    var previous = settings;
    var structural = firstPaint || !previous || Settings.structuralChanged(previous, next);
    var changed = previous ? Settings.changedKeys(previous, next) : ['(init)'];

    settings = next;
    syncContext();
    applyCssVariables();
    applyCanvasClasses();
    window.KYAppearance?.set(settings.appearance);
    applyTransitionSettings();
    applyNameVariantSettings();

    if (structural) {
      loadThemePlugin(settings.theme, function () {
        rebuildDom();
        previewPluginReady = true;
        notifyPreviewReady();
        flushPendingPreviewTest();
      });
    } else if (changed.length > 0) {
      // Perubahan yang hanya menyangkut transisi masuk atau preset warna nama
      // tidak butuh rebuild DOM: CSS atribut kanvas langsung menerapkannya tanpa
      // memotong animasi balon yang sedang berjalan.
      var cosmetic = changed.filter(function (key) {
        return key !== 'transition' && key !== 'nameVariant';
      });

      if (cosmetic.length > 0) {
        // Kosmetik: rebuild DOM agar inline style tiap pesan ikut berubah.
        // Tidak ada reload, tidak ada kedipan, chat tetap di tempatnya.
        rebuildDom();
      }
      console.log('[KY-Poni Core] Preferensi tampilan diperbarui tanpa reload:', changed.join(', '));
    }
  }

  // ---------------------------------------------------------------- retensi & auto-hide

  function removeOldest() {
    var oldest = visible.shift();
    if (oldest && oldest.el) animateAndRemove(oldest.el);
  }

  /**
   * Satu penyapu untuk auto-hide + retention guard.
   *
   * Versi lama memasang setTimeout per pesan. Dengan rebuild DOM, timer per pesan
   * menjadi rapuh (closure menunjuk elemen yang sudah dibuang). Penyapu berbasis
   * timestamp kebal terhadap rebuild.
   */
  function sweep() {
    if (!settings) return;

    var now = Date.now();

    // 1. Batas maksimum pesan yang boleh tampil bersamaan.
    while (visible.length > settings.max) {
      removeOldest();
    }

    if (settings.fade <= 0) return;

    // 2. Buang pesan kedaluwarsa selama masih di atas jatah "tahan N pesan".
    var excess = visible.length - settings.keep;
    while (excess > 0) {
      var oldest = visible[0];
      if (!oldest || oldest.expiresAt > now) break;
      removeOldest();
      excess--;
    }
  }

  // ---------------------------------------------------------------- ingest pesan

  function appendChatMessage(item: ChatItem) {
    if (!settings) return;
    if (!item) return;

    while (visible.length >= settings.max) {
      removeOldest();
    }

    var el = buildEntry(item);
    if (!el) return;

    // Ditandai SEBELUM masuk DOM supaya animasi mulai dari frame pertama elemen
    // itu terlihat. Menandainya sesudah append membuat satu frame pertama tampil
    // pada posisi akhir, lalu melompat ke titik awal — terlihat sebagai kedip.
    markEntering(el);

    if (isPrependFlow()) {
      flow.prepend(el);
    } else {
      flow.appendChild(el);
    }

    var speed = window.KYAppearance?.read().speed || 100;
    if (speed !== 100 && el.getAnimations) {
      for (var animation of el.getAnimations()) {
        if ('animationName' in animation && typeof animation.animationName === 'string' && animation.animationName.startsWith('kyp-enter-')) animation.playbackRate = speed / 100;
      }
    }

    visible.push({
      item: item,
      expiresAt: settings.fade > 0 ? Date.now() + settings.fade * 1000 : Infinity,
      el: el,
    });

    sweep();
    scrollToAnchor();
    return true;
  }

  function handleIncoming(item: ChatItem) {
    if (!ready) {
      // Buffer singkat: pesan yang datang sebelum config resolve tidak boleh dirender
      // dengan renderer fallback lalu berganti tema di tengah jalan (terlihat sebagai
      // kedipan balon chat generik di antara balon tema).
      pending.push(item);
      return;
    }
    appendChatMessage(item);
  }

  function flushPending() {
    var queued = pending;
    pending = [];
    for (var i = 0; i < queued.length; i++) {
      appendChatMessage(queued[i]);
    }
  }

  // ---------------------------------------------------------------- WebSocket

  function connectWebSocket() {
    var protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(protocol + '//' + window.location.host + '/ws');

    ws.onopen = function () {
      console.log('[KY-Poni Core Overlay] Connected to WebSocket broadcaster.');
      ws.send(JSON.stringify({
        type: 'REGISTER_OVERLAY',
        theme: settings ? settings.theme : null,
        layout: settings ? settings.layout : null,
        pos: settings ? settings.pos : null,
        preview: isPreview,
        audio: Boolean(player),
      }));

      // Sambung ulang setelah putus: ambil config terkini, karena broadcast yang
      // terlewat selama koneksi mati tidak akan dikirim ulang oleh server.
      if (hasConnectedOnce) {
        player?.forget();
        fetchConfig(4000).then(function (cfg) {
          if (!cfg) return;
          writeCache(cfg);
          applySettings(resolve(cfg), false);
        });
      }
      hasConnectedOnce = true;
    };

    ws.onmessage = function (event) {
      var payload: Broadcast;
      try {
        payload = JSON.parse(event.data);
      } catch (e) {
        console.error('[KY-Poni Core Overlay] Error parsing WS event:', e);
        return;
      }

      if (payload.type === 'SYSTEM_STATUS' || payload.type === 'LIVE_STATE') {
        for (var flag of Object.keys(live) as (keyof typeof live)[]) {
          const value = payload.data?.[flag];
          if (typeof value === "boolean") live[flag] = value;
        }
        if (isSilent()) player?.stop();
        if (!isPreview && payload.data && typeof payload.data.hidden === 'boolean') {
          // Keep measuring layout and expiring messages while OBS is hidden.
          if (payload.data.hidden) canvas.style.setProperty('opacity', '0', 'important');
          else canvas.style.removeProperty('opacity');
        }
        return;
      }

      if (payload.type === 'SOUND_REMOVED') {
        player?.forget(payload.id);
        return;
      }
      if (payload.type === 'OVERLAY_CLEAR') {
        if (isPreview) return;
        pending = [];
        visible = [];
        flow.replaceChildren();
        return;
      }

      if (payload.type === 'OVERLAY_TEST') {
        // Di luar antrean agar TES tidak menggusur chat atau ikut Tahan Chat.
        if (isPreview) return;
        var previous = document.getElementById('obs-test-marker');
        if (previous) previous.remove();
        var marker = document.createElement('div');
        marker.id = 'obs-test-marker';
        marker.textContent = 'TES KY-Poni';
        document.body.appendChild(marker);
        setTimeout(function () { marker.remove(); }, 4000);
        return;
      }

      if (payload.type === 'AUDIO_TEST') {
        if (player && !isSilent() && payload.data) {
          player.preview(payload.data.role, payload.data.theme, payload.data.audio);
        }
        return;
      }

      if (payload.type === 'CHAT_MESSAGE') {
        if (player && payload.audible === true && !isSilent()) {
          player.play(payload.data, settings?.theme, audioConfig);
        }
        handleIncoming(payload.data);
        return;
      }

      if (payload.type === 'CONFIG_UPDATED') {
        // Iframe preview sudah dimuat ulang oleh dashboard dengan URL berparameter.
        // Kalau ia juga bereaksi pada broadcast, ia akan reload dirinya sendiri di
        // tengah orang menggeser slider — kedipan yang tidak perlu.
        if (isPreview) {
          if (payload.config?.appearance) {
            window.KYAppearance?.set(payload.config.appearance);
            if (settings) settings.max = window.KYAppearance?.read().maxMessages || resolve(payload.config).max;
          }
          return;
        }

        var nextConfig = payload.config || {};
        writeCache(nextConfig);

        var next = resolve(nextConfig);
        if (!settings) {
          applySettings(next, true);
          return;
        }

        if (Settings.structuralChanged(settings, next)) {
          // Tema/layout/posisi mengubah cara kanvas dibangun (arah aliran, transform
          // origin, plugin renderer). Memuat ulang halaman jauh lebih aman daripada
          // membangun ulang di tempat, dan ini perilaku yang dipilih.
          console.log('[KY-Poni Core] Perubahan struktural terdeteksi — memuat ulang overlay.');
          window.location.reload();
          return;
        }

        applySettings(next, false);
      }
    };

    ws.onclose = function () {
      if (!isPreview) canvas.style.setProperty('opacity', '0', 'important');
      player?.stop();
      console.warn('[KY-Poni Core Overlay] Connection closed. Reconnecting in 3s...');
      setTimeout(connectWebSocket, 3000);
    };

    ws.onerror = function (err) {
      console.error('[KY-Poni Core Overlay] WS error:', err);
      try { ws.close(); } catch (e) { /* ignore */ }
    };
  }

  // ---------------------------------------------------------------- boot

  function markReady() {
    ready = true;
    flushPending();
    notifyPreviewReady();
    flushPendingPreviewTest();
  }

  function retryConfig() {
    if (configRetryTimer) clearTimeout(configRetryTimer);
    configRetryTimer = setTimeout(function () {
      fetchConfig(4000).then(function (cfg) {
        if (!cfg) {
          retryConfig();
          return;
        }
        writeCache(cfg);
        applySettings(resolve(cfg), false);
      });
    }, 3000);
  }

  function boot() {
    setupPreviewBridge();
    setInterval(sweep, 500);

    // Config lokal dijawab dalam hitungan milidetik. Menunggu sebentar lebih baik
    // daripada melukis dulu dengan default lalu berganti tema di depan penonton.
    fetchConfig(1500).then(function (cfg) {
      if (cfg) {
        writeCache(cfg);
        applySettings(resolve(cfg), true);
        markReady();
        return;
      }

      var cached = readCache();
      if (cached) {
        applySettings(resolve(cached), true);
        console.warn('[KY-Poni Core] Server belum menjawab. Memakai setelan cache terakhir.');
      } else {
        applySettings(resolve(null), true);
        console.warn('[KY-Poni Core] Server belum menjawab dan belum ada cache. Memakai default.');
      }
      markReady();
      retryConfig();
    });

    connectWebSocket();

    // Demo/test seed via ?test=p5 or ?demo=1
    if (urlParams.get('test') === 'p5' || urlParams.get('demo') === '1') {
      setTimeout(function () {
        appendChatMessage({ id: 'test-1', author: { name: 'Sae' }, message: 'The P5 Generator rocks, baby!' });
        appendChatMessage({ id: 'test-2', author: { name: 'Ren' }, message: "I should write something. I'll just add this." });
        appendChatMessage({ id: 'test-3', author: { name: 'Joker' }, message: 'Take your time.' });
      }, 600);
    }
  }

  boot();
})(window);
