const assert = require('assert');
const { EventEmitter } = require('events');
const requests = require('youtube-chat/dist/requests');
const { LiveChat } = require('youtube-chat');
const { YouTubeChatIngest } = require('../src/youtube_ingest');

const VID_A = 'dQw4w9WgXcQ';
const VID_B = '4t4AQ15yj1M';
const CH_A = 'UCSJ4gkVC6NrvII8umztf0Ow';

const results = [];

async function checkAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`[PASS] ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err && err.message ? err.message : String(err) });
    console.log(`[FAIL] ${name}: ${err && err.message ? err.message : err}`);
  }
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeRawChatItem(id, text, authorName = 'Viewer') {
  return {
    id,
    author: { name: authorName, channelId: 'UC_author_1' },
    message: [{ text }],
    timestamp: new Date('2026-12-21T10:00:00.000Z'),
  };
}

function stubProfileResolver(overrides = {}) {
  return {
    resolveChannelProfile: async () => ({ ok: false }),
    normalize: async () => ({ ok: false, reason: 'not stubbed' }),
    probe: async () => ({ state: 'offline' }),
    ...overrides,
  };
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function withRequestStubs(stubs, fn) {
  const origFetchLivePage = requests.fetchLivePage;
  const origFetchChat = requests.fetchChat;
  requests.fetchLivePage = stubs.fetchLivePage;
  requests.fetchChat = stubs.fetchChat;
  try {
    return await fn();
  } finally {
    requests.fetchLivePage = origFetchLivePage;
    requests.fetchChat = origFetchChat;
  }
}

async function runTests() {
  await checkAsync('ganti target tidak membawa profil atau ID siaran dari kanal lama', async () => {
    const yt = new YouTubeChatIngest({ resolver: stubProfileResolver() });
    yt.currentTarget = '@old';
    yt.channelProfile = { handle: '@old' };
    yt.activeLiveId = VID_A;
    yt.activeChannelId = CH_A;
    const events = [];
    yt.on('status_change', event => events.push(event));
    // Legacy URL memakai resolver tiruan yang gagal sebelum memulai LiveChat.
    await assert.rejects(yt.connect('https://www.youtube.com/c/NewChannel'), /not stubbed/);
    assert.strictEqual(events[0].profile, null);
    assert.strictEqual(yt.channelProfile, null);
    assert.strictEqual(yt.activeLiveId, null);
    assert.strictEqual(yt.activeChannelId, null);
  });

  await checkAsync('video URL: single recovery timer, overlapping polls deduped, replay dedup, new initial-batch kept', async () => {
    let livePageCalls = 0;
    let chatCalls = 0;
    const seenContinuations = [];
    const poll1Done = deferred();
    const poll2Started = deferred();
    const reconnectTriggers = [];

    const origTrigger = YouTubeChatIngest.prototype.triggerSelfHealingReconnect;
    let yt;

    await withRequestStubs({
      fetchLivePage: async () => {
        livePageCalls++;
        return {
          liveId: VID_A,
          apiKey: 'fake-key',
          clientVersion: '2.20261221',
          continuation: `cont-init-${livePageCalls}`,
        };
      },
      fetchChat: async (opts) => {
        chatCalls++;
        seenContinuations.push(opts.continuation);
        // Hold poll #1 until poll #2 starts so both real LiveChat polls read the same continuation.
        if (chatCalls === 1) {
          await poll2Started.promise;
          poll1Done.resolve();
          return [[makeRawChatItem('same-yt-id', 'Halo overlap')], 'cont-after-1'];
        }
        if (chatCalls === 2) {
          poll2Started.resolve();
          return [[makeRawChatItem('same-yt-id', 'Halo overlap')], 'cont-after-2'];
        }
        return [[], 'cont-idle'];
      },
    }, async () => {
      yt = new YouTubeChatIngest({
        resolver: stubProfileResolver(),
        reconnectBaseDelayMs: 40,
        reconnectMaxDelayMs: 80,
      });

      let reconnectTimerCreations = 0;
      yt.triggerSelfHealingReconnect = function wrappedTrigger() {
        reconnectTriggers.push({ hadTimer: Boolean(this.reconnectTimer), token: this.sessionToken });
        const before = this.reconnectTimer;
        origTrigger.call(this);
        if (!before && this.reconnectTimer) {
          reconnectTimerCreations++;
        }
      };

      const emittedIds = [];
      yt.on('message', (msg) => emittedIds.push(msg.id));

      try {
        await yt.connect(`https://youtu.be/${VID_A}`);
        const firstSession = yt.liveChat;

        // Wait for both real overlapping LiveChat polls to finish.
        await poll1Done.promise;
        await wait(30);
        assert.strictEqual(seenContinuations[0], 'cont-init-1');
        assert.strictEqual(seenContinuations[1], 'cont-init-1');
        assert.deepStrictEqual(emittedIds, ['same-yt-id']);
        assert.strictEqual(yt.messageCount, 1);

        // Trigger 4 consecutive polling errors to engage self-healing reconnect.
        for (let i = 0; i < 4; i++) {
          firstSession.emit('error', new Error(`RTO #${i + 1}`));
        }

        // Synchronous end from stop() must not schedule a second reconnect timer.
        assert.strictEqual(reconnectTriggers.length, 1, `expected 1 trigger, got ${reconnectTriggers.length}`);
        assert.strictEqual(reconnectTimerCreations, 1, `expected 1 reconnect timer, got ${reconnectTimerCreations}`);
        assert.strictEqual(yt.status, 'reconnecting');

        // Wait for reconnect timer (40ms) to run startSession and attach new LiveChat.
        await wait(160);
        assert.strictEqual(livePageCalls, 2, `expected 2 fetchLivePage calls (initial + 1 reconnect), got ${livePageCalls}`);
        assert.strictEqual(yt.status, 'connected');

        // Deliver post-reconnect initial batch containing 1 replay + 1 new item.
        yt.liveChat.emit('chat', makeRawChatItem('same-yt-id', 'Halo overlap'));
        yt.liveChat.emit('chat', makeRawChatItem('new-yt-id', 'Pesan baru setelah reconnect'));

        assert.deepStrictEqual(emittedIds, ['same-yt-id', 'new-yt-id']);
        assert.strictEqual(yt.messageCount, 2);
      } finally {
        poll2Started.resolve();
        await yt.disconnect();
      }
    });
  });

  await checkAsync('channel target: preserve dedup on same-video reconnect, reset when video changes', async () => {
    let currentLiveId = VID_A;
    let livePageCalls = 0;

    await withRequestStubs({
      fetchLivePage: async () => {
        livePageCalls++;
        return {
          liveId: currentLiveId,
          apiKey: 'fake-key',
          clientVersion: '2.20261221',
          continuation: `cont-${livePageCalls}`,
        };
      },
      fetchChat: async () => [[], 'cont-next'],
    }, async () => {
      const yt = new YouTubeChatIngest({
        resolver: stubProfileResolver(),
        reconnectBaseDelayMs: 30,
        reconnectMaxDelayMs: 60,
      });
      const emittedIds = [];
      yt.on('message', (msg) => emittedIds.push(msg.id));

      try {
        await yt.connect('@MilkyPoni');
        assert.strictEqual(yt.activeLiveId, VID_A);

        yt.liveChat.emit('chat', makeRawChatItem('chan-msg-1', 'Halo'));
        assert.deepStrictEqual(emittedIds, ['chan-msg-1']);

        for (let i = 0; i < 4; i++) {
          yt.liveChat.emit('error', new Error(`drop ${i}`));
        }
        assert.strictEqual(yt.status, 'reconnecting');

        await wait(120);
        assert.strictEqual(yt.status, 'connected');
        assert.strictEqual(livePageCalls, 2);

        // Same video: replay skipped, new item delivered.
        yt.liveChat.emit('chat', makeRawChatItem('chan-msg-1', 'Halo'));
        yt.liveChat.emit('chat', makeRawChatItem('chan-msg-2', 'Baru'));
        assert.deepStrictEqual(emittedIds, ['chan-msg-1', 'chan-msg-2']);
        assert.strictEqual(yt.messageCount, 2);

        // Switch to a new live video: dedup scope must reset.
        currentLiveId = VID_B;
        await yt.connect(`https://youtu.be/${VID_B}`);
        assert.strictEqual(yt.activeLiveId, VID_B);

        yt.liveChat.emit('chat', makeRawChatItem('chan-msg-1', 'Halo di stream baru'));
        assert.deepStrictEqual(emittedIds, ['chan-msg-1', 'chan-msg-2', 'chan-msg-1']);
        assert.strictEqual(yt.messageCount, 3);
      } finally {
        await yt.disconnect();
      }
    });
  });

  await checkAsync('disconnect while poll is in flight: late chat and error cannot resurrect connected or crash', async () => {
    const delayedPoll = deferred();
    const delayedErrPoll = deferred();
    let pollCount = 0;

    await withRequestStubs({
      fetchLivePage: async () => ({
        liveId: VID_A,
        apiKey: 'fake-key',
        clientVersion: '2.20261221',
        continuation: 'cont-1',
      }),
      fetchChat: async () => {
        pollCount++;
        if (pollCount === 1) return delayedPoll.promise;
        return delayedErrPoll.promise;
      },
    }, async () => {
      const yt = new YouTubeChatIngest({ resolver: stubProfileResolver() });
      const emitted = [];
      const statuses = [];
      yt.on('message', (m) => emitted.push(m.id));
      yt.on('status_change', (s) => statuses.push(s.status));

      try {
        await yt.connect(`https://youtu.be/${VID_A}`);
        const oldLiveChat = yt.liveChat;

        // Wait for the real 1000ms LiveChat interval to fire its first fetchChat.
        await wait(1100);
        assert.ok(pollCount >= 1, 'expected at least 1 real poll in flight');

        await yt.disconnect();
        assert.strictEqual(yt.status, 'idle');
        const statusCountAfterDisconnect = statuses.length;

        // Resolve the in-flight poll after disconnect.
        delayedPoll.resolve([[makeRawChatItem('late-yt-id', 'Terlambat')], 'cont-2']);
        await wait(30);

        assert.strictEqual(yt.status, 'idle', `status resurrected to ${yt.status}`);
        assert.strictEqual(emitted.length, 0, `late message leaked: ${emitted.join(',')}`);
        assert.strictEqual(yt.messageCount, 0);
        assert.strictEqual(statuses.length, statusCountAfterDisconnect);

        // Delayed error on old LiveChat must be consumed without crashing EventEmitter.
        oldLiveChat.emit('error', new Error('late socket hang up'));
        assert.strictEqual(yt.status, 'idle');
      } finally {
        delayedErrPoll.resolve([[], 'cont-done']);
        await yt.disconnect();
      }
    });
  });

  await checkAsync('async start race: disconnect during fetchLivePage stops late LiveChat interval immediately', async () => {
    const pendingPage = deferred();
    let fetchChatCalls = 0;
    let stopCallsOnInstance = 0;
    const origStop = LiveChat.prototype.stop;

    await withRequestStubs({
      fetchLivePage: async () => pendingPage.promise,
      fetchChat: async () => {
        fetchChatCalls++;
        return [[], 'cont-leak'];
      },
    }, async () => {
      const yt = new YouTubeChatIngest({ resolver: stubProfileResolver() });
      LiveChat.prototype.stop = function wrappedStop(reason) {
        stopCallsOnInstance++;
        return origStop.call(this, reason);
      };

      try {
        const connectPromise = yt.connect(`https://youtu.be/${VID_A}`);
        // Yield so startSession reaches await liveChat.start().
        await wait(20);
        await yt.disconnect();
        assert.strictEqual(yt.status, 'idle');

        // Late fetchLivePage now resolves and LiveChat.start() creates its interval.
        pendingPage.resolve({
          liveId: VID_A,
          apiKey: 'fake-key',
          clientVersion: '2.20261221',
          continuation: 'cont-late-start',
        });

        await connectPromise;
        assert.strictEqual(yt.status, 'idle');
        assert.strictEqual(yt.activeLiveId, null);
        assert.strictEqual(yt.liveChat, null);
        assert.ok(stopCallsOnInstance >= 2, `expected stale LiveChat.stop() after late start, got ${stopCallsOnInstance}`);

        // Wait past one LiveChat poll interval (1000ms) to prove no orphaned timer fires.
        await wait(1150);
        assert.strictEqual(fetchChatCalls, 0, `orphaned LiveChat polled ${fetchChatCalls} times`);
      } finally {
        LiveChat.prototype.stop = origStop;
        await yt.disconnect();
      }
    });
  });

  await checkAsync('remote target resolve: late success or failure after disconnect does not connect or error', async () => {
    const pendingSuccess = deferred();
    const pendingFailure = deferred();
    let livePageCalls = 0;

    await withRequestStubs({
      fetchLivePage: async () => {
        livePageCalls++;
        return {
          liveId: VID_A,
          apiKey: 'fake-key',
          clientVersion: '2.20261221',
          continuation: 'cont-remote',
        };
      },
      fetchChat: async () => [[], 'cont-next'],
    }, async () => {
      // Case 1: remote normalize succeeds after disconnect.
      const yt1 = new YouTubeChatIngest({
        resolver: stubProfileResolver({
          normalize: () => pendingSuccess.promise,
        }),
      });
      const p1 = yt1.connect('https://www.youtube.com/c/LegacyOk');
      await wait(15);
      await yt1.disconnect();
      pendingSuccess.resolve({ ok: true, descriptor: { kind: 'channelId', channelId: CH_A } });
      await p1;
      assert.strictEqual(yt1.status, 'idle');
      assert.strictEqual(livePageCalls, 0, 'stale remote resolve must not start LiveChat');

      // Case 2: remote normalize fails after disconnect.
      const yt2 = new YouTubeChatIngest({
        resolver: stubProfileResolver({
          normalize: () => pendingFailure.promise,
        }),
      });
      const statuses2 = [];
      yt2.on('status_change', (s) => statuses2.push(s.status));
      const p2 = yt2.connect('https://www.youtube.com/c/LegacyFail').catch(() => 'rejected');
      await wait(15);
      await yt2.disconnect();
      const countAfterDisconnect = statuses2.length;
      pendingFailure.resolve({ ok: false, reason: 'Kanal tidak ditemukan' });
      await p2;
      assert.strictEqual(yt2.status, 'idle', `expected idle, got ${yt2.status}`);
      assert.strictEqual(statuses2.length, countAfterDisconnect, 'stale failed resolve must not emit error');
    });
  });

  await checkAsync('waiting poll completion after disconnect does not transition to connecting or start session', async () => {
    const pendingProbe = deferred();
    let livePageCalls = 0;

    await withRequestStubs({
      fetchLivePage: async () => {
        livePageCalls++;
        return {
          liveId: VID_A,
          apiKey: 'fake-key',
          clientVersion: '2.20261221',
          continuation: 'cont-wait',
        };
      },
      fetchChat: async () => [[], 'cont-next'],
    }, async () => {
      const yt = new YouTubeChatIngest({
        waitPollInterval: 20,
        resolver: stubProfileResolver({
          probe: () => pendingProbe.promise,
        }),
      });

      try {
        yt.enterWaitingForLive('@MilkyPoni', { kind: 'handle', handle: '@MilkyPoni' });
        await wait(35);
        await yt.disconnect();
        assert.strictEqual(yt.status, 'idle');

        pendingProbe.resolve({ state: 'live', videoId: VID_A, channelId: CH_A });
        await wait(30);

        assert.strictEqual(yt.status, 'idle');
        assert.strictEqual(yt.activeLiveId, null);
        assert.strictEqual(yt.activeChannelId, null);
        assert.strictEqual(livePageCalls, 0);
      } finally {
        await yt.disconnect();
      }
    });
  });

  await checkAsync('stale reconnect failure cannot disturb a newer connected target', async () => {
    const pendingRetryPage = deferred();
    const retryEntered = deferred();
    let retryAttemptStarted = false;

    await withRequestStubs({
      fetchLivePage: async (target) => {
        if (target.liveId === VID_A) {
          if (!retryAttemptStarted) {
            retryAttemptStarted = true;
            return { liveId: VID_A, apiKey: 'k', clientVersion: '1', continuation: 'cA' };
          }
          retryEntered.resolve();
          return pendingRetryPage.promise;
        }
        return { liveId: VID_B, apiKey: 'k', clientVersion: '1', continuation: 'cB' };
      },
      fetchChat: async () => [[], 'cNext'],
    }, async () => {
      const yt = new YouTubeChatIngest({
        resolver: stubProfileResolver(),
        reconnectBaseDelayMs: 25,
        reconnectMaxDelayMs: 50,
      });

      try {
        await yt.connect(`https://youtu.be/${VID_A}`);
        for (let i = 0; i < 4; i++) {
          yt.liveChat.emit('error', new Error('drop A'));
        }
        // Wait until the reconnect attempt actually enters pendingRetryPage.
        // Timer reconnect memakai unref(). Tanpa batas waktu aktif, proses Node
        // bisa berhenti dengan exit 0 sebelum tes ini selesai.
        await Promise.race([
          retryEntered.promise,
          wait(2000).then(() => { throw new Error('Reconnect tidak dijalankan'); }),
        ]);

        // User switches to VID_B while VID_A retry is still awaiting fetchLivePage.
        await yt.connect(`https://youtu.be/${VID_B}`);
        assert.strictEqual(yt.status, 'connected');
        assert.strictEqual(yt.activeLiveId, VID_B);

        // Now VID_A's stale retry fails.
        pendingRetryPage.reject(new Error('VID_A dead'));
        await wait(80);

        assert.strictEqual(yt.status, 'connected', `VID_B session disturbed: ${yt.status}`);
        assert.strictEqual(yt.activeLiveId, VID_B);
        assert.strictEqual(yt.reconnectTimer, null, 'stale retry must not schedule a new reconnect timer');
      } finally {
        await yt.disconnect();
      }
    });
  });

  await checkAsync('dedup rules: same text different ID, null IDs, bounded eviction, duplicate recovery, sim unaffected', async () => {
    const yt = new YouTubeChatIngest({
      resolver: stubProfileResolver(),
      maxSeenMessageIds: 3,
    });
    const emitted = [];
    const statuses = [];
    yt.on('message', (m) => emitted.push(m));
    yt.on('status_change', (s) => statuses.push(s.status));

    const fakeChat = new EventEmitter();
    fakeChat.stop = () => fakeChat.emit('end', 'stopped');
    yt.currentTarget = `https://youtu.be/${VID_A}`;
    yt.liveChat = fakeChat;
    yt.setupListeners(fakeChat);
    fakeChat.emit('start', VID_A);

    // Same text, different native IDs: both emitted.
    fakeChat.emit('chat', makeRawChatItem('id-1', 'Mantap!'));
    fakeChat.emit('chat', makeRawChatItem('id-2', 'Mantap!'));
    assert.strictEqual(emitted.length, 2);

    // Null / empty IDs: no text heuristic, all emitted.
    fakeChat.emit('chat', makeRawChatItem(null, 'Tanpa ID'));
    fakeChat.emit('chat', makeRawChatItem('', 'Tanpa ID'));
    fakeChat.emit('chat', makeRawChatItem(undefined, 'Tanpa ID'));
    assert.strictEqual(emitted.length, 5);

    // Duplicate recovery: transient error -> reconnecting, then duplicate ID -> back to connected without re-emitting.
    fakeChat.emit('error', new Error('transient blip'));
    assert.strictEqual(yt.status, 'reconnecting');
    assert.strictEqual(yt.consecutiveErrors, 1);

    const countBeforeDupRecovery = yt.messageCount;
    fakeChat.emit('chat', makeRawChatItem('id-1', 'Mantap!'));
    assert.strictEqual(yt.status, 'connected', 'duplicate arrival must still clear reconnecting status');
    assert.strictEqual(yt.consecutiveErrors, 0);
    assert.strictEqual(yt.messageCount, countBeforeDupRecovery, 'duplicate must not increment messageCount');
    assert.strictEqual(emitted.length, 5, 'duplicate must not emit message');

    // Bounded eviction (limit = 3): currently seen = [id-1, id-2]. Add id-3, id-4 -> id-1 evicted.
    fakeChat.emit('chat', makeRawChatItem('id-3', 'Tiga'));
    fakeChat.emit('chat', makeRawChatItem('id-4', 'Empat'));
    assert.strictEqual(emitted.length, 7);

    // id-4 is still in window (skipped); id-1 was evicted (accepted again).
    fakeChat.emit('chat', makeRawChatItem('id-4', 'Empat replay'));
    assert.strictEqual(emitted.length, 7);
    fakeChat.emit('chat', makeRawChatItem('id-1', 'Evicted id-1'));
    assert.strictEqual(emitted.length, 8);

    // simulateMessage remains completely unaffected by dedup.
    const beforeSim = yt.messageCount;
    yt.simulateMessage('chat', { message: 'Simulasi sama' });
    yt.simulateMessage('chat', { message: 'Simulasi sama' });
    assert.strictEqual(yt.messageCount, beforeSim + 2);
    assert.strictEqual(emitted.length, 10);

    await yt.disconnect();
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length) {
    failed.forEach((f) => console.error(` - ${f.name}: ${f.error}`));
    process.exit(1);
  }
  process.exit(0);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
