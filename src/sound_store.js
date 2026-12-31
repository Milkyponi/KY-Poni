const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const MAX_FILE = 5 * 1024 * 1024;
const MAX_BACKUP = 6 * MAX_FILE;
const ID = /^[a-f0-9]{64}$/;
const types = {
  wav: ['WAVE', 'audio/wav'],
  mp3: ['MPEG', 'audio/mpeg'],
  ogg: ['Ogg', 'audio/ogg'],
};

function typeOf(name) {
  if (typeof name !== 'string' || name.length > 255 || !/^[^/\\<>:\x00-\x1f\x7f]+\.(wav|mp3|ogg)$/i.test(name)) {
    throw new Error('Nama berkas harus berupa WAV, MP3 atau OGG tanpa path.');
  }
  return types[path.extname(name).slice(1).toLowerCase()];
}

async function validate({ name, base64 }) {
  const [container] = typeOf(name);
  if (!base64 || typeof base64 !== 'string' || base64.length > Math.ceil(MAX_FILE / 3) * 4) {
    throw new Error('Maksimal 5 MB per suara.');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > MAX_FILE) throw new Error('Maksimal 5 MB per suara.');
  if (bytes.toString('base64') !== base64) throw new Error('Data suara tidak valid.');
  // Metadata parsers can silently treat a truncated RIFF as a shorter playable WAV.
  if (container === 'WAVE' && (bytes.length < 44 || bytes.readUInt32LE(4) + 8 > bytes.length)) {
    throw new Error('Berkas WAV tidak lengkap.');
  }
  const { parseBuffer } = await import('music-metadata');
  const { format } = await parseBuffer(bytes, undefined, { duration: true, skipCovers: true }).catch(() => ({}));
  if (format?.container !== container || !format.hasAudio || format.hasVideo ||
      (container === 'MPEG' && !/Layer 3$/.test(format.codec))) {
    throw new Error('Isi berkas tidak cocok dengan format audio.');
  }
  if (!(format.duration > 0 && format.duration <= 10)) throw new Error('Durasi suara maksimal 10 detik.');
  return { id: createHash('sha256').update(bytes).digest('hex'), name, bytes };
}

function references(data) {
  const looks = data.kind === 'profile' ? [data.profile.look] :
    [data.config, ...data.profiles.items.map(item => item.look)];
  return new Set(looks.flatMap(look => Object.values(look.audio.events).map(event => event.sound))
    .filter(id => ID.test(id)));
}

async function prepareSounds(data) {
  if (!data || !Object.hasOwn(data, 'sounds')) return [];
  if (data.version !== 2 || !Array.isArray(data.sounds)) throw new Error('Daftar suara tidak valid.');
  const pending = [];
  let total = 0;
  const ids = new Set();
  for (const item of data.sounds) {
    const sound = await validate(item);
    if (sound.id !== item.id || ids.has(item.id) || Object.keys(item).length !== 3) {
      throw new Error('Identitas suara tidak valid.');
    }
    ids.add(item.id);
    total += sound.bytes.length;
    if (total > MAX_BACKUP) throw new Error('Total suara melebihi 30 MB.');
    pending.push(sound);
  }
  return pending;
}

// File paths are derived solely from the content digest. Names are display metadata.
class SoundStore {
  constructor(manager) {
    this.dir = path.join(path.dirname(manager.configPath), 'sounds');
  }

  file(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('ID suara tidak valid.');
    return path.join(this.dir, id);
  }

  info(id) {
    const file = this.file(id);
    if (!fs.existsSync(file + '.name') || !fs.existsSync(file)) return null;
    const name = fs.readFileSync(file + '.name', 'utf8');
    typeOf(name);
    return { id, name };
  }

  list() {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter(id => ID.test(id)).map(id => this.info(id)).filter(Boolean);
  }

  read(id) {
    const info = this.info(id);
    if (!info) return null;
    return { ...info, mime: typeOf(info.name)[1], bytes: fs.readFileSync(this.file(id)) };
  }

  remove(id) {
    const file = this.file(id);
    fs.rmSync(file + '.name', { force: true });
    fs.rmSync(file, { force: true });
  }

  save({ id, name, bytes }) {
    const present = this.info(id);
    if (present) return present;
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.file(id);
    try {
      fs.writeFileSync(file, bytes);
      fs.writeFileSync(file + '.name', name);
    } catch (err) {
      this.remove(id);
      throw err;
    }
    return { id, name };
  }

  export(data) {
    let total = 0;
    data.sounds = [];
    for (const id of references(data)) {
      const sound = this.read(id);
      if (!sound) throw new Error('Suara tidak ditemukan. Pilih suara lain atau ekspor tanpa suara.');
      total += sound.bytes.length;
      if (total > MAX_BACKUP) throw new Error('Total suara melebihi 30 MB.');
      data.sounds.push({ id, name: sound.name, base64: sound.bytes.toString('base64') });
    }
  }

  import(data, pending, commit) {
    const ids = references(data);
    if (ids.size !== pending.length || pending.some(sound => !ids.has(sound.id))) {
      throw new Error('Daftar suara tidak cocok dengan profil.');
    }
    const added = [];
    try {
      for (const sound of pending) {
        if (this.info(sound.id)) continue;
        this.save(sound);
        added.push(sound.id);
      }
      commit();
    } catch (err) {
      for (const id of added) this.remove(id);
      throw err;
    }
  }
}

module.exports = { SoundStore, validate, prepareSounds };
