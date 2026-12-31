/* Short procedural transients. No samples or external audio dependencies. */
(function () {
  'use strict';
  const roles = ['chat', 'member', 'mod', 'owner', 'membership', 'superchat'];
  function roleOf(item) {
    if (item.type === 'superchat' || item.type === 'membership') return item.type;
    const badges = item.author?.badges;
    return ['owner', 'mod', 'member'].find(role =>
      Array.isArray(badges) && badges.some(b => b?.type === role)) || 'chat';
  }

  const wave = cycles => Math.sin(2 * Math.PI * cycles);
  const hit = (t, decay) => Math.exp(-t * decay);
  const effects = {
    classic: t => .38 * wave(610*t) * hit(t, 47),
    undertale: t => .32 * Math.sign(wave(740*t - 1900*t*t)) * hit(t, 24),
    persona5: (t, noise) => (.85*noise + .15*wave(210*t)) * 38*t * hit(t, 21),
    persona3reload: t => (.49*wave(1440*t) + .25*wave(3491*t)) * hit(t, 15),
    persona4golden: t => .72 * wave(810*t - 2400*t*t) * hit(t, 24),
    cyberpunk2077: (t, noise) => (Math.floor(t*90)%3 ? .33*Math.sign(wave(255*t)) + .42*noise : 0) * hit(t, 14),
    amongus: t => .85 * wave(147*t + 1240*t*t) * hit(t, 19),
    aceattorney: (t, noise) => (.65*noise + .32*wave(375*t)) *
      (hit(t, 95) + (t > .042 ? .65*hit(t-.042, 145) : 0)),
    hades: (t, noise) => .4*noise*hit(t, 65) + (.36*wave(374*t) + .21*wave(985*t)) * hit(t, 12),
  };

  function synthesize(ctx, effect) {
    const length = Math.ceil(ctx.sampleRate * .32);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let noise = 0;
    for (let i = 0; i < length; i++) {
      const t = i / ctx.sampleRate;
      noise = noise * .4 + (Math.random() * 2 - 1) * .6;
      data[i] = effect(t, noise) * Math.min(1, t * 650, (.32 - t) * 60);
    }
    return buffer;
  }

  function create() {
    let ctx, current, generation = 0;
    let lastTime = -Infinity, lastPriority = -1;
    const seen = new Set();
    const cache = new Map();

    function stop() {
      generation++;
      if (current) current.stop();
      current = null;
    }

    async function load(sound, ticket) {
      if (cache.has(sound)) return cache.get(sound);
      let buffer;
      if (Object.hasOwn(effects, sound)) {
        buffer = synthesize(ctx, effects[sound]);
      } else if (/^[a-f0-9]{64}$/.test(sound)) {
        const response = await fetch('/api/sounds/' + sound);
        if (!response.ok) return null;
        buffer = await ctx.decodeAudioData(await response.arrayBuffer());
        if (buffer.duration > 10.05) return null;
      } else {
        return null;
      }
      if (ticket !== generation) return null;
      if (cache.size >= 6) cache.delete(cache.keys().next().value);
      cache.set(sound, buffer);
      return buffer;
    }

    async function trigger(role, theme, audio, preview) {
      const event = audio?.events?.[role];
      const priority = roles.indexOf(role);
      if (!event || priority < 0 || (!preview && (!audio.enabled || !event.enabled))) return false;
      const volume = Math.min(100, audio.volume) * Math.min(100, event.volume) / 10000;
      if (!(volume > 0)) return false;
      const now = performance.now();
      if (!preview) {
        // Drop bursts instead of queueing stale notifications. Higher tiers can interrupt.
        if (now - lastTime < Math.max(150, audio.cooldown ?? 1000) && priority <= lastPriority) return false;
        lastTime = now;
        lastPriority = priority;
      }
      stop();
      const ticket = generation;
      try {
        ctx ??= new window.AudioContext();
        if (ctx.state === 'suspended') {
          // Chromium can leave resume() pending indefinitely under autoplay policy.
          let timer;
          try {
            await Promise.race([ctx.resume(), new Promise(resolve => { timer = setTimeout(resolve, 1200); })]);
          } finally {
            clearTimeout(timer);
          }
          if (ctx.state !== 'running') return false;
        }
        if (ticket !== generation) return false;
        const sound = event.sound === 'theme'
          ? (Object.hasOwn(effects, theme) ? theme : 'classic') : event.sound;
        const buffer = await load(sound, ticket);
        if (!buffer || ticket !== generation) return false;
        const gain = ctx.createGain();
        gain.gain.value = volume;
        gain.connect(ctx.destination);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        if (Object.hasOwn(effects, sound)) source.playbackRate.value = 1 + priority * .08;
        source.connect(gain);
        source.onended = () => { if (current === source) current = null; };
        source.start();
        current = source;
        return true;
      } catch {
        // Audio unavailable, blocked by autoplay, or deleted upload. Keep chat running.
        return false;
      }
    }

    return {
      async play(item, theme, audio) {
        if (!item?.id || /^sim_/.test(item.id) || seen.has(item.id)) return false;
        if (seen.size >= 512) seen.delete(seen.values().next().value);
        seen.add(item.id);
        return trigger(roleOf(item), theme, audio, false);
      },
      preview: (role, theme, audio) => trigger(role, theme, audio, true),
      forget(id) {
        stop();
        if (id) cache.delete(id);
        else cache.clear();
      },
      stop,
    };
  }
  window.KYSounds = { create, roleOf };
})();
