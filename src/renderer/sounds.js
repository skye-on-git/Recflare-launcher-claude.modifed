// UI sounds: soft effects for hovering, clicking, switching tabs, opening things, toggles and
// notices. Each sound is decoded when the launcher starts; a file that cannot be decoded is
// skipped (and noted in the console) instead of breaking anything. Turn it off in Settings.
(() => {
  const RF = window.RF;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!RF || !Ctx) return;

  const VOLUME = 0.35;
  const buffers = new Map();
  const lastPlayed = new Map();
  let ctx = null;
  let loading = null;
  let lastGesture = 0;
  let cardFlip = false;
  let lastView = document.body.dataset.view || 'play';

  const enabled = () => RF.settings?.uiSounds !== false;

  async function load() {
    const manifest = await (await fetch('sounds/sounds.json')).json();
    await Promise.all(
      Object.entries(manifest.files).map(async ([name, file]) => {
        try {
          const res = await fetch(`sounds/${file}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          buffers.set(name, await ctx.decodeAudioData(await res.arrayBuffer()));
        } catch (error) {
          console.warn(`[sounds] skipping unreadable sound "${name}":`, error?.message ?? error);
        }
      }),
    );
  }
  function ensure() {
    if (ctx) return;
    try {
      ctx = new Ctx();
      loading = load().catch((error) => console.warn('[sounds] could not load sounds:', error?.message ?? error));
    } catch {
      ctx = null;
    }
  }

  function play(name, gain = 1, minGapMs = 25) {
    if (!enabled()) return;
    ensure();
    const buffer = buffers.get(name);
    if (!ctx || !buffer) return;
    const now = performance.now();
    if (now - (lastPlayed.get(name) ?? -1e9) < minGapMs) return;
    lastPlayed.set(name, now);
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const volume = ctx.createGain();
    volume.gain.value = VOLUME * gain;
    source.connect(volume).connect(ctx.destination);
    source.start();
  }
  RF.sound = { play, enabled };

  // A sound for a tab change only plays when the person caused it (clicked or pressed a key).
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, () => { lastGesture = Date.now(); ensure(); }, true);
  }
  const byUser = () => Date.now() - lastGesture < 800;

  const NAV = {
    play: 'nav_home', people: 'nav_people', chats: 'nav_chats', profile: 'nav_profile', photos: 'nav_photos',
    rooms: 'nav_rooms', popular: 'nav_popular', create: 'nav_create', settings: 'nav_settings',
  };
  document.addEventListener('rf:view', (event) => {
    const view = event.detail;
    const was = lastView;
    lastView = view;
    if (!byUser()) return;
    if (view === 'studio') play('mode_studio');
    else if (was === 'studio') play('mode_flare');
    else if (view === 'room' || view === 'person') play('open');
    else if (NAV[view]) play(NAV[view]);
  });

  const HOVER = '.dock-link, .room, .person, .photo, .slide, .btn, .mode-toggle, .credit-link, .modal button, .lightbox button';
  document.addEventListener('mouseover', (event) => {
    const target = event.target.closest?.(HOVER);
    if (!target || (event.relatedTarget && target.contains(event.relatedTarget))) return;
    if (target.matches('.dock-link')) play('hover_nav', 0.6, 60);
    else if (target.matches('.room, .person, .photo, .slide')) {
      cardFlip = !cardFlip;
      play(cardFlip ? 'hover_card_a' : 'hover_card_b', 0.6, 60);
    } else play('hover_button', 0.6, 60);
  });

  document.addEventListener('click', (event) => {
    const target = event.target.closest?.('button, .btn');
    if (!target || target.closest('.dock-link, .mode-toggle') || target.matches('input')) return;
    if (target.id === 'play') play('play');
    else if (target.matches('.primary')) play('press');
    else play('click');
  });
  document.addEventListener('change', (event) => {
    if (event.target.matches?.('input[type="checkbox"]')) play(event.target.checked ? 'toggle_on' : 'toggle_off');
  });

  const toasts = document.getElementById('toasts');
  if (toasts)
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node.classList?.contains('toast')) play(node.querySelector('[data-icon*="alert"]') ? 'error' : 'notify');
    }).observe(toasts, { childList: true });
})();
