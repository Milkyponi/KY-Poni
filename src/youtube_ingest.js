/**
 * KY-Poni - YouTube Live Chat Ingest Worker
 * Uses reverse-engineered InnerTube protocol without Google API keys.
 * Hardened with Anti-RTO resilience, exponential backoff, and self-healing watchdog.
 */
const { EventEmitter } = require('events');
const { LiveChat } = require('youtube-chat');
const axios = require('axios');
const { classify, toLiveChatTarget } = require('./youtube_target');
const { YouTubeResolver } = require('./youtube_resolver');
const { installLiveChatShim } = require('./innertube_live_source');

// WAJIB dipanggil sebelum LiveChat.start() mana pun.
// Sejak Nov 2026 YouTube menyajikan `<link rel="canonical" href="undefined">`, sehingga
// youtube-chat (rilis terakhir 2022) gagal menemukan liveId dan SEMUA jalur koneksi mati —
// termasuk v1.0.1 yang sudah dirilis. Shim ini mengganti hanya fungsi pengambil opsi awal.
installLiveChatShim();

// Set global timeout on axios so requests don't hang indefinitely during network RTO
try {
  axios.defaults.timeout = 10000;
} catch (e) {}

class YouTubeChatIngest extends EventEmitter {
  constructor(options = {}) {
    super();
    this.liveChat = null;
    this.status = 'idle'; // 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'
    this.currentTarget = null;
    this.activeLiveId = null;
    this.lastMessageAt = null;
    this.activeChannelId = null;
    this.channelProfile = null;
    this.messageCount = 0;
    this.consecutiveErrors = 0;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.isManuallyStopped = false;

    // Pemantauan "menunggu live": kanal dikenal tetapi belum menyiarkan.
    this.waitPollTimer = null;
    this.waitPollInterval = options.waitPollInterval || 60000;
    this.reconnectBaseDelayMs = Number.isFinite(options.reconnectBaseDelayMs)
      ? Math.max(0, options.reconnectBaseDelayMs)
      : 2000;
    this.reconnectMaxDelayMs = Number.isFinite(options.reconnectMaxDelayMs)
      ? Math.max(this.reconnectBaseDelayMs, options.reconnectMaxDelayMs)
      : 15000;
    this.resolver = options.resolver || new YouTubeResolver();

    // Nomor urut sesi untuk mengabaikan event dan continuation dari sesi lama.
    this.sessionToken = 0;

    // Deduplikasi berbasis ID asli YouTube dalam cakupan satu liveId, berbatas memori.
    this.maxSeenMessageIds = Number.isFinite(options.maxSeenMessageIds) && options.maxSeenMessageIds > 0
      ? Math.floor(options.maxSeenMessageIds)
      : 2000;
    this.seenLiveId = null;
    this.seenMessageIds = new Set();
  }

  parseTarget(input) {
    // Klasifikasi tunggal ada di youtube_target.js (modul terpisah, bisa dites offline).
    // Alias ini dipertahankan karena test suite dan kode lama memakai nama parseTarget().
    return classify(input);
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  getReconnectDelay(attempt) {
    return Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectBaseDelayMs * Math.pow(1.5, Math.min(4, attempt))
    );
  }

  // Invalidate token before stopping so synchronous 'end' from LiveChat.stop() is ignored.
  invalidateActiveSession(reason) {
    const nextToken = ++this.sessionToken;
    if (this.liveChat) {
      const previous = this.liveChat;
      this.liveChat = null;
      try {
        previous.stop(reason);
      } catch (e) {}
    }
    return nextToken;
  }

  syncDedupScope(liveId) {
    if (!liveId) return;
    if (this.seenLiveId !== liveId) {
      this.lastMessageAt = null;
      this.seenLiveId = liveId;
      this.seenMessageIds.clear();
    }
  }

  isDuplicateChatItem(chatItem) {
    if (this.activeLiveId && this.seenLiveId !== this.activeLiveId) {
      this.syncDedupScope(this.activeLiveId);
    }

    const nativeId = (chatItem && typeof chatItem.id === 'string') ? chatItem.id.trim() : '';
    if (!nativeId) {
      return false;
    }

    if (this.seenMessageIds.has(nativeId)) {
      return true;
    }

    this.seenMessageIds.add(nativeId);
    while (this.seenMessageIds.size > this.maxSeenMessageIds) {
      const oldest = this.seenMessageIds.values().next().value;
      this.seenMessageIds.delete(oldest);
    }
    return false;
  }

  async fetchChannelProfile(target, expectedToken = null) {
    if (!this.resolver || typeof this.resolver.resolveChannelProfile !== 'function') return null;
    try {
      const res = await this.resolver.resolveChannelProfile(target);
      if (expectedToken !== null && (expectedToken !== this.sessionToken || this.isManuallyStopped)) {
        return null;
      }
      if (res && res.ok && res.profile) {
        this.channelProfile = res.profile;
        if (res.profile.channelId && !this.activeChannelId) {
          this.activeChannelId = res.profile.channelId;
        }
        return res.profile;
      }
    } catch (e) {
      // ignore
    }
    return null;
  }

  async connect(rawTarget) {
    this.isManuallyStopped = false;
    this.consecutiveErrors = 0;
    this.reconnectAttempts = 0;
    this.clearWaitPoll();
    this.clearReconnectTimer();
    return this.startSession(rawTarget);
  }

  async startSession(rawTarget) {
    const descriptor = this.parseTarget(rawTarget);
    if (!descriptor) {
      // Pesan menyebut format yang DIDUKUNG, bukan menyalahkan streamer soal status live.
      throw new Error(
        `Format target tidak dikenali: "${rawTarget}". ` +
        'Gunakan @handle, Channel ID (UC...), URL kanal, atau URL live/video YouTube.'
      );
    }

    const sessionToken = this.invalidateActiveSession('Restarting session');

    this.status = 'connecting';
    if (this.currentTarget !== rawTarget) {
      this.channelProfile = null;
      this.activeChannelId = null;
      this.activeLiveId = null;
      this.lastMessageAt = null;
    }
    this.currentTarget = rawTarget;
    this.emit('status_change', { status: this.status, target: this.currentTarget, profile: this.channelProfile });

    // Resolve profile metadata without blocking chat connection.
    this.fetchChannelProfile(rawTarget, sessionToken).then((prof) => {
      if (prof && sessionToken === this.sessionToken && !this.isManuallyStopped && this.currentTarget === rawTarget) {
        this.emit('status_change', {
          status: this.status,
          target: this.currentTarget,
          channelId: this.activeChannelId,
          liveId: this.activeLiveId,
          profile: this.channelProfile,
        });
      }
    }).catch(() => {});

    // Bentuk legacy (/c/Nama, /user/Nama) harus diterjemahkan dulu ke identitas kanal.
    let resolvedDescriptor = descriptor;
    if (descriptor.kind === 'remote') {
      let normalized;
      try {
        normalized = await this.resolver.normalize(rawTarget);
      } catch (err) {
        if (sessionToken !== this.sessionToken || this.isManuallyStopped) {
          return false;
        }
        this.status = 'error';
        this.emit('status_change', { status: this.status, target: this.currentTarget, error: err.message });
        throw err;
      }

      if (sessionToken !== this.sessionToken || this.isManuallyStopped) {
        return false;
      }

      if (!normalized.ok) {
        const err = new Error(normalized.reason || 'Kanal tidak dapat diterjemahkan.');
        this.status = 'error';
        this.emit('status_change', { status: this.status, target: this.currentTarget, error: err.message });
        throw err;
      }
      resolvedDescriptor = normalized.descriptor;
    }

    const liveChatTarget = toLiveChatTarget(resolvedDescriptor);
    if (!liveChatTarget) {
      const err = new Error(`Target "${rawTarget}" tidak dapat dipakai untuk membaca chat.`);
      this.status = 'error';
      this.emit('status_change', { status: this.status, target: this.currentTarget, error: err.message });
      throw err;
    }

    const chatInstance = new LiveChat(liveChatTarget);
    try {
      this.liveChat = chatInstance;
      this.setupListeners(chatInstance, sessionToken);

      const ok = await chatInstance.start();

      // Stop immediately if disconnect or a newer session happened while start() was pending.
      if (sessionToken !== this.sessionToken || this.isManuallyStopped) {
        try { chatInstance.stop('Stale session start'); } catch (e) {}
        if (this.liveChat === chatInstance) this.liveChat = null;
        return false;
      }

      if (!ok) {
        if (this.liveChat === chatInstance) this.liveChat = null;
        const liveId = chatInstance.liveId;
        const looksOffline = !liveId;

        if (looksOffline && (resolvedDescriptor.kind === 'handle' || resolvedDescriptor.kind === 'channelId')) {
          this.enterWaitingForLive(rawTarget, resolvedDescriptor);
          return true;
        }

        throw new Error(
          `Tidak dapat membaca live chat untuk "${rawTarget}". ` +
          'Pastikan siaran sudah dimulai dan live chat-nya aktif (bukan ditutup).'
        );
      }

      return true;
    } catch (err) {
      if (sessionToken !== this.sessionToken || this.isManuallyStopped) {
        try { chatInstance.stop('Stale session start error'); } catch (e) {}
        if (this.liveChat === chatInstance) this.liveChat = null;
        return false;
      }
      if (this.status !== 'reconnecting' && this.status !== 'waiting') {
        this.status = 'error';
        this.emit('status_change', { status: this.status, target: this.currentTarget, error: err.message });
      }
      throw err;
    }
  }

  /**
   * Kanal dikenal tetapi belum live. Status ini jujur kepada pengguna: bukan "error",
   * bukan pula "connected". Periksa ulang secara ringan (0 kuota, ~1 KB per cek) sampai
   * siaran dimulai, lalu sambungkan otomatis tanpa campur tangan pengguna.
   */
  enterWaitingForLive(rawTarget, descriptor) {
    this.activeLiveId = null;
    this.lastMessageAt = null;
    this.status = 'waiting';
    this.clearWaitPoll();
    this.clearReconnectTimer();
    const waitToken = this.sessionToken;
    let probeInFlight = false;

    const emitWaiting = (extra = {}) => {
      this.emit('status_change', {
        status: 'waiting',
        target: rawTarget,
        channelId: this.activeChannelId,
        message: 'Kanal dikenali. Menunggu siaran dimulai...',
        ...extra,
      });
    };

    if (descriptor.channelId) this.activeChannelId = descriptor.channelId;
    emitWaiting();

    console.log(`[KY-Poni YouTube] Target "${rawTarget}" dikenali tetapi belum live. Menunggu siaran...`);

    this.waitPollTimer = setInterval(async () => {
      if (this.isManuallyStopped || this.status !== 'waiting' || waitToken !== this.sessionToken) {
        this.clearWaitPoll();
        return;
      }
      if (probeInFlight) return;
      probeInFlight = true;

      let probe;
      try {
        probe = await this.resolver.probe(rawTarget);
      } catch (e) {
        return; // gangguan jaringan sesaat: biarkan siklus berikutnya mencoba
      } finally {
        probeInFlight = false;
      }

      if (this.isManuallyStopped || this.status !== 'waiting' || waitToken !== this.sessionToken) {
        return;
      }

      if (probe.channelId) this.activeChannelId = probe.channelId;

      if (probe.state === 'live') {
        console.log(`[KY-Poni YouTube] Siaran terdeteksi (${probe.videoId || 'live'}). Menyambungkan chat otomatis...`);
        this.clearWaitPoll();
        this.status = 'connecting';
        this.emit('status_change', { status: 'connecting', target: rawTarget, liveId: probe.videoId || null });

        const expectedPostStartToken = waitToken + 1;
        try {
          const started = await this.startSession(rawTarget);
          if (!started) return;
        } catch (err) {
          if (this.isManuallyStopped || this.sessionToken !== expectedPostStartToken) {
            return;
          }
          console.warn(`[KY-Poni YouTube] Gagal menyambung setelah siaran terdeteksi: ${err.message}`);
          // Kembali ke mode menunggu, bukan mati total: streamer bisa mulai siaran kapan saja.
          this.enterWaitingForLive(rawTarget, descriptor);
        }
      } else if (probe.state === 'not_found') {
        // Kanal benar-benar tidak ada: berhenti memantau, laporkan sekali.
        this.clearWaitPoll();
        this.status = 'error';
        this.emit('status_change', {
          status: 'error',
          target: rawTarget,
          error: 'Kanal tidak ditemukan di YouTube. Periksa kembali handle atau Channel ID-nya.',
        });
      }
      // state 'offline' / 'unknown': tetap menunggu, tidak perlu mengganggu pengguna.
    }, this.waitPollInterval);

    // Jangan menahan proses tetap hidup hanya karena timer pemantauan.
    if (this.waitPollTimer && typeof this.waitPollTimer.unref === 'function') {
      this.waitPollTimer.unref();
    }
  }

  clearWaitPoll() {
    if (this.waitPollTimer) {
      clearInterval(this.waitPollTimer);
      this.waitPollTimer = null;
    }
  }

  triggerSelfHealingReconnect() {
    if (this.reconnectTimer || this.isManuallyStopped || !this.currentTarget) return;

    this.clearWaitPoll();
    const reconnectToken = this.invalidateActiveSession('Self-healing reconnect');
    const targetToReconnect = this.currentTarget;

    this.status = 'reconnecting';
    this.emit('status_change', {
      status: this.status,
      target: targetToReconnect,
      liveId: this.activeLiveId,
      message: 'Sinyal terputus sebentar, memulihkan koneksi stream...'
    });

    const backoff = this.getReconnectDelay(this.reconnectAttempts);
    this.reconnectAttempts++;
    console.log(`[KY-Poni YouTube Anti-RTO] Reconnecting in ${(backoff / 1000).toFixed(1)}s (Attempt #${this.reconnectAttempts})...`);

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.isManuallyStopped || !this.currentTarget || reconnectToken !== this.sessionToken) return;

      const expectedPostStartToken = reconnectToken + 1;
      try {
        const started = await this.startSession(targetToReconnect);
        if (!started || this.isManuallyStopped || this.sessionToken !== expectedPostStartToken) {
          return;
        }
        this.consecutiveErrors = 0;
        this.reconnectAttempts = 0;
        console.log('[KY-Poni YouTube Anti-RTO] Reconnected successfully!');
      } catch (err) {
        if (this.isManuallyStopped || !this.currentTarget || this.sessionToken !== expectedPostStartToken) {
          return;
        }
        console.warn(`[KY-Poni YouTube Anti-RTO] Reconnect failed: ${err.message}. Retrying...`);
        this.triggerSelfHealingReconnect();
      }
    }, backoff);

    if (this.reconnectTimer && typeof this.reconnectTimer.unref === 'function') {
      this.reconnectTimer.unref();
    }
  }

  async disconnect() {
    this.isManuallyStopped = true;
    this.clearWaitPoll();
    this.clearReconnectTimer();
    this.invalidateActiveSession('User requested disconnect');
    this.status = 'idle';
    this.activeLiveId = null;
    this.lastMessageAt = null;
    this.activeChannelId = null;
    this.consecutiveErrors = 0;
    this.reconnectAttempts = 0;
    this.emit('status_change', { status: this.status });
  }

  setupListeners(liveChat, explicitToken = null) {
    // Numeric token guards all listeners even after this.liveChat is detached before stop().
    const sessionToken = (typeof explicitToken === 'number') ? explicitToken : ++this.sessionToken;

    liveChat.on('start', (liveId) => {
      if (sessionToken !== this.sessionToken || this.isManuallyStopped) return;
      this.syncDedupScope(liveId);
      this.status = 'connected';
      this.activeLiveId = liveId;
      this.consecutiveErrors = 0;
      this.reconnectAttempts = 0;
      console.log(`[KY-Poni YouTube] Live Chat connected. Stream ID: ${liveId}`);
      this.emit('status_change', {
        status: this.status,
        target: this.currentTarget,
        liveId: this.activeLiveId,
        channelId: this.activeChannelId,
        profile: this.channelProfile,
      });
    });

    liveChat.on('end', (reason) => {
      if (sessionToken !== this.sessionToken) {
        return;
      }

      if (this.liveChat === liveChat) {
        this.liveChat = null;
      }

      console.log(`[KY-Poni YouTube] Live Chat ended: ${reason}`);
      if (this.isManuallyStopped || !this.currentTarget) {
        this.status = 'idle';
        this.emit('status_change', { status: this.status, target: this.currentTarget, reason });
        return;
      }

      // Siaran selesai != gangguan jaringan: masuk mode menunggu untuk kanal.
      const descriptor = this.parseTarget(this.currentTarget);
      const canWait = descriptor && (descriptor.kind === 'handle' || descriptor.kind === 'channelId');

      if (canWait) {
        console.log('[KY-Poni YouTube] Siaran berakhir. Beralih ke mode menunggu siaran berikutnya.');
        this.enterWaitingForLive(this.currentTarget, descriptor);
      } else {
        console.warn('[KY-Poni YouTube] Stream ended unexpectedly. Self-healing reconnect scheduled...');
        this.triggerSelfHealingReconnect();
      }
    });

    liveChat.on('chat', (chatItem) => {
      if (sessionToken !== this.sessionToken || this.isManuallyStopped) return;

      // Mark recovered before dedup so a replay-only poll still clears reconnecting state.
      if (this.consecutiveErrors > 0 || this.status !== 'connected') {
        this.consecutiveErrors = 0;
        this.status = 'connected';
        this.emit('status_change', {
          status: this.status,
          target: this.currentTarget,
          liveId: this.activeLiveId,
        });
      }

      if (this.isDuplicateChatItem(chatItem)) {
        return;
      }

      this.messageCount++;
      const standardized = this.standardizeChatItem(chatItem);
      this.lastMessageAt = Date.now();
      this.emit('message', standardized);
    });

    // Keep error listener attached so late errors from stopped sessions do not crash EventEmitter.
    liveChat.on('error', (err) => {
      if (sessionToken !== this.sessionToken || this.isManuallyStopped) return;

      this.consecutiveErrors++;
      const errMsg = err?.message || String(err);
      console.warn(`[KY-Poni YouTube] Transient network/polling error (#${this.consecutiveErrors}): ${errMsg}`);

      if (this.status === 'connected') {
        this.status = 'reconnecting';
        this.emit('status_change', {
          status: this.status,
          target: this.currentTarget,
          liveId: this.activeLiveId,
          error: errMsg,
        });
      }

      if (this.consecutiveErrors >= 4 && !this.isManuallyStopped) {
        this.triggerSelfHealingReconnect();
      }
    });
  }

  standardizeChatItem(item) {
    // Format message items (text and emotes)
    let messageHtml = '';
    let rawText = '';

    if (Array.isArray(item.message)) {
      item.message.forEach((part) => {
        if ('text' in part) {
          rawText += part.text;
          messageHtml += escapeHtml(part.text);
        } else if ('url' in part) {
          rawText += part.emojiText || '[emote]';
          messageHtml += `<img class="chat-emote" src="${escapeHtml(part.url)}" alt="${escapeHtml(part.alt || part.emojiText || '')}" title="${escapeHtml(part.emojiText || '')}" />`;
        }
      });
    }

    // Extract badges
    const badges = [];
    if (item.isOwner) badges.push({ type: 'owner', label: 'OWNER' });
    if (item.isModerator) badges.push({ type: 'mod', label: 'MOD' });
    if (item.isMembership) badges.push({ type: 'member', label: 'MEMBER' });
    if (item.isVerified) badges.push({ type: 'verified', label: 'VERIFIED' });

    // Identify message type
    let type = 'chat';
    if (item.superchat) type = 'superchat';
    else if (item.isMembership && rawText.toLowerCase().includes('welcome')) type = 'membership';

    return {
      id: item.id || `msg_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
      type,
      author: {
        name: item.author.name || 'Anonymous',
        channelId: item.author.channelId || '',
        avatar: item.author.thumbnail?.url || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(item.author.name || 'User')}`,
        badges,
      },
      message: messageHtml,
      rawText,
      superchat: item.superchat ? {
        amount: item.superchat.amount,
        color: item.superchat.color || '#E60012',
      } : null,
      timestamp: item.timestamp ? new Date(item.timestamp).toISOString() : new Date().toISOString(),
    };
  }

  simulateMessage(type = 'chat', customData = {}) {
    this.messageCount++;
    const defaultAvatars = [
      'https://api.dicebear.com/7.x/bottts/svg?seed=Ryuji',
      'https://api.dicebear.com/7.x/bottts/svg?seed=Morgana',
      'https://api.dicebear.com/7.x/bottts/svg?seed=Ann',
      'https://api.dicebear.com/7.x/bottts/svg?seed=Joker'
    ];
    const randomAvatar = defaultAvatars[Math.floor(Math.random() * defaultAvatars.length)];

    // ESCAPE DI BATAS SISTEM — tapi HANYA pada field yang memang butuh.
    //
    // Kontrak renderer (diverifikasi di semua 5 renderer):
    //   message        -> SEMUA renderer menulisnya via innerHTML
    //                     (p5: prefixHtml + item.message, classic: innerHTML,
    //                      overlay fallback: innerHTML). Jadi HARUS di-escape di sini.
    //   author.name    -> renderer meng-escape sendiri: p5 memecah per karakter
    //                     dengan escapeText(), classic/cyberpunk pakai textContent,
    //                     p3r pakai innerText. Jadi HARUS mentah. Kalau di-escape
    //                     di sini, nama tampil rusak: "Budi & Sari" -> "B U D I &A M P ;".
    //   superchat.amount -> semua pemakai escape sendiri / textContent. HARUS mentah.
    //   rawText        -> p3r meng-escape sendiri. HARUS mentah (cegah double escape).
    //
    // Kesalahan sebelumnya: ketiganya di-escape seragam sehingga karakter &, <, >
    // tampil sebagai entitas di nameplate tema Persona 5.
    const safeMessage = escapeHtml(customData.message);

    // `type` datang dari body HTTP dan dipakai untuk menentukan kelas CSS di
    // renderer — batasi ke nilai yang dikenal.
    const allowedTypes = ['chat', 'superchat', 'membership'];
    const safeType = allowedTypes.includes(type) ? type : 'chat';

    // color dipakai sebagai nilai CSS, jadi tetap divalidasi ketat (bukan display text).
    const safeColor = /^#[0-9a-fA-F]{3,8}$/.test(String(customData.color || ''))
      ? String(customData.color)
      : '#E60012';
    // avatar dipakai sebagai src <img>, jadi wajib http(s).
    const safeAvatar = (typeof customData.avatar === 'string' && /^https?:\/\//i.test(customData.avatar))
      ? customData.avatar
      : randomAvatar;

    let result = {
      id: `sim_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      type: safeType,
      author: {
        // Mentah: renderer yang meng-escape (lihat kontrak di atas).
        name: customData.author || 'PhantomViewer',
        channelId: 'UC_mock_user',
        avatar: safeAvatar,
        badges: Array.isArray(customData.badges) ? customData.badges : [],
      },
      message: safeMessage || 'For real?! Ini beneran keren banget!',
      rawText: customData.rawText || customData.message || 'For real?!',
      superchat: null,
      timestamp: new Date().toISOString(),
    };

    if (safeType === 'superchat') {
      result.superchat = {
        // Mentah: classic/p3r memakai textContent/innerText, p5 escape sendiri.
        amount: customData.amount || 'Rp 50.000',
        color: safeColor,
      };
      result.message = safeMessage || 'Semangat live streamnya Bos! Lookin cool!';
    } else if (safeType === 'membership') {
      result.author.badges.push({ type: 'member', label: 'MEMBER' });
      result.message = safeMessage || 'Baru saja bergabung menjadi anggota!';
    }

    this.emit('message', result);
    return result;
  }
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

module.exports = { YouTubeChatIngest };
