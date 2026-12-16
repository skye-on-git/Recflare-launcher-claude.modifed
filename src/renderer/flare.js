// RecFlare mode: the Studio toggle and the Home / People / Chats / Your profile / Photos / Rooms /
// Popular rooms / Create tabs, plus the room page, the player page and the photo viewer.
// Everything is fetched from the game's own services (through the launcher's main process,
// which logs each call to recflare-api.log) and drawn right here. Nothing opens a browser.
(() => {
  const RF = window.RF;
  const D = window.RFData;
  if (!RF || !D) return;
  const { api, el, icon, toast, show } = RF;
  const $ = (id) => document.getElementById(id);
  const sound = (name) => RF.sound?.play(name);

  // Service hosts come from the name server (ns.recflare.net); these are the fallbacks.
  const DEFAULT_HOSTS = {
    rooms: 'https://rooms.recflare.net',
    accounts: 'https://accounts.recflare.net',
    api: 'https://api.recflare.net',
    chat: 'https://chat.recflare.net',
  };
  let hosts = {};
  const hostsReady = Promise.resolve(api.call?.('RecFlareLauncher.services'))
    .then((map) => (hosts = map ?? {}))
    .catch(() => {});
  const svc = async (name) => {
    await hostsReady;
    return hosts[name] ?? DEFAULT_HOSTS[name];
  };

  let account = null;

  // ---- data access ------------------------------------------------------------------------
  const memo = new Map();
  async function cached(key, loader, force = false) {
    const hit = memo.get(key);
    if (!force && hit && Date.now() - hit.at < 60000) return hit.value;
    const value = await loader();
    memo.set(key, { at: Date.now(), value });
    return value;
  }
  async function get(url) {
    const res = await api.get(url);
    if (!res?.ok) {
      const error = new Error(`HTTP ${res?.status ?? 0}`);
      error.status = res?.status ?? 0;
      throw error;
    }
    return res.json;
  }
  const fetchHot = async (skip, take) => D.roomsFromHot(await get(`${await svc('rooms')}/rooms/hot?skip=${skip}&take=${take}`));
  const fetchPhotos = async () => D.photosFromSlideshow(await get(`${await svc('api')}/api/images/v1/slideshow?take=40`));
  const fetchRoom = async (id) => D.roomDetail(await get(`${await svc('rooms')}/rooms/${encodeURIComponent(id)}`));
  const fetchRoomsBy = async (id) => D.roomsFromAny(await get(`${await svc('rooms')}/rooms/ownedby/${encodeURIComponent(id)}`));
  const fetchShowcase = async (id) => D.roomsFromAny(await get(`${await svc('rooms')}/showcase/${encodeURIComponent(id)}`));
  const fetchRelations = async () => D.relationships(await get(`${await svc('api')}/api/relationships/v2/get`));
  const fetchInteraction = async (id) => D.roomInteraction(await get(`${await svc('rooms')}/rooms/${encodeURIComponent(id)}/interactionby/me`));
  // Calls that change something. Resolves to the reply; never throws.
  const change = async (method, url, extra = {}) => {
    try {
      return (await api.call('RecFlareLauncher.apiSend', { method, url, ...extra })) ?? { ok: false, status: 0 };
    } catch {
      return { ok: false, status: 0 };
    }
  };
  const relations = (force) => cached('relations', fetchRelations, force);
  const fetchPlayerPhotos = async (id) =>
    D.photosFromPlayer(await get(`${await svc('api')}/api/images/v4/player/${encodeURIComponent(id)}?skip=0&take=100`));

  // The signed-in player's own rooms. Tries the two endpoints the game's room service is known
  // to use for this; null when neither exists.
  async function fetchMyRooms() {
    const base = await svc('rooms');
    for (const path of ['createdby/me', 'ownedby/me']) {
      try {
        return D.roomsFromAny(await get(`${base}/rooms/${path}`));
      } catch (error) {
        if (error.status === 401 || error.status === 403) throw error;
      }
    }
    return null;
  }

  const accountNames = new Map();
  async function fetchAccounts(ids) {
    const want = [...new Set(ids)].filter((id) => id && !accountNames.has(id));
    if (want.length)
      try {
        for (const [id, a] of D.accountMap(await get(`${await svc('accounts')}/account/bulk?id=${want.join(',')}`))) accountNames.set(id, a);
      } catch {
        // names are a nicety; cards still render without them
      }
    return accountNames;
  }
  // { id } or { username } -> { id, username, displayName, profileImage } or null.
  async function findAccount({ id, username }) {
    if (id) {
      const found = (await fetchAccounts([id])).get(id);
      return found ? { id, ...found } : null;
    }
    const clean = D.cleanUsername(username);
    if (!clean) return null;
    const base = await svc('accounts');
    try {
      const one = D.accountOne(await get(`${base}/account/username/${encodeURIComponent(clean)}`));
      if (one) return one;
    } catch {
      // fall through to the search
    }
    try {
      return D.pickAccount(D.accountList(await get(`${base}/account/search?name=${encodeURIComponent(clean)}`)), clean);
    } catch {
      return null;
    }
  }

  // ---- small building blocks -------------------------------------------------------------
  const button = (cls, label, iconName, onClick) => {
    const b = el('button', `btn ${cls}`, ...(iconName ? [icon(iconName)] : []), label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };
  const head = (title, sub) => el('header', 'page-head', el('h1', '', title), el('p', 'lead', sub));
  const block = (title, ...content) => el('section', 'block', el('div', 'block-head', el('h2', '', title)), ...content);
  const note = (text, ...actions) => el('div', 'panel note', el('p', '', text), ...(actions.length ? [el('div', 'btn-row', ...actions)] : []));
  const signInNote = (text) => note(text, button('primary', 'Sign in', 'log-in', () => $('sign-in')?.click()));
  const backBar = () => el('div', 'back-bar', button('ghost sm', 'Back', 'chevron-left', () => back()));

  function avatar(name, image, cls = 'avatar') {
    const a = el('span', cls, D.initials(name));
    if (image) {
      const img = new Image();
      img.alt = '';
      img.onload = () => a.replaceChildren(img);
      img.src = D.imageUrl(image, 128);
    }
    return a;
  }
  const activate = (node, fn) => {
    node.tabIndex = 0;
    node.addEventListener('click', fn);
    node.addEventListener('keydown', (e) => e.key === 'Enter' && fn());
    return node;
  };

  function roomCard(room, byName) {
    const art = el(
      'div',
      'room-art',
      el('div', 'room-counts', el('span', '', icon('footprints'), D.compact(room.visits)), el('span', '', icon('heart'), D.compact(room.cheers))),
    );
    if (room.image) {
      const img = el('img', 'room-img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = D.imageUrl(room.image, 512);
      img.onerror = () => img.remove();
      art.prepend(img);
    } else art.style.setProperty('--hue', String((room.id * 37) % 360));
    return activate(
      el('li', 'room', art, el('div', 'room-name', `^${room.name}`), el('div', 'room-by', byName ? `@${byName}` : '')),
      () => openRoom({ id: room.id, name: room.name }),
    );
  }
  async function roomList(rooms) {
    const names = await fetchAccounts(rooms.map((r) => r.creatorId));
    return el('ul', 'rooms', ...rooms.map((r) => roomCard(r, names.get(r.creatorId)?.username)));
  }

  const miniButton = (label, fn, cls = 'outline sm') => {
    const b = button(cls, label, null, (event) => {
      event?.stopPropagation?.();
      void fn();
    });
    b.addEventListener('keydown', (e) => e.stopPropagation());
    return b;
  };
  function personCard({ name, sub, id, username, image, actions = [] }) {
    const card = el(
      'li',
      'person',
      avatar(name, image),
      el('span', 'person-text', el('span', 'person-name', name), el('span', 'person-sub', sub)),
      ...(actions.length ? [el('span', 'person-actions', ...actions)] : []),
    );
    return id || username ? activate(card, () => openPerson({ id, username })) : card;
  }
  // Friend-graph calls (?id=<player>); on success the lists reload.
  async function friendCall(path, id, doneText) {
    const res = await change('POST', `${await svc('api')}/api/relationships${path}?id=${encodeURIComponent(id)}`);
    if (!res?.ok) return toast(`That didn't work (HTTP ${res?.status ?? 0}).`, 'circle-alert');
    memo.delete('relations');
    if (doneText) toast(doneText, 'check');
    loaders[current()]?.(true);
  }

  function photoTile(photo) {
    const img = el('img', 'photo-img');
    img.alt = '';
    img.loading = 'lazy';
    img.src = D.imageUrl(photo.name, 480);
    img.onerror = () => tile.remove();
    const who = photo.username ? `@${photo.username}` : '';
    const where = photo.roomName ? ` in ^${photo.roomName}` : '';
    const caption = photo.description || `${who}${where}`.trim();
    const tile = activate(el('li', 'photo', img, el('span', 'photo-cap', caption)), () => openPhoto(photo));
    return tile;
  }
  const photoGrid = (photos) => el('ul', 'photos', ...photos.map(photoTile));

  // ---- uploading photos --------------------------------------------------------------------
  const IMAGE_TYPES = '.jpg,.jpeg,.png,.webp,.bmp,.gif,.tif,.tiff,.avif';
  const readBytes = async (file) =>
    new Uint8Array(
      file.arrayBuffer
        ? await file.arrayBuffer()
        : await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsArrayBuffer(file);
          }),
    );
  const toBase64 = (bytes) => {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  // The server only takes real PNG and JPEG files: anything else is re-saved as a JPEG here.
  async function prepareUpload(file) {
    let bytes = await readBytes(file);
    const format = D.imageFormat(bytes);
    if (format === 'jpeg' || format === 'png') return { bytes, mime: format === 'png' ? 'image/png' : 'image/jpeg', name: file.name };
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    if (!blob) throw new Error('This picture could not be converted to a JPEG.');
    bytes = await readBytes(blob);
    return { bytes, mime: 'image/jpeg', name: `${file.name.replace(/\.[^.]+$/, '')}.jpg` };
  }
  function refreshPhotos() {
    for (const key of [...memo.keys()]) if (key.startsWith('photos-of:')) memo.delete(key);
    loaders[current()]?.(true);
  }
  // The rooms a photo can be filed under: your own first, then the popular ones.
  async function fillRoomOptions(select) {
    const option = (value, text) => Object.assign(el('option', '', text), { value });
    select.replaceChildren(option('', 'Same room as my last photo'), option('none', 'No room'));
    const group = (label, rooms) => {
      if (!rooms?.length) return;
      const g = el('optgroup');
      g.label = label;
      g.append(...rooms.map((r) => option(String(r.id), `^${r.name}`)));
      select.append(g);
    };
    group('Your rooms', await cached('rooms-by:me', fetchMyRooms).catch(() => null));
    group('Popular rooms', await cached('hot24', () => fetchHot(0, 24)).catch(() => null));
  }
  // A button plus a small panel: choose photos, add a description, upload.
  function uploadControl() {
    const wrap = el('div', 'upload');
    const input = el('input');
    input.type = 'file';
    input.accept = IMAGE_TYPES;
    input.multiple = true;
    input.hidden = true;
    const pickButton = button('primary', 'Upload photos', 'upload', () => input.click());
    const panel = el('div', 'panel upload-panel');
    panel.hidden = true;
    wrap.append(pickButton, input, panel);
    input.addEventListener('change', () => {
      const files = [...input.files];
      input.value = '';
      if (files.length) openPanel(files);
    });
    function openPanel(files) {
      const description = el('input', 'input');
      description.type = 'text';
      description.placeholder = 'Name or description (optional)';
      description.maxLength = 280;
      const roomPick = el('select', 'input');
      roomPick.setAttribute('aria-label', 'Room');
      void fillRoomOptions(roomPick);
      const isPublic = el('input', 'switch');
      isPublic.type = 'checkbox';
      isPublic.checked = true;
      const status = el('p', 'muted upload-status', `${files.length} photo${files.length === 1 ? '' : 's'} chosen.`);
      const go_ = button('primary', `Upload ${files.length === 1 ? 'photo' : `${files.length} photos`}`, 'upload', run);
      const cancel = button('ghost', 'Cancel', null, () => (panel.hidden = true));
      panel.replaceChildren(
        el('p', '', files.map((f) => f.name).join(', ')),
        description,
        el('label', 'row-inline', el('span', '', 'Room'), roomPick),
        el('label', 'row-inline', isPublic, el('span', '', 'Public (everyone can see it)')),
        status,
        el('div', 'btn-row', go_, cancel),
      );
      panel.hidden = false;
      async function run() {
        go_.disabled = cancel.disabled = true;
        let done = 0;
        let failed = 0;
        for (const [i, file] of files.entries()) {
          status.textContent = `Uploading ${i + 1} of ${files.length}: ${file.name}`;
          try {
            const prepared = await prepareUpload(file);
            const result = await api.call('RecFlareLauncher.photoUpload', {
              name: prepared.name,
              mime: prepared.mime,
              data: toBase64(prepared.bytes),
              description: description.value.trim(),
              isPublic: isPublic.checked,
              roomId: roomPick.value === '' ? undefined : roomPick.value === 'none' ? null : Number(roomPick.value),
            });
            if (result?.ok) done++;
            else {
              failed++;
              toast(result?.error ?? "The photo couldn't be uploaded.", 'circle-alert');
              if (failed >= 3) break;
            }
          } catch (error) {
            failed++;
            toast(`${file.name}: ${error?.message ?? "couldn't be read"}`, 'circle-alert');
          }
        }
        if (done) toast(`${done} photo${done === 1 ? '' : 's'} uploaded.`, 'check');
        panel.hidden = true;
        if (done) refreshPhotos();
      }
    }
    return wrap;
  }

  // ---- navigation: room page, player page, photo viewer ------------------------------------
  const stack = [];
  const target = { room: null, person: null };
  const current = () => document.body.dataset.view;
  function go(view) {
    stack.push({ view: current(), room: target.room, person: target.person });
    show(view);
  }
  function back() {
    const prev = stack.pop();
    if (!prev) return show('play');
    target.room = prev.room;
    target.person = prev.person;
    sound('close');
    show(prev.view);
  }
  function openRoom({ id, name }) {
    if (id === undefined || id === null) return;
    target.room = { id, name };
    go('room');
  }
  function openPerson({ id, username }) {
    const mine = account && ((id && id === account.accountId) || (username && account.username && username.toLowerCase() === account.username.toLowerCase()));
    if (mine) return go('profile');
    if (!id && !D.cleanUsername(username)) return toast('Enter a valid username.', 'circle-alert');
    target.person = { id, username };
    go('person');
  }
  RF.openRoom = openRoom;
  RF.openPerson = openPerson;

  const lightbox = $('lightbox');
  function photoActions(photo) {
    const box = $('lightbox-actions');
    box.replaceChildren();
    if (!photo.own) return;
    const showName = () => {
      const rename = button('outline sm', 'Change name', 'pencil', () => editName());
      const access = button('outline sm', photo.isPublic ? 'Make private' : 'Make public', null, async () => {
        const result = await api.call('RecFlareLauncher.photoAccess', { imageName: photo.name, isPublic: !photo.isPublic });
        if (result?.ok) {
          photo.isPublic = !photo.isPublic;
          toast(photo.isPublic ? 'Photo is public.' : 'Photo is private.', 'check');
          refreshPhotos();
          showName();
        } else toast(result?.error ?? "The photo couldn't be changed.", 'circle-alert');
      });
      const del = button('outline sm danger', 'Delete', 'trash-2', () => removePhoto());
      box.replaceChildren(el('span', 'photo-name', photo.description || 'No name'), rename, access, del);
    };
    const editName = () => {
      const input = el('input', 'input');
      input.type = 'text';
      input.value = photo.description || '';
      input.maxLength = 280;
      input.placeholder = 'Photo name';
      const save = button('primary sm', 'Save', 'check', async () => {
        save.disabled = true;
        const result = await api.call('RecFlareLauncher.photoRename', { imageName: photo.name, description: input.value.trim() });
        if (result?.ok) {
          photo.description = input.value.trim();
          toast('Photo name saved.', 'check');
          refreshPhotos();
          showName();
        } else {
          save.disabled = false;
          toast(result?.error ?? "The name couldn't be changed.", 'circle-alert');
        }
      });
      box.replaceChildren(input, save, button('ghost sm', 'Cancel', null, showName));
      input.focus();
    };
    const removePhoto = async () => {
      const yes = await RF.confirmBox('Delete this photo?', "It is removed from your account and can't be brought back.", 'Delete photo', 'trash-2');
      if (!yes) return;
      const result = await api.call('RecFlareLauncher.photoDelete', { imageName: photo.name });
      if (result?.ok) {
        closePhoto();
        toast('Photo deleted.', 'check');
        refreshPhotos();
      } else toast(result?.error ?? "The photo couldn't be deleted.", 'circle-alert');
    };
    showName();
  }
  function openPhoto(photo) {
    const img = $('lightbox-img');
    img.src = D.imageUrl(photo.name, 1600);
    photoActions(photo);
    const cap = $('lightbox-cap');
    cap.replaceChildren();
    if (photo.username) cap.append(el('span', '', 'Photo by '), linkButton(`@${photo.username}`, () => { closePhoto(); openPerson({ username: photo.username }); }));
    if (photo.roomName) cap.append(el('span', '', photo.username ? ' in ' : 'Photo in '), linkButton(`^${photo.roomName}`, () => { closePhoto(); openRoom({ id: photo.roomId, name: photo.roomName }); }));
    lightbox.hidden = false;
    sound('paper_open');
  }
  function closePhoto() {
    if (lightbox.hidden) return;
    lightbox.hidden = true;
    $('lightbox-img').removeAttribute('src');
    sound('paper_close');
  }
  const linkButton = (text, fn) => {
    const b = el('button', 'credit-link', text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  $('lightbox-close').addEventListener('click', closePhoto);
  lightbox.addEventListener('click', (e) => e.target === lightbox && closePhoto());
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closePhoto());

  // ---- tabs --------------------------------------------------------------------------------
  const loaders = {};
  const busy = new Set();
  function register(view, build) {
    loaders[view] = async (force = false) => {
      if (busy.has(view)) return;
      busy.add(view);
      const root = $(`${view}-body`);
      if (!root.childElementCount) root.replaceChildren(el('p', 'empty', 'Loading...'));
      try {
        root.replaceChildren(...(await build(force)));
      } catch {
        root.replaceChildren(
          ...(view === 'room' || view === 'person' ? [backBar()] : []),
          note("Couldn't load this right now. Check your connection and try again.", button('outline', 'Try again', 'refresh-cw', () => loaders[view](true))),
        );
      } finally {
        busy.delete(view);
      }
    };
  }

  // A page of rooms (most popular first) with a filter box and Load more.
  async function pagedRooms(force) {
    let all = await cached('hot24', () => fetchHot(0, 24), force);
    const list = el('div', 'rooms-holder');
    const more = button('outline', 'Load more', 'plus', () => loadPage());
    more.hidden = all.length < 24;
    const filter = el('input', 'input');
    filter.type = 'search';
    filter.placeholder = 'Filter these rooms';
    filter.autocomplete = 'off';
    const draw = async () => {
      const shown = D.filterRooms(all, filter.value);
      list.replaceChildren(shown.length ? await roomList(shown) : el('p', 'empty', 'No rooms match.'));
    };
    async function loadPage() {
      more.disabled = true;
      try {
        const next = await fetchHot(all.length, 24);
        const known = new Set(all.map((r) => r.id));
        all = all.concat(next.filter((r) => !known.has(r.id)));
        more.hidden = next.length < 24;
        await draw();
      } catch {
        toast("Couldn't load more rooms.", 'circle-alert');
      }
      more.disabled = false;
    }
    filter.addEventListener('input', draw);
    await draw();
    return { nodes: [filter, list, el('div', 'btn-row', more)], rooms: () => all };
  }

  // People
  register('people', async (force) => {
    const form = el('form', 'search');
    const input = el('input', 'input');
    input.type = 'text';
    input.placeholder = 'Find a player by username';
    input.maxLength = 41;
    input.autocomplete = 'off';
    input.spellcheck = false;
    const go_ = el('button', 'btn primary', icon('search'), 'View profile');
    go_.type = 'submit';
    form.append(input, go_);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      openPerson({ username: input.value.trim().replace(/^@/, '') });
    });
    const [rooms, photos] = await Promise.all([cached('hot24', () => fetchHot(0, 24), force), cached('photos', fetchPhotos, force)]);
    const creators = D.creatorsFromRooms(rooms).slice(0, 12);
    const names = await fetchAccounts(creators.map((c) => c.id));
    const popular = creators
      .map((c) => ({ c, a: names.get(c.id) }))
      .filter((x) => x.a?.username)
      .map(({ c, a }) => personCard({ name: a.displayName, sub: `@${a.username} · ${c.rooms} popular room${c.rooms === 1 ? '' : 's'}`, id: c.id, username: a.username, image: a.profileImage }));
    const recent = D.peopleFromPhotos(photos)
      .slice(0, 12)
      .map((p) => personCard({ name: p.username, sub: `${p.photos} recent photo${p.photos === 1 ? '' : 's'}`, username: p.username }));
    const friendBlocks = [];
    if (account) {
      const rels = await relations(force).catch(() => []);
      const accounts = await fetchAccounts(rels.map((r) => r.id));
      const card = (r, sub, actions) => {
        const a = accounts.get(r.id);
        return personCard({ name: a?.displayName ?? `Player ${r.id}`, sub: a?.username ? `@${a.username}${sub}` : sub.replace(/^ · /, ''), id: r.id, username: a?.username, image: a?.profileImage, actions });
      };
      const incoming = rels.filter((r) => r.type === 2);
      const friends = rels.filter((r) => r.type === 3).sort((x, y) => Number(y.favorited) - Number(x.favorited));
      const sent = rels.filter((r) => r.type === 1);
      if (incoming.length)
        friendBlocks.push(
          block(
            'Friend requests',
            el('ul', 'people', ...incoming.map((r) => card(r, ' · wants to be friends', [miniButton('Accept', () => friendCall('/v2/acceptfriendrequest', r.id, 'Friend added.'), 'primary sm'), miniButton('Decline', () => friendCall('/v2/removefriend', r.id))]))),
          ),
        );
      friendBlocks.push(
        block(
          'Your friends',
          friends.length
            ? el('ul', 'people', ...friends.map((r) => card(r, r.favorited ? ' · ★ favorite' : '', [miniButton('Message', () => openChatWith([r.id]))])))
            : el('p', 'empty', 'No friends yet. Find someone below and add them.'),
        ),
      );
      if (sent.length) friendBlocks.push(block('Requests you sent', el('ul', 'people', ...sent.map((r) => card(r, ' · waiting', [miniButton('Cancel', () => friendCall('/v2/removefriend', r.id))])))));
    }
    return [
      head('People', 'Find players and see who is making things in RecFlare.'),
      form,
      ...friendBlocks,
      ...(popular.length ? [block('Popular creators', el('ul', 'people', ...popular))] : []),
      ...(recent.length ? [block('Recently in photos', el('ul', 'people', ...recent))] : []),
    ];
  });

  // Chats: conversations on the left, the open conversation on the right. Talks to the chat service:
  // GET /thread, GET /thread/{id}, POST /thread (open or create), POST /thread/{id} (send), and
  // POST .../favorite, .../rename, .../leave, .../read (form-encoded, like the game).
  let wantedThread = null;
  let chatTimer = null;
  const CHAT_ERRORS = {
    1: 'The message was empty.',
    5: "You can't message this player.",
    6: 'The message has characters that are not allowed.',
    7: 'You recently left this chat.',
    8: 'This chat is full.',
    11: 'This chat is under moderation.',
    14: "You can't chat with a banned player.",
    15: "This player's privacy settings don't allow messages from you.",
    16: "This player's privacy settings don't allow messages from you.",
  };
  const chatFail = (res) => CHAT_ERRORS[D.chatResult(res?.json)] ?? `The chat service did not accept that (HTTP ${res?.status ?? 0}).`;
  const loadThreads = (force) => cached('threads', async () => D.chatThreads(await get(`${await svc('chat')}/thread?MessageCount=50`)), force);
  const loadThread = async (id) => D.chatThreadWithMessages(await get(`${await svc('chat')}/thread/${encodeURIComponent(id)}?MessageCount=50`));
  const threadTitle = (t, names) =>
    t.name || t.members.filter((id) => id !== account.accountId).map((id) => names.get(id)?.displayName ?? `Player ${id}`).join(', ') || 'Just you';

  // Open (or find) the chat with these players, then show it in the Chats tab.
  async function openChatWith(ids) {
    if (!account) return toast('Sign in to send messages.', 'circle-alert');
    const res = await change('POST', `${await svc('chat')}/thread`, { form: { ids: ids.map(String), messageContents: '' } });
    const thread = D.chatThread(res?.json?.chatThread);
    if (!thread) return toast(chatFail(res), 'circle-alert');
    memo.delete('threads');
    wantedThread = thread.id;
    show('chats');
  }

  async function openThread(meta, pane) {
    clearInterval(chatTimer);
    pane.replaceChildren(el('p', 'empty', 'Loading...'));
    let thread;
    try {
      thread = await loadThread(meta.id);
    } catch {
      thread = null;
    }
    if (!thread) return pane.replaceChildren(note('This conversation could not be loaded.'));
    const base = await svc('chat');
    const names = await fetchAccounts([...thread.members, ...thread.messages.map((m) => m.from)].filter((id) => id > 0));
    const nameOf = (id) => (id === account.accountId ? 'You' : names.get(id)?.displayName ?? names.get(id)?.username ?? `Player ${id}`);
    let title = threadTitle(thread, names);
    const heading = el('h2', 'chat-title', title);
    const log = el('div', 'chat-log');
    let lastId = 0;
    const draw = (messages) => {
      lastId = messages.at(-1)?.id ?? 0;
      log.replaceChildren(
        ...messages.map((m) =>
          m.system
            ? el('div', 'chat-note', D.mentions(m.text, (id) => names.get(id)?.username))
            : el('div', `bubble${m.from === account.accountId ? ' mine' : ''}`, el('span', 'bubble-who', nameOf(m.from)), el('span', '', m.text)),
        ),
      );
      if (!messages.length) log.append(el('p', 'empty', 'No messages yet.'));
      log.scrollTop = log.scrollHeight;
    };
    draw(thread.messages);

    let favorite = thread.favorite;
    const star = button('ghost sm', favorite ? 'Favorited' : 'Favorite', 'star', async () => {
      const res = await change('POST', `${base}/thread/${thread.id}/favorite`, { form: { favorite: favorite ? 'False' : 'True' } });
      if (D.chatResult(res?.json) !== 0) return toast(chatFail(res), 'circle-alert');
      favorite = !favorite;
      star.lastChild.textContent = favorite ? 'Favorited' : 'Favorite';
      memo.delete('threads');
    });
    const rename = button('ghost sm', 'Rename', 'pencil', () => {
      const input = el('input', 'input');
      input.type = 'text';
      input.value = thread.name;
      input.maxLength = 128;
      input.placeholder = 'Chat name';
      const save = button('primary sm', 'Save', 'check', async () => {
        const res = await change('POST', `${base}/thread/${thread.id}/rename`, { form: { name: input.value.trim() } });
        if (D.chatResult(res?.json) !== 0) return toast(chatFail(res), 'circle-alert');
        thread.name = input.value.trim();
        title = threadTitle(thread, names);
        heading.textContent = title;
        memo.delete('threads');
        bar.replaceChildren(...normalBar);
      });
      bar.replaceChildren(input, save, button('ghost sm', 'Cancel', null, () => bar.replaceChildren(...normalBar)));
      input.focus();
    });
    const leave = button('ghost sm danger', 'Leave', 'log-out', async () => {
      const yes = await RF.confirmBox('Leave this chat?', 'You stop seeing it. The others keep the conversation.', 'Leave chat', 'log-out');
      if (!yes) return;
      const res = await change('POST', `${base}/thread/${thread.id}/leave`);
      if (D.chatResult(res?.json) !== 0) return toast(chatFail(res), 'circle-alert');
      memo.delete('threads');
      loaders.chats(true);
    });
    const normalBar = [star, rename, leave];
    const bar = el('div', 'btn-row', ...normalBar);

    const input = el('input', 'input');
    input.type = 'text';
    input.placeholder = 'Write a message';
    input.maxLength = 500;
    input.autocomplete = 'off';
    const sendButton = el('button', 'btn primary', 'Send');
    sendButton.type = 'submit';
    const form = el('form', 'chat-form', input, sendButton);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      sendButton.disabled = true;
      const res = await change('POST', `${base}/thread/${thread.id}`, { form: { messageContents: D.chatEnvelope(text), messageCount: '50' } });
      sendButton.disabled = false;
      if (D.chatResult(res?.json) !== 0) return toast(chatFail(res), 'circle-alert');
      input.value = '';
      memo.delete('threads');
      const fresh = D.chatThreadWithMessages(res.json?.chatThread);
      if (fresh) draw(fresh.messages);
      else draw((await loadThread(thread.id).catch(() => null))?.messages ?? []);
    });
    pane.replaceChildren(
      el('div', 'chat-head', heading, bar),
      el('p', 'muted chat-members', `Members: ${thread.members.map(nameOf).join(', ')}`),
      log,
      form,
    );
    void change('POST', `${base}/thread/${thread.id}/read`);
    // New messages show up on their own while the conversation is open.
    chatTimer = setInterval(async () => {
      if (current() !== 'chats' || !log.isConnected) return clearInterval(chatTimer);
      const fresh = await loadThread(thread.id).catch(() => null);
      if (fresh && (fresh.messages.at(-1)?.id ?? 0) !== lastId) draw(fresh.messages);
    }, 8000);
  }

  // A new group chat: pick friends, optionally name it and say hello.
  async function groupPanel(pane) {
    const friends = (await relations().catch(() => [])).filter((r) => r.type === 3);
    const names = await fetchAccounts(friends.map((f) => f.id));
    if (!friends.length) return pane.replaceChildren(note('You have no friends to chat with yet. Add some from the People tab.'));
    const picks = new Map();
    const boxes = friends.map((f) => {
      const box = el('input', 'switch');
      box.type = 'checkbox';
      picks.set(f.id, box);
      return el('label', 'row-inline', box, el('span', '', names.get(f.id)?.displayName ?? `Player ${f.id}`));
    });
    const name = el('input', 'input');
    name.type = 'text';
    name.placeholder = 'Group name (optional)';
    name.maxLength = 128;
    const hello = el('input', 'input');
    hello.type = 'text';
    hello.placeholder = 'First message (optional)';
    hello.maxLength = 500;
    const create = button('primary', 'Start chat', 'message-circle', async () => {
      const ids = [...picks].filter(([, box]) => box.checked).map(([id]) => id);
      if (!ids.length) return toast('Pick at least one friend.', 'circle-alert');
      if (ids.length > 49) return toast('A chat can have at most 50 people.', 'circle-alert');
      create.disabled = true;
      const base = await svc('chat');
      const res = await change('POST', `${base}/thread`, { form: { ids: ids.map(String), messageContents: hello.value.trim() ? D.chatEnvelope(hello.value.trim()) : '' } });
      const thread = D.chatThread(res?.json?.chatThread);
      create.disabled = false;
      if (!thread) return toast(chatFail(res), 'circle-alert');
      if (name.value.trim() && thread.members.length > 2) await change('POST', `${base}/thread/${thread.id}/rename`, { form: { name: name.value.trim() } });
      memo.delete('threads');
      wantedThread = thread.id;
      loaders.chats(true);
    });
    pane.replaceChildren(el('h2', 'chat-title', 'New chat'), el('div', 'chat-picks', ...boxes), name, hello, el('div', 'btn-row', create));
  }

  register('chats', async (force) => {
    const out = [head('Chats', 'Messages with your friends and groups.')];
    if (!account) return [...out, signInNote('Sign in to read your messages.')];
    let threads;
    try {
      threads = await loadThreads(force);
    } catch (error) {
      const auth = error.status === 401 || error.status === 403;
      return [
        ...out,
        note(
          auth
            ? 'The chat service did not accept this sign-in. Sign out, sign in again (the launcher asks for chat access), and retry.'
            : `The chat service did not answer (${error.message}). Details are in recflare-api.log.`,
          button('outline', 'Try again', 'refresh-cw', () => loaders.chats(true)),
        ),
      ];
    }
    const names = await fetchAccounts(threads.flatMap((t) => [...t.members, ...(t.latest ? [t.latest.from] : [])]).filter((id) => id > 0 && id !== account.accountId));
    const pane = el('section', 'chat-pane', el('p', 'empty', threads.length ? 'Choose a conversation.' : 'No conversations yet. Start one from a friend or a profile.'));
    const list = el('ul', 'chat-list');
    const items = new Map();
    const choose = (t) => {
      list.querySelectorAll('.chat-thread').forEach((n) => n.classList.remove('on'));
      items.get(t.id)?.classList.add('on');
      void openThread(t, pane);
    };
    for (const t of threads) {
      const unread = t.latest && t.latest.id > t.lastRead && t.latest.from !== account.accountId;
      const preview = t.latest ? (t.latest.system ? D.mentions(t.latest.text, (id) => names.get(id)?.username) : t.latest.text) : '';
      const item = activate(
        el('li', `chat-thread${unread ? ' unread' : ''}`, el('span', 'person-name', `${t.favorite ? '★ ' : ''}${threadTitle(t, names)}`), el('span', 'person-sub', preview)),
        () => choose(t),
      );
      items.set(t.id, item);
      list.append(item);
    }
    const side = el(
      'aside',
      'chat-side',
      el('div', 'btn-row', button('primary sm', 'New chat', 'plus', () => void groupPanel(pane)), button('ghost sm', 'Refresh', 'refresh-cw', () => loaders.chats(true))),
      list,
    );
    if (wantedThread !== null) {
      const wanted = threads.find((t) => t.id === wantedThread);
      wantedThread = null;
      if (wanted) queueMicrotask(() => choose(wanted));
    }
    return [...out, el('div', 'chat', side, pane)];
  });

  // A player's page: header, their rooms, their photos. Used for "Your profile" and for others.
  async function personPage(who, self, force) {
    const out = [];
    let acc = self ? { id: account.accountId, username: account.username, displayName: account.displayName, profileImage: account.profileImage } : await findAccount(who);
    if (!acc) {
      return [
        backBar(),
        note(`Couldn't find ${who.username ? `@${who.username}` : 'that player'}. Check the spelling, or the player lookup may not be available yet.`),
      ];
    }
    if (!self) out.push(backBar());
    else out.push(head('Your profile', 'Your account, rooms and photos.'));
    const actions = [];
    if (self) actions.push(button('ghost', 'Sign out', 'log-out', () => $('sign-out')?.click()));
    else if (account) {
      const rel = D.relationOf(await relations(force).catch(() => []), acc.id);
      actions.push(button('primary', 'Message', 'message-circle', () => openChatWith([acc.id])));
      if (rel.type === 3) actions.push(button('outline', 'Remove friend', 'x', () => friendCall('/v2/removefriend', acc.id, 'Friend removed.')));
      else if (rel.type === 2) actions.push(button('outline', 'Accept friend request', 'check', () => friendCall('/v2/acceptfriendrequest', acc.id, 'Friend added.')));
      else if (rel.type === 1) actions.push(button('outline', 'Cancel friend request', 'x', () => friendCall('/v2/removefriend', acc.id, 'Request cancelled.')));
      else actions.push(button('outline', 'Add friend', 'plus', () => friendCall('/v2/sendfriendrequest', acc.id, 'Friend request sent.')));
      actions.push(button('ghost', rel.favorited ? 'Unfavorite player' : 'Favorite player', 'star', () => friendCall(rel.favorited ? '/v1/unfavorite' : '/v1/favorite', acc.id)));
    }
    out.push(
      el(
        'div',
        'panel profile-card',
        avatar(acc.displayName, acc.profileImage, 'avatar big'),
        el('div', 'profile-text', el('h2', '', acc.displayName), el('p', 'muted', acc.username ? `@${acc.username}` : '')),
        ...(actions.length ? [el('div', 'btn-row', ...actions)] : []),
      ),
    );
    const [rooms, photos, showcase] = await Promise.all([
      cached(`rooms-by:${self ? 'me' : acc.id}`, () => (self ? fetchMyRooms() : fetchRoomsBy(acc.id)), force).catch(() => undefined),
      cached(`photos-of:${acc.id}`, () => fetchPlayerPhotos(acc.id), force).catch(() => undefined),
      cached(`showcase:${acc.id}`, () => fetchShowcase(acc.id), force).catch(() => []),
    ]);
    if (showcase?.length) out.push(block('Showcase', await roomList(showcase.slice(0, 8))));
    out.push(
      block(
        self ? 'Your rooms' : 'Rooms',
        rooms?.length ? await roomList(rooms.slice(0, 12)) : el('p', 'empty', rooms === undefined || rooms === null ? "Couldn't load rooms right now." : 'No rooms yet.'),
      ),
    );
    out.push(
      block(
        self ? 'Your portfolio' : 'Portfolio',
        ...(self ? [uploadControl()] : []),
        photos?.length
          ? photoGrid(photos.slice(0, 12).map((p) => ({ ...p, username: acc.username, own: self })))
          : el('p', 'empty', photos === undefined ? "Couldn't load photos right now." : 'No photos yet.'),
      ),
    );
    return out;
  }
  register('profile', async (force) => {
    if (!account) return [head('Your profile', 'Your account, rooms and photos.'), signInNote('Sign in to see your profile.')];
    return personPage(null, true, force);
  });
  register('person', (force) => personPage(target.person ?? {}, false, force));

  // Photos
  register('photos', async (force) => {
    const out = [head('Photos', 'Fresh from the community.')];
    if (account) {
      const mine = await cached(`photos-of:${account.accountId}`, () => fetchPlayerPhotos(account.accountId), force).catch(() => []);
      out.push(
        block(
          'Your photos',
          uploadControl(),
          mine.length ? photoGrid(mine.slice(0, 24).map((p) => ({ ...p, username: account.username, own: true }))) : el('p', 'empty', 'No photos yet.'),
        ),
      );
    }
    const photos = await cached('photos', fetchPhotos, force);
    out.push(block('Community photos', photos.length ? photoGrid(photos) : el('p', 'empty', 'No photos to show yet.')));
    return out;
  });

  // Rooms: your rooms first, then every room
  register('rooms', async (force) => {
    const out = [head('Rooms', 'Your rooms first, then everything on RecFlare.')];
    const paged = await pagedRooms(force);
    if (!account) {
      out.push(block('Your rooms', signInNote('Sign in to see the rooms you made.')));
    } else {
      let mine;
      try {
        mine = await cached(`rooms-by:me`, fetchMyRooms, force);
      } catch {
        mine = undefined;
      }
      if (mine) {
        out.push(block('Your rooms', mine.length ? await roomList(mine) : el('p', 'empty', "You haven't made any rooms yet.")));
      } else {
        // The "created by me" list is not available: show the ones of yours that are popular.
        const yours = paged.rooms().filter((r) => r.creatorId === account.accountId);
        out.push(
          block(
            'Your rooms',
            ...(yours.length ? [await roomList(yours)] : []),
            note("Your full room list couldn't be loaded, so only your rooms from the popular list are shown here."),
          ),
        );
      }
    }
    out.push(block('All rooms', ...paged.nodes));
    return out;
  });

  // Popular rooms
  register('popular', async (force) => {
    const paged = await pagedRooms(force);
    return [head('Popular rooms', 'What everyone is playing right now.'), ...paged.nodes];
  });

  // Create
  register('create', async () => [
    head('Create', 'Build rooms and share them with everyone.'),
    el(
      'div',
      'create-grid',
      el(
        'div',
        'panel',
        el('h2', '', 'Rec Room Studio'),
        el('p', 'muted', account?.studio ? 'Build rooms with the full toolset in Unity.' : 'Studio is for accounts with Studio access.'),
        ...(account?.studio ? [el('div', 'btn-row', button('primary', 'Open Studio', 'box', () => show('studio')))] : []),
      ),
      el(
        'div',
        'panel',
        el('h2', '', 'Your rooms'),
        el('p', 'muted', 'See the rooms you have made.'),
        el('div', 'btn-row', button('outline', 'View your rooms', 'door-open', () => show('rooms'))),
      ),
    ),
  ]);

  // Room page
  register('room', async (force) => {
    const t = target.room;
    const detail = await cached(`room:${t.id}`, () => fetchRoom(t.id).catch(() => null), force);
    const room = detail ?? { id: t.id, name: t.name ?? `Room ${t.id}`, description: '', creatorId: null, image: null, visits: 0, visitors: 0, cheers: 0, favorites: 0, tags: [] };
    const names = await fetchAccounts([room.creatorId]);
    const by = names.get(room.creatorId);
    const art = el('div', 'room-hero');
    if (room.image) {
      const img = el('img', 'room-hero-img');
      img.alt = '';
      img.src = D.imageUrl(room.image, 1280);
      img.onerror = () => img.remove();
      art.append(img);
    } else art.style.setProperty('--hue', String((room.id * 37) % 360));
    art.append(el('span', 'slide-shade'), el('h1', 'room-hero-name', `^${room.name}`));
    const stats = el(
      'div',
      'stat-row',
      ...[
        ['footprints', D.compact(room.visits), 'visits'],
        ['heart', D.compact(room.cheers), 'cheers'],
        ['star', D.compact(room.favorites), 'favorites'],
      ].map(([i, n, label]) => el('div', 'stat', icon(i), el('b', '', n), el('span', '', label))),
    );
    const counts = { cheers: room.cheers, favorites: room.favorites };
    const numbers = stats.querySelectorAll('.stat b');
    const out = [backBar(), art, stats];
    if (account) {
      const mineNow = await fetchInteraction(room.id).catch(() => null);
      if (mineNow) {
        const toggle = (label, onIcon, key, countKey, path) => {
          let on = mineNow[key];
          const b = button(on ? 'primary' : 'outline', on ? label.on : label.off, onIcon, async () => {
            b.disabled = true;
            const res = await change(on ? 'DELETE' : 'PUT', `${await svc('rooms')}/rooms/${encodeURIComponent(room.id)}/interactionby/me/${path}`);
            b.disabled = false;
            if (!res?.ok) return toast(`That didn't work (HTTP ${res?.status ?? 0}).`, 'circle-alert');
            on = !on;
            counts[countKey] += on ? 1 : -1;
            numbers[countKey === 'cheers' ? 1 : 2].textContent = D.compact(counts[countKey]);
            b.lastChild.textContent = on ? label.on : label.off;
            b.className = `btn ${on ? 'primary' : 'outline'}`;
            memo.delete(`room:${room.id}`);
          });
          return b;
        };
        out.push(
          el(
            'div',
            'btn-row',
            toggle({ on: 'Liked', off: 'Like' }, 'heart', 'cheered', 'cheers', 'cheer'),
            toggle({ on: 'Favorited', off: 'Favorite' }, 'star', 'favorited', 'favorites', 'favorite'),
          ),
        );
      }
    }
    if (by) out.push(el('ul', 'people', personCard({ name: by.displayName, sub: `@${by.username} · creator`, id: room.creatorId, username: by.username, image: by.profileImage })));
    if (room.description) out.push(block('About', el('p', 'room-desc', room.description)));
    if (room.tags.length) out.push(el('div', 'tag-row', ...room.tags.map((tag) => el('span', 'tag', tag))));
    if (!detail) out.push(note("The room's full page couldn't be loaded, so only the basics are shown."));
    out.push(
      el(
        'div',
        'btn-row',
        button('primary', 'Play Rec Room', 'play', () => {
          show('play');
          $('play')?.click();
        }),
      ),
    );
    return out;
  });

  // ---- RecFlare / Studio mode toggle -------------------------------------------------------
  const FLARE_VIEWS = new Set(['play', 'people', 'chats', 'profile', 'photos', 'rooms', 'popular', 'create', 'room', 'person']);
  let lastFlare = 'play';
  const toggle = $('mode-toggle');
  function setMode(mode) {
    document.body.dataset.mode = mode;
    toggle.setAttribute('aria-pressed', String(mode === 'studio'));
  }
  toggle.addEventListener('click', () => show(document.body.dataset.mode === 'studio' ? lastFlare : 'studio'));
  document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => show(b.dataset.goto)));
  document.addEventListener('rf:view', (event) => {
    const view = event.detail;
    if (view === 'studio') setMode('studio');
    else if (FLARE_VIEWS.has(view)) {
      setMode('flare');
      if (view !== 'room' && view !== 'person') {
        lastFlare = view;
        stack.length = 0;
      }
    }
    if (view !== 'chats') clearInterval(chatTimer);
    loaders[view]?.();
  });
  document.addEventListener('rf:account', (event) => {
    const before = account?.accountId ?? null;
    account = event.detail ?? null;
    toggle.hidden = account?.studio !== true;
    if ((account?.accountId ?? null) !== before) {
      for (const key of [...memo.keys()]) if (key.includes(':me') || key.startsWith('rooms-by:') || key.startsWith('photos-of:') || key === 'relations' || key === 'threads') memo.delete(key);
      const view = current();
      if (loaders[view]) loaders[view](true);
    }
  });
  setMode('flare');
})();
