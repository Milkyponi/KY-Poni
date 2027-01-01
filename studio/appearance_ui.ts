(function () {
  'use strict';
  const panel = document.getElementById('appearance-tools');
  if (!panel) return;
  const { normalize } = window.KYAppearance;
  const ranges: Record<string, [number, number]> = { opacity: [0, 100], spacing: [0, 40], speed: [25, 300], maxMessages: [0, 100] };
  const sliders = {
    opacity: ['Opasitas gelembung', '%', 'Mengubah latar gelembung tanpa memudarkan teks.'],
    spacing: ['Jarak tambahan', ' px', 'Menambah jarak antar pesan di atas jarak bawaan tema.'],
    speed: ['Kecepatan masuk', '%', '100% mengikuti kecepatan animasi bawaan.'],
    maxMessages: ['Batas pesan', '', '0 mengikuti batas otomatis sesuai ruang overlay.']
  };
  const toggles = {
    avatar: ['Avatar', 'Tampilkan foto atau karakter pada tema yang mendukung avatar.'],
    badges: ['Lencana', 'Tampilkan lencana peran, membership dan nominal Super Chat.'],
    shadow: ['Bayangan teks', 'Tambahkan bayangan agar pesan terbaca di latar terang.']
  };
  const roles = { owner: 'Pemilik', mod: 'Moderator', member: 'Member', chat: 'Penonton', superchat: 'Super Chat' };

  panel.innerHTML = `<details class="control-block">
    <summary class="field-label">Tampilan lanjutan</summary>
    <div class="ky-look-body">
      ${Object.entries(sliders).map(([key, [label, , tip]]) => `
        <label title="${tip}"><span class="field-header-row">${label}<output class="field-value-accent"></output></span>
          <input type="range" class="scale-slider" name="${key}" min="${ranges[key][0]}" max="${ranges[key][1]}">
        </label>`).join('')}
      <div class="ky-switches">${Object.entries(toggles).map(([key, [label, tip]]) =>
        `<label title="${tip}"><input type="checkbox" name="${key}"> ${label}</label>`).join('')}</div>
      <strong>Warna nama</strong>
      ${Object.entries(roles).map(([key, label]) => `
        <div class="ky-color"><label for="ky-color-${key}">${label}</label>
          <input id="ky-color-${key}" type="color" name="${key}" title="Pilih warna nama untuk ${label}">
          <button type="button" data-reset="${key}" title="Gunakan warna tema untuk ${label}">Tema</button>
        </div>`).join('')}
      <button type="button" data-reset="all" title="Kembalikan semua opsi tampilan lanjutan ke bawaan">Reset tampilan lanjutan</button>
    </div>
  </details>`;

  let state: StudioAppearance;
  function set(value?: unknown) {
    state = normalize(value);
    for (const input of panel!.querySelectorAll('input')) {
      if (input.type === 'checkbox') input.checked = state[input.name as keyof typeof toggles];
      if (input.type === 'range') {
        const key = input.name as keyof typeof sliders;
        input.value = String(state[key]);
        input.style.setProperty('--range-pct', (state[key] - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100 + '%');
        input.parentElement!.querySelector('output')!.value = key === 'maxMessages' && !state[key]
          ? 'Otomatis' : state[key] + sliders[key][1];
      }
      if (input.type === 'color') {
        const key = input.name;
        input.value = state.colors[key] || '#ffffff';
        (input.nextElementSibling as HTMLButtonElement).disabled = !state.colors[key];
        input.classList.toggle('ky-theme-color', !state.colors[key]);
      }
    }
  }

  function save() {
    set(state);
    window.savePersonalization('appearance', window.KYLook!.read());
  }

  panel.addEventListener('input', (event) => {
    const target = event.target as HTMLInputElement;
    if (target.type === 'color') state.colors[target.name] = target.value;
    else if (target.type === 'checkbox') state[target.name as keyof typeof toggles] = target.checked;
    else state[target.name as keyof typeof sliders] = target.valueAsNumber;
    save();
  });
  panel.addEventListener('click', ({ target }) => {
    const key = (target as HTMLElement).dataset.reset;
    if (!key) return;
    if (key === 'all') state = normalize();
    else state.colors[key] = '';
    save();
  });

  window.KYLook = { set, read: () => normalize(state) };
  set();
})();
