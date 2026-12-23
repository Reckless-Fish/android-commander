/* D-Argo theme engine: preset palettes, multicolor accent and dark/light mode.
   Loaded in <head> so the saved theme applies before first paint. */
(() => {
  const PRESETS = {
    phosphor: { label: 'Phosphor', hue: 110, sat: 100, light: 54 },
    cyber: { label: 'Cyber', hue: 172, sat: 72, light: 50 },
    ice: { label: 'Ice', hue: 199, sat: 90, light: 60 },
    amber: { label: 'Amber', hue: 43, sat: 96, light: 56 },
    violet: { label: 'Violet', hue: 268, sat: 84, light: 66 },
    crimson: { label: 'Crimson', hue: 348, sat: 84, light: 62 },
  };
  const KEY = 'dargo.theme';

  function read() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (_) {}
  }

  const saved = read();
  const state = {
    preset: PRESETS[saved.preset] ? saved.preset : 'phosphor',
    mode: saved.mode === 'light' ? 'light' : 'dark',
    hue: Number.isFinite(saved.hue) ? saved.hue : null,
  };

  function hslToRgb(h, s, l) {
    const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
    const f = (n) => {
      const k = (n + h / 30) % 12;
      const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(255 * c);
    };
    return [f(0), f(8), f(4)];
  }

  function apply() {
    const root = document.documentElement;
    const p = PRESETS[state.preset];
    const hue = state.hue == null ? p.hue : state.hue;
    root.dataset.theme = state.preset;
    root.dataset.mode = state.mode;
    root.style.setProperty('--accent-hue', String(hue));
    root.style.setProperty('--accent-rgb', hslToRgb(hue, 92, 55).join(', '));
    root.style.setProperty('--accent-2-rgb', hslToRgb((hue + 76) % 360, 92, 58).join(', '));
    root.style.setProperty('--teal', `hsl(${hue} 92% 55%)`);
    root.style.setProperty('--teal-2', `hsl(${hue} 92% 72%)`);
    root.style.setProperty('--cyan', `hsl(${(hue + 76) % 360} 92% 60%)`);
  }
  apply();

  // ---------------------------------------------------------------- picker ---
  function buildPicker() {
    const anchor = document.getElementById('btnTheme');
    if (!anchor || document.getElementById('themePop')) return;
    const pop = document.createElement('div');
    pop.id = 'themePop';
    pop.className = 'dg-theme-pop hidden';
    pop.innerHTML = `
      <div class="dg-menu-note">Appearance</div>
      <div class="dg-mode-seg" role="group" aria-label="Color mode">
        <button data-mode="dark">◐ Dark</button>
        <button data-mode="light">◑ Light</button>
      </div>
      <div class="dg-menu-note">Theme</div>
      <div class="dg-theme-swatches">
        ${Object.entries(PRESETS).map(([id, p]) => `
          <button data-preset="${id}" title="${p.label}">
            <i style="background:hsl(${p.hue} ${p.sat}% ${p.light}%)"></i><span>${p.label}</span>
          </button>`).join('')}
      </div>
      <div class="dg-menu-note">Multicolor accent</div>
      <label class="dg-hue-row">
        <input type="range" id="themeHue" min="0" max="360" step="1" />
        <span class="mono small" id="themeHueVal">110°</span>
      </label>
      <div class="row" style="margin-top:6px;">
        <button id="themeReset" class="small-btn">Reset accent</button>
      </div>`;
    document.body.appendChild(pop);

    const hue = pop.querySelector('#themeHue');
    const hueVal = pop.querySelector('#themeHueVal');
    const sync = () => {
      const h = state.hue == null ? PRESETS[state.preset].hue : state.hue;
      hue.value = String(h);
      hueVal.textContent = `${h}°`;
      pop.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('on', b.dataset.preset === state.preset && state.hue == null));
      pop.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
    };

    const open = () => {
      pop.classList.remove('hidden');
      const r = anchor.getBoundingClientRect();
      const w = pop.offsetWidth;
      const left = Math.min(window.innerWidth - w - 8, Math.max(8, r.right - w));
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(r.bottom + 8)}px`;
      pop.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px 0`;
      sync();
    };
    const close = () => pop.classList.add('hidden');

    anchor.addEventListener('click', (e) => {
      e.stopPropagation();
      if (pop.classList.contains('hidden')) open(); else close();
    });
    document.addEventListener('click', (e) => {
      if (!pop.contains(e.target) && e.target !== anchor) close();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

    pop.addEventListener('click', (e) => {
      const preset = e.target.closest('[data-preset]');
      if (preset) { state.preset = preset.dataset.preset; state.hue = null; apply(); save(); sync(); return; }
      const mode = e.target.closest('[data-mode]');
      if (mode) { state.mode = mode.dataset.mode; apply(); save(); sync(); return; }
      if (e.target.closest('#themeReset')) { state.hue = null; apply(); save(); sync(); }
    });
    hue.addEventListener('input', () => {
      state.hue = Number(hue.value);
      hueVal.textContent = `${state.hue}°`;
      apply();
    });
    hue.addEventListener('change', save);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildPicker);
  else buildPicker();

  window.dargoTheme = { apply, state, presets: PRESETS };
})();
