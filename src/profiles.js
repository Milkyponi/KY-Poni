const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');

const { audio, appearance } = require('./public/personalization');
const { SoundStore, prepareSounds } = require('./sound_store');

const LAYOUT = ['layout', 'pos', 'scale', 'fade', 'keep', 'transition'];
const TEXT = ['fontFamily', 'fontSize', 'textColor', 'nameVariant'];
const APPEARANCE = ['theme', 'appearance', 'audio', ...LAYOUT, ...TEXT];
const PORTABLE = [...APPEARANCE, 'rememberThemePreferences', 'themePreferences', 'filters'];

function pick(config, fields = APPEARANCE) {
  return Object.fromEntries(fields.map(key => [key, config[key]]));
}

function defaultProfiles(config) {
  return { active: 'Utama', items: [{ name: 'Utama', look: pick(config) }] };
}

function validName(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 48 || /[\x00-\x1f\x7f]/.test(name)) {
    throw new Error('Nama profil harus berisi 1–48 karakter.');
  }
  return name.trim();
}

function backup(config, profiles) {
  return { kind: 'backup', version: 2, config: pick(config, PORTABLE), profiles };
}

// Impor harus lengkap dan lolos skema tanpa kehilangan nilai secara diam-diam.
function invalid() {
  throw new Error('Format atau isi berkas KY-Poni tidak valid.');
}

function check(manager, value, fields) {
  if (!value || !isDeepStrictEqual(value, pick(manager.sanitizeUpdates(value), fields))) invalid();
}

function checkProfile(manager, item) {
  if (!item || validName(item.name) !== item.name || Object.keys(item).length !== 2) invalid();
  check(manager, item.look, APPEARANCE);
}

function validateProfiles(manager, profiles) {
  if (!Array.isArray(profiles?.items)) invalid();
  const { items, active } = profiles;
  const names = new Set();
  for (const item of items) {
    checkProfile(manager, item);
    names.add(item.name.toLowerCase());
  }
  if (names.size !== items.length || !items.some(item => item.name === active) ||
      Object.keys(profiles).length !== 2) invalid();
}

function validateImport(manager, data) {
  if (![1, 2].includes(data?.version)) invalid();
  const keys = data.kind === 'profile' ? ['profile'] : ['config', 'profiles'];
  const allowed = ['version', 'kind', ...keys];
  if (data.version === 2) allowed.push('sounds');
  if (Object.keys(data).some(key => !allowed.includes(key))) invalid();

  if (data.version === 1) {
    const upgrade = look => {
      if (!look || typeof look !== 'object' || 'appearance' in look || 'audio' in look) invalid();
      Object.assign(look, { audio: audio(), appearance: appearance() });
    };
    if (data.kind === 'profile') upgrade(data.profile?.look);
    else {
      upgrade(data.config);
      if (!Array.isArray(data.profiles?.items)) invalid();
      for (const item of data.profiles.items) upgrade(item?.look);
    }
  }
  if (data.kind === 'profile') return checkProfile(manager, data.profile);
  if (data.kind !== 'backup') invalid();
  check(manager, data.config, PORTABLE);
  validateProfiles(manager, data.profiles);
}

async function profileAction(manager, defaults, body) {
  const store = new SoundStore(manager);
  // Parse audio before reading current state. Never hold a stale config across an await.
  const pending = body?.action === 'import' ? await prepareSounds(body.data) : [];
  const { profiles, ...config } = manager.getConfig(true);
  validateProfiles(manager, profiles);
  const { items, active } = profiles;
  if (body?.expectedActive !== undefined && body.expectedActive !== active) {
    throw new Error("Profil aktif berubah di Studio lain. Muat ulang sebelum melanjutkan.");
  }
  const current = items.find(item => item.name === active);
  const rollback = manager.configPath + '.before-import';
  const taken = name => items.some(item => item.name.toLowerCase() === name.toLowerCase());

  function state() {
    const selected = profiles.items.find(item => item.name === profiles.active);
    return {
      profiles: profiles.items.map(item => item.name),
      active: profiles.active,
      dirty: !isDeepStrictEqual(selected.look, pick(config)),
      canRestore: fs.existsSync(rollback),
      config,
    };
  }

  function activate(item) {
    if (!item) throw new Error('Profil tidak ditemukan.');
    profiles.active = item.name;
    Object.assign(config, item.look);
  }

  let beforeImport;
  switch (body?.action) {
    case 'list': return state();
    case 'export':
    case 'exportProfile': {
      const data = body.action === 'export' ? backup(config, profiles)
        : { kind: 'profile', version: 2, profile: current };
      if (body.includeSounds === true) store.export(data);
      return { data };
    }
    case 'create':
    case 'duplicate':
    case 'rename': {
      const name = validName(body.name);
      const rename = body.action === 'rename';
      if (taken(name) && !(rename && active.toLowerCase() === name.toLowerCase())) {
        throw new Error('Nama profil sudah digunakan.');
      }
      if (rename) {
        current.name = profiles.active = name;
      } else {
        const item = { name, look: body.action === 'create' ? pick(config) : current.look };
        items.push(item);
        activate(item);
      }
      break;
    }
    case 'save':
      current.look = pick(config);
      break;
    case 'activate':
      activate(items.find(item => item.name === body.name));
      break;
    case 'delete':
      if (items.length <= 1) throw new Error('Sisakan minimal satu profil.');
      items.splice(items.indexOf(current), 1);
      activate(items[0]);
      break;
    case 'resetLayout':
      Object.assign(config, pick(defaults, LAYOUT));
      break;
    case 'resetText':
      Object.assign(config, pick(defaults, TEXT));
      delete config.themePreferences[config.theme];
      break;
    case 'import':
    case 'restore': {
      const restore = body.action === 'restore';
      if (restore && !fs.existsSync(rollback)) throw new Error('Belum ada cadangan sebelum impor.');
      const data = restore ? JSON.parse(fs.readFileSync(rollback, 'utf8')) : body.data;
      validateImport(manager, data);
      if (!restore) beforeImport = structuredClone(backup(config, profiles));
      if (data.kind === 'profile') {
        const { name, look } = data.profile;
        let candidate = name;
        for (let n = 2; taken(candidate); n++) {
          const suffix = ' (' + n + ')';
          candidate = name.slice(0, 48 - suffix.length) + suffix;
        }
        const item = { name: candidate, look };
        items.push(item);
        activate(item);
      } else {
        Object.assign(config, data.config);
        Object.assign(profiles, data.profiles);
      }
      break;
    }
    default: throw new Error('Aksi profil tidak dikenal.');
  }
  const next = { ...config, profiles };
  function commit() {
    if (beforeImport) {
      // Pastikan berkas tujuan muat sebelum mengganti cadangan sebelumnya.
      manager.serializeConfig(next);
      manager.writeAtomic(beforeImport, rollback);
    }
    manager.writeAtomic(next);
  }
  if (beforeImport && body.data.sounds) store.import(body.data, pending, commit);
  else commit();
  return state();
}

module.exports = { defaultProfiles, profileAction };
