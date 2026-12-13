'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/renderer/flare-data.js');

test('hot rooms are read from the rooms API shape the launcher already uses', () => {
  const rooms = D.roomsFromHot({
    Results: [
      { RoomId: 7, Name: 'Cafe', CreatorAccountId: 3, Stats: { VisitCount: 1200, CheerCount: 45 }, ImageName: 'a/b.png' },
      { RoomId: 8, Name: 'NoStats', CreatorAccountId: 0 },
      { Name: 'no id' },
      null,
    ],
  });
  assert.equal(rooms.length, 2);
  assert.deepEqual(rooms[0], { id: 7, name: 'Cafe', creatorId: 3, visits: 1200, cheers: 45, image: 'a/b.png' });
  assert.equal(rooms[1].creatorId, null);
  assert.deepEqual(D.roomsFromHot(undefined), []);
});

test('photos, people and creators', () => {
  const photos = D.photosFromSlideshow({
    Images: [
      { ImageName: 'x.jpg', Username: 'Ann', RoomId: 1, RoomName: 'Cafe' },
      { ImageName: 'y.jpg', Username: 'ann' },
      { ImageName: 'z.jpg', Username: 'Bob' },
      { ImageName: '' },
    ],
  });
  assert.equal(photos.length, 3);
  assert.deepEqual(D.peopleFromPhotos(photos).map((p) => [p.username, p.photos]), [['Ann', 2], ['Bob', 1]]);
  const rooms = [{ creatorId: 5 }, { creatorId: 9 }, { creatorId: 5 }, { creatorId: null }];
  assert.deepEqual(D.creatorsFromRooms(rooms), [{ id: 5, rooms: 2 }, { id: 9, rooms: 1 }]);
  const map = D.accountMap([{ accountId: 5, username: 'zed', displayName: '', profileImage: 'p.png' }, { nope: 1 }]);
  assert.deepEqual(map.get(5), { username: 'zed', displayName: 'zed', profileImage: 'p.png' });
});

test('usernames, links and formatting', () => {
  assert.equal(D.cleanUsername(' @Cool_Name '), 'Cool_Name');
  assert.equal(D.cleanUsername('bad name'), null);
  assert.equal(D.cleanUsername('../x'), null);
  assert.equal(D.profileUrl('a b'), 'https://www.recflare.net/u/a%20b');
  assert.equal(D.roomUrl(4, '^Cafe Room'), 'https://www.recflare.net/rooms/Cafe%20Room');
  assert.equal(D.roomUrl(4, '123'), 'https://www.recflare.net/rooms/4');
  assert.equal(D.imageUrl('a/b c.png', 480), 'https://img.recflare.net/a/b%20c.png?width=480');
  assert.equal(D.compact(1500), '1.5K');
  assert.equal(D.initials('Ann Lee Smith'), 'AL');
  assert.deepEqual(D.filterRooms([{ name: 'Cafe' }, { name: 'Bar' }], 'caf'), [{ name: 'Cafe' }]);
});

test('room page, account search and player photos are read defensively', () => {
  const room = D.roomDetail({
    RoomId: 9, Name: 'Cafe', Description: 'Nice', CreatorAccountId: 4, ImageName: 'i.png',
    Stats: { VisitCount: 5, VisitorCount: 3, CheerCount: 2, FavoriteCount: 1 },
    Tags: [{ Tag: 'social' }, 'fun', { Tag: 'rec_hidden' }, null],
  });
  assert.deepEqual(room, { id: 9, name: 'Cafe', description: 'Nice', creatorId: 4, image: 'i.png', visits: 5, visitors: 3, cheers: 2, favorites: 1, tags: ['social', 'fun'] });
  assert.equal(D.roomDetail({ message: 'nope' }), null);
  assert.equal(D.roomDetail(null), null);
  assert.equal(D.roomDetail({ RoomId: 1 }).name, 'Room 1');
  assert.deepEqual(D.roomsFromAny([{ RoomId: 1, Name: 'a' }]).map((r) => r.id), [1]);
  assert.deepEqual(D.roomsFromAny({ Results: [{ RoomId: 2, Name: 'b' }] }).map((r) => r.id), [2]);
  assert.deepEqual(D.roomsFromAny({ error: 1 }), []);
  const list = D.accountList([{ accountId: 3, username: 'Zed', displayName: 'Z', profileImage: 'p' }, { x: 1 }]);
  assert.equal(list.length, 1);
  assert.equal(D.pickAccount(list, 'zed').id, 3);
  assert.equal(D.pickAccount(list, 'other'), null);
  assert.deepEqual(D.photosFromPlayer({ Images: [{ ImageName: 'a.jpg', RoomName: 'R', SavedImageId: 55, Description: 'sunset', CreatedAt: '2026-01-01' }, {}] }), [
    { name: 'a.jpg', id: 55, description: 'sunset', username: '', roomId: null, roomName: 'R', createdAt: '2026-01-01' },
  ]);
  assert.deepEqual(D.photosFromPlayer([{ ImageName: 'b.jpg' }]).map((p) => p.name), ['b.jpg']);
  assert.deepEqual(D.photosFromPlayer('x'), []);
});

test('picture formats are judged by their bytes', () => {
  assert.equal(D.imageFormat([0xff, 0xd8, 0xff, 0xe0]), 'jpeg');
  assert.equal(D.imageFormat([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), 'png');
  assert.equal(D.imageFormat([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), 'webp');
  assert.equal(D.imageFormat([0x47, 0x49, 0x46, 0x38]), 'gif');
  assert.equal(D.imageFormat([0x42, 0x4d, 0, 0]), 'bmp');
  assert.equal(D.imageFormat([1, 2, 3]), 'other');
  assert.equal(D.imageFormat(null), 'other');
});

test('chat threads and messages are read whichever way the service names things', () => {
  const threads = D.threadsFromAny({ Threads: [
    { Id: 'a1', Participants: [{ AccountId: 5 }, { accountId: 9 }], LastMessage: { Content: 'hi' }, UpdatedAt: '2026-01-02' },
    { id: 7, name: 'Crew', members: [3, 4], lastMessage: 'yo' },
    { nothing: true },
  ] });
  assert.equal(threads.length, 2);
  assert.deepEqual(threads[0], { id: 'a1', name: '', members: [5, 9], last: 'hi', updated: '2026-01-02' });
  assert.deepEqual(threads[1].members, [3, 4]);
  assert.equal(threads[1].last, 'yo');
  assert.deepEqual(D.threadsFromAny([{ ThreadId: 1 }]).map((t) => t.id), [1]);
  assert.deepEqual(D.threadsFromAny({ error: 'x' }), []);
  const messages = D.messagesFromAny([
    { Id: 2, SenderId: 9, Content: 'second', SentAt: '2026-01-02T10:00:00Z' },
    { Id: 1, AccountId: 5, text: 'first', createdAt: '2026-01-01T10:00:00Z' },
    { Id: 3, AccountId: 5, Content: '' },
  ]);
  assert.deepEqual(messages.map((m) => [m.text, m.from]), [['first', 5], ['second', 9]]);
  assert.deepEqual(D.messagesFromAny(null), []);
});
