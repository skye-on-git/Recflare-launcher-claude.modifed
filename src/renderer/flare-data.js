// Pure helpers for the RecFlare tabs: turn the game's API answers into plain lists.
// Loaded as a normal script in the launcher and with require() in the tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RFData = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const WEB = 'https://www.recflare.net';

  const compact = (n) =>
    new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n) || 0);

  const imageUrl = (name, width) =>
    `https://img.recflare.net/${String(name).split('/').map(encodeURIComponent).join('/')}${width ? `?width=${width}` : ''}`;

  const initials = (name) =>
    String(name ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();

  // rooms.recflare.net room list -> [{ id, name, creatorId, visits, cheers, image }]
  function roomsFromList(list) {
    return (Array.isArray(list) ? list : [])
      .filter((x) => x && typeof x.RoomId === 'number' && typeof x.Name === 'string')
      .map((x) => ({
        id: x.RoomId,
        name: x.Name,
        creatorId: typeof x.CreatorAccountId === 'number' && x.CreatorAccountId > 0 ? x.CreatorAccountId : null,
        visits: Number(x.Stats?.VisitCount) || 0,
        cheers: Number(x.Stats?.CheerCount) || 0,
        image: typeof x.ImageName === 'string' && x.ImageName ? x.ImageName : null,
      }));
  }
  const roomsFromHot = (body) => roomsFromList(body?.Results);

  // api.recflare.net/api/images/v1/slideshow -> [{ name, username, roomId, roomName }]
  function photosFromSlideshow(body) {
    return (Array.isArray(body?.Images) ? body.Images : [])
      .filter((i) => i && typeof i.ImageName === 'string' && i.ImageName)
      .map((i) => ({
        name: i.ImageName,
        username: typeof i.Username === 'string' ? i.Username : '',
        roomId: i.RoomId ?? null,
        roomName: typeof i.RoomName === 'string' ? i.RoomName : '',
      }));
  }

  // Photographers, most photos first.
  function peopleFromPhotos(photos) {
    const seen = new Map();
    for (const p of photos) {
      if (!p.username) continue;
      const key = p.username.toLowerCase();
      const entry = seen.get(key) ?? { username: p.username, photos: 0 };
      entry.photos += 1;
      seen.set(key, entry);
    }
    return [...seen.values()].sort((a, b) => b.photos - a.photos || a.username.localeCompare(b.username));
  }

  // accounts.recflare.net/account/bulk -> Map(accountId -> { username, displayName, profileImage })
  function accountMap(list) {
    const map = new Map();
    for (const a of Array.isArray(list) ? list : [])
      if (a && typeof a.accountId === 'number')
        map.set(a.accountId, {
          username: a.username ?? '',
          displayName: a.displayName || a.username || 'Player',
          profileImage: a.profileImage || null,
        });
    return map;
  }

  // Creators ranked by how many of the given rooms they made.
  function creatorsFromRooms(rooms) {
    const counts = new Map();
    for (const r of rooms) if (r.creatorId) counts.set(r.creatorId, (counts.get(r.creatorId) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([id, rooms_]) => ({ id, rooms: rooms_ }));
  }

  // Usernames are letters, numbers and . _ - ; a leading @ is allowed when typing.
  function cleanUsername(text) {
    const name = String(text ?? '').trim().replace(/^@/, '');
    return /^[A-Za-z0-9_.-]{1,40}$/.test(name) ? name : null;
  }

  const profileUrl = (username) => `${WEB}/u/${encodeURIComponent(username)}`;
  const roomUrl = (id, name) => {
    const bare = String(name ?? '').replace(/^\^/, '').trim();
    if (bare && !/^\d+$/.test(bare) && !/[/?#]/.test(bare)) return `${WEB}/rooms/${encodeURIComponent(bare)}`;
    return `${WEB}/rooms/${id ?? ''}`;
  };

  const filterRooms = (rooms, query) => {
    const q = String(query ?? '').trim().toLowerCase();
    return q ? rooms.filter((r) => r.name.toLowerCase().includes(q)) : rooms;
  };


  // A room list answer: either a bare array or { Results: [...] }.
  const roomsFromAny = (body) => roomsFromList(Array.isArray(body) ? body : body?.Results);

  // rooms.recflare.net/rooms/{id} -> everything the room page shows. Unknown fields stay empty.
  function roomDetail(body) {
    if (!body || typeof body !== 'object' || typeof body.RoomId !== 'number') return null;
    const tags = (Array.isArray(body.Tags) ? body.Tags : [])
      .map((t) => (typeof t === 'string' ? t : t?.Tag))
      .filter((t) => typeof t === 'string' && t && !t.startsWith('rec_'))
      .slice(0, 12);
    return {
      id: body.RoomId,
      name: typeof body.Name === 'string' ? body.Name : `Room ${body.RoomId}`,
      description: typeof body.Description === 'string' ? body.Description : '',
      creatorId: typeof body.CreatorAccountId === 'number' && body.CreatorAccountId > 0 ? body.CreatorAccountId : null,
      image: typeof body.ImageName === 'string' && body.ImageName ? body.ImageName : null,
      visits: Number(body.Stats?.VisitCount) || 0,
      visitors: Number(body.Stats?.VisitorCount) || 0,
      cheers: Number(body.Stats?.CheerCount) || 0,
      favorites: Number(body.Stats?.FavoriteCount) || 0,
      tags,
    };
  }

  // accounts.recflare.net/account/search -> [{ id, username, displayName, profileImage }]
  function accountList(body) {
    const list = Array.isArray(body) ? body : Array.isArray(body?.Results) ? body.Results : [];
    return list
      .filter((a) => a && typeof a.accountId === 'number')
      .map((a) => ({
        id: a.accountId,
        username: a.username ?? '',
        displayName: a.displayName || a.username || 'Player',
        profileImage: a.profileImage || null,
      }));
  }
  // Exact (case-insensitive) username match, else null.
  const pickAccount = (list, username) =>
    list.find((a) => a.username.toLowerCase() === String(username ?? '').toLowerCase()) ?? null;

  // images/v4/player/{id}: a bare list or an object holding one, newest first as served.
  function photosFromPlayer(body) {
    const list = Array.isArray(body) ? body : Array.isArray(body?.Images) ? body.Images : Array.isArray(body?.Results) ? body.Results : [];
    return list
      .filter((i) => i && typeof i.ImageName === 'string' && i.ImageName)
      .slice(0, 60)
      .map((i) => ({
        name: i.ImageName,
        id: i.SavedImageId ?? i.Id ?? null,
        description: String(i.Description ?? i.description ?? ''),
        username: '',
        roomId: i.RoomId ?? null,
        roomName: typeof i.RoomName === 'string' ? i.RoomName : '',
        createdAt: String(i.CreatedAt ?? ''),
      }));
  }


  // What a picture really is, from its first bytes (never its file name).
  function imageFormat(bytes) {
    const b = bytes ?? [];
    const at = (i) => b[i] ?? -1;
    if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'jpeg';
    if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'png';
    if (at(0) === 0x52 && at(1) === 0x49 && at(8) === 0x57 && at(9) === 0x45) return 'webp';
    if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) return 'gif';
    if (at(0) === 0x42 && at(1) === 0x4d) return 'bmp';
    if ((at(0) === 0x49 && at(1) === 0x49 && at(2) === 0x2a) || (at(0) === 0x4d && at(1) === 0x4d && at(3) === 0x2a)) return 'tiff';
    return 'other';
  }

  // ---- chat: the service's answers are read defensively (names differ between versions) ----
  const pick = (o, keys) => {
    for (const k of keys) if (o?.[k] !== undefined && o[k] !== null) return o[k];
    return undefined;
  };
  const messageText = (m) => {
    if (m === undefined || m === null) return '';
    if (typeof m === 'string') return m;
    const v = pick(m, ['Content', 'content', 'Text', 'text', 'Data', 'data', 'Message', 'message', 'Body', 'body']);
    return typeof v === 'string' ? v : '';
  };
  const listOf = (body, keys) => {
    if (Array.isArray(body)) return body;
    for (const k of keys) if (Array.isArray(body?.[k])) return body[k];
    return [];
  };
  const accountIdOf = (p) =>
    typeof p === 'number' ? p : pick(p ?? {}, ['AccountId', 'accountId', 'PlayerId', 'playerId', 'UserId', 'userId', 'Id', 'id']);

  function threadsFromAny(body) {
    return listOf(body, ['Threads', 'threads', 'Results', 'results', 'Items', 'items'])
      .map((t) => ({
        id: pick(t ?? {}, ['Id', 'id', 'ThreadId', 'threadId']) ?? null,
        name: String(pick(t ?? {}, ['Name', 'name', 'Title', 'title']) ?? ''),
        members: listOf(t, ['Participants', 'participants', 'Members', 'members', 'AccountIds', 'accountIds', 'PlayerIds', 'playerIds'])
          .map(accountIdOf)
          .filter((id) => typeof id === 'number'),
        last: messageText(pick(t ?? {}, ['LastMessage', 'lastMessage', 'Latest', 'latest'])),
        updated: String(pick(t ?? {}, ['UpdatedAt', 'updatedAt', 'LastMessageAt', 'lastMessageAt', 'ModifiedAt']) ?? ''),
      }))
      .filter((t) => t.id !== null);
  }

  function messagesFromAny(body) {
    return listOf(body, ['Messages', 'messages', 'Results', 'results', 'Items', 'items'])
      .map((m) => ({
        id: pick(m ?? {}, ['Id', 'id', 'MessageId', 'messageId']) ?? null,
        from: accountIdOf({ AccountId: pick(m ?? {}, ['AccountId', 'accountId', 'SenderId', 'senderId', 'FromPlayerId', 'fromPlayerId', 'PlayerId', 'playerId']) }),
        text: messageText(m),
        at: String(pick(m ?? {}, ['SentAt', 'sentAt', 'CreatedAt', 'createdAt', 'SentTime', 'sentTime', 'Timestamp', 'timestamp']) ?? ''),
      }))
      .filter((m) => m.text)
      .sort((a, b) => (a.at && b.at ? a.at.localeCompare(b.at) : 0));
  }

  return {
    imageFormat, threadsFromAny, messagesFromAny,
    roomsFromAny, roomDetail, accountList, pickAccount, photosFromPlayer,
    WEB, compact, imageUrl, initials, roomsFromList, roomsFromHot, photosFromSlideshow, peopleFromPhotos,
    accountMap, creatorsFromRooms, cleanUsername, profileUrl, roomUrl, filterRooms,
  };
});
