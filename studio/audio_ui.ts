(() => {
  interface SoundFile { id: string; name: string }
  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const input = (id: string) => el<HTMLInputElement>(id);
  const select = (id: string) => el<HTMLSelectElement>(id);
  const player = KYSounds.create();
  const role = select('audio-role');
  const sound = select('event-sound');
  const message = el('audio-message');
  const enabled = input('audio-enabled');
  const master = input('audio-volume');
  const cooldown = input('audio-cooldown');
  const eventEnabled = input('event-enabled');
  const volume = input('event-volume');
  const preset = select('audio-preset');
  const file = input('sound-file');
  const theme = () => select('select-theme').value;
  const names = {
    theme: 'Ikuti tema', classic:'Classic · Notifikasi', persona5:'Persona 5 · Kartu',
    persona3reload:'Persona 3 · Kristal', persona4golden:'Persona 4 · TV retro',
    undertale:'Undertale · Piksel', cyberpunk2077:'Cyberpunk · Digital',
    amongus:'Among Us · Pop', aceattorney:'Ace Attorney · Mesin tik', hades:'Hades · Metal'
  };
  const roles: Record<string, string> = {chat:'Chat biasa', member:'Member', mod:'Moderator', owner:'Pemilik kanal',
    superchat:'Super Chat', membership:'Membership baru'};
  for (const [id, label] of Object.entries(roles)) role.add(new Option(label, id));

  let audio = KYDefaults.audio();
  let files: SoundFile[] = [];
  let revision = 0;
  const event = () => audio.events[role.value];
  const missing = (id: string) => !Object.hasOwn(names, id) && !files.some(f => f.id === id);

  function levels() {
    for (const input of [master, volume, cooldown]) {
      input.style.setProperty('--range-pct', 100 * input.valueAsNumber / Number(input.max) + '%');
      input.nextElementSibling!.textContent = input === cooldown
        ? (Number(input.value) / 1000).toLocaleString('id') + ' dtk' : input.value + '%';
    }
  }

  function render() {
    enabled.checked = audio.enabled;
    el('sound-indicator').textContent = audio.enabled ? 'Aktif' : 'Nonaktif';
    master.value = String(audio.volume);
    cooldown.value = String(audio.cooldown);
    volume.value = String(event().volume);
    eventEnabled.checked = event().enabled;
    sound.replaceChildren();
    for (const [id, name] of Object.entries(names)) sound.add(new Option(name,id));
    for (const f of files) sound.add(new Option(f.name,f.id));
    if (missing(event().sound)) sound.add(new Option('Berkas hilang', event().sound));
    sound.value = event().sound;
    const gaps = Object.keys(roles).filter(key => missing(audio.events[key].sound));
    el('audio-missing').textContent = gaps.length ? 'Suara hilang untuk ' + gaps.map(k => roles[k]).join(', ') + '. Pilih suara lain atau impor ulang.' : '';
    levels();
  }
  function save() {
    player.stop();
    message.textContent = '';
    preset.value = '';
    audio.enabled = enabled.checked;
    el('sound-indicator').textContent = audio.enabled ? 'Aktif' : 'Nonaktif';
    audio.volume = master.valueAsNumber;
    audio.cooldown = cooldown.valueAsNumber;
    Object.assign(event(), {enabled:eventEnabled.checked, volume:volume.valueAsNumber, sound:sound.value});
    levels();
    window.savePersonalization('audio', audio);
  }
  for (const control of [enabled, master, cooldown, volume, eventEnabled]) control.oninput = save;
  sound.onchange = () => { save(); render(); };
  role.onchange = () => { player.stop(); message.textContent = ''; render(); };
  preset.onchange = () => {
    const values: Record<string, [boolean, number, number]> = {Senyap:[false,40,1000], Ringan:[true,20,2000], Normal:[true,40,1000], Ramai:[true,65,500]};
    const [active, level, delay] = values[preset.value];
    enabled.checked = active;
    master.value = String(level);
    cooldown.value = String(delay);
    save();
  };
  el('audio-reset').onclick = () => { audio = KYDefaults.audio(); render(); save(); };
  el('audio-preview').onclick = async () => {
    const ok = await player.preview(role.value, theme(), audio);
    message.textContent = ok ? 'Diputar di Studio saja.' : 'Suara tidak tersedia. Periksa berkas dan volume.';
  };

  async function request<T = unknown>(path: string, data?: object): Promise<T> {
    const response = await fetch('/api/' + path, data && {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Permintaan gagal.');
    return result;
  }
  el('audio-test').onclick = async () => {
    if (!confirm('Putar suara uji di overlay OBS? Penonton dapat mendengarnya meski suara otomatis nonaktif.')) return;
    try {
      if (missing(event().sound) || !audio.volume || !event().volume) throw new Error('Pilih suara yang tersedia dan naikkan volume.');
      if (!await window.flushPersonalization()) throw new Error('Simpan pengaturan sebelum menguji.');
      await request('live', {action:'audioTest', role:role.value, confirmed:true});
      message.textContent = 'Uji dikirim. Periksa meter audio di OBS.';
    } catch (err) { message.textContent = err instanceof Error ? err.message : String(err); }
  };

  function button(label: string, fn: () => void) {
    const btn = document.createElement('button');
    btn.className = 'btn-sim';
    btn.textContent = label;
    btn.onclick = fn;
    return btn;
  }
  async function refresh() {
    const ticket = ++revision;
    try {
      const result = await request<{ sounds: SoundFile[] }>('sounds');
      if (ticket !== revision) return;
      files = result.sounds;
      const list = el('sound-files');
      list.replaceChildren();
      for (const f of files) {
        const row = document.createElement('div');
        const label = document.createElement('span');
        label.textContent = f.name;
        row.append(label, button('Dengar', async () => {
          const sample = KYDefaults.audio(audio);
          sample.events[role.value].sound = f.id;
          if (!await player.preview(role.value, theme(), sample)) message.textContent = 'Suara gagal diputar.';
        }), button('Pakai', () => {
          sound.value = f.id;
          save();
          render();
          message.textContent = 'Dipakai untuk ' + roles[role.value] + '.';
        }), button('Hapus', async () => {
          if (!confirm('Hapus ' + f.name + ' dari PC? Profil lain yang memakainya akan kehilangan suara ini.')) return;
          try {
            player.stop();
            await request('sounds/delete', {id:f.id});
            for (const e of Object.values(audio.events)) if (e.sound === f.id) e.sound = 'theme';
            render();
            save();
            await refresh();
          } catch (err) { message.textContent = err instanceof Error ? err.message : String(err); }
        }));
        list.append(row);
      }
      render();
    } catch { message.textContent = 'Daftar suara kustom gagal dimuat.'; }
  }

  el('sound-add').onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected) return;
    try {
      if (selected.size > 5 * 1024 * 1024) throw new Error('Ukuran maksimal 5 MB.');
      const base64 = await new Promise<string>((resolve,reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(',')[1]);
        reader.onerror = () => reject(new Error('Berkas tidak terbaca.'));
        reader.readAsDataURL(selected);
      });
      await request('sounds', {name:selected.name,base64});
      message.textContent = 'Suara ditambahkan. Klik Dengar atau Pakai.';
      await refresh();
    } catch (err) { message.textContent = err instanceof Error ? err.message : String(err); }
  };
  window.KYAudioUI = {
    forget(id) {
      player.forget(id);
      refresh();
    },
    set(value) {
      player.stop();
      audio = KYDefaults.audio(value);
      message.textContent = '';
      render();
      refresh();
    }
  };
})();
