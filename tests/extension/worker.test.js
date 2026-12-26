import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

let handleMessage;
let config;
let permitted;
const sender = { id: 'relay', url: 'https://x.com/home' };
globalThis.chrome = {
  storage: {
    local: {
      setAccessLevel: ({ accessLevel }) => assert.equal(accessLevel, 'TRUSTED_CONTEXTS'),
      get: async () => config,
    },
  },
  runtime: {
    id: sender.id,
    onMessage: { addListener: fn => { handleMessage = fn; } },
  },
  permissions: { contains: async () => permitted },
};
const { portalOrigin, hostAccess } = await import('../../extension/portal.js');
await import('../../extension/worker.js');

const send = message => new Promise(resolve => {
  assert.equal(handleMessage(message, sender, resolve), true);
});

test('extension injects on X only and ignores messages from unrelated senders', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../extension/manifest.json', import.meta.url)));
  assert.deepEqual(manifest.content_scripts.flatMap(s => s.matches), [
    'https://x.com/*', 'https://www.x.com/*', 'https://mobile.x.com/*',
  ]);
  assert.equal(handleMessage({}, { ...sender, id: 'another-extension' }, assert.fail), undefined);
  assert.equal(handleMessage({}, { ...sender, url: 'https://x.com.example.org/' }, assert.fail), undefined);
});

test('portal requests use an HTTPS origin or local development server', () => {
  assert.equal(portalOrigin('http://localhost:3912/'), 'http://localhost:3912');
  assert.equal(portalOrigin('http://127.0.0.1:4100'), 'http://127.0.0.1:4100');
  assert.equal(portalOrigin('https://relay.example.com/'), 'https://relay.example.com');
  assert.deepEqual(hostAccess('https://relay.example.com:4213'), { origins: ['https://relay.example.com/*'] });
  for (const bad of ['http://localhost.example.com', 'https://name@example.com', 'https://example.com/path', 'file:///']) {
    assert.throws(() => portalOrigin(bad));
  }
});

test('no requests are made without both an extension key and host permission', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', assert.fail);
  config = {};
  assert.equal((await send({ type: 'relay.capture' })).setup, true);
  config = { portal: 'http://localhost:3912', key: 'test-key' };
  permitted = false;
  assert.equal((await send({ type: 'relay.capture' })).setup, true);
  assert.equal(fetch.mock.callCount(), 0);
});

test('capture and undo use the portal API and return only the values needed on X', async t => {
  config = { portal: 'https://relay.example.com', key: 'test-key' };
  permitted = true;
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    requests.push([url, JSON.parse(options.body)]);
    if (requests.length === 1) return Response.json({ post: { id: 'test-1', state: 'queued' }, undoToken: 'undo' });
    return new Response(null, { status: 204 });
  });
  const post = { url: 'https://x.com/person/status/1', text: 'Example' };
  const receipt = await send({ type: 'relay.capture', post });
  assert.deepEqual(receipt, { id: 'test-1', held: false, undoToken: 'undo' });
  assert.deepEqual(await send({ type: 'relay.undo', ...receipt }), {});
  assert.deepEqual(requests, [
    ['https://relay.example.com/api/posts', { ...post, url: 'https://fxtwitter.com/person/status/1' }],
    ['https://relay.example.com/api/posts/test-1/undo', { undoToken: 'undo' }],
  ]);
});
test('FXTwitter preference defaults on and preserves the X link when disabled', async t => {
  permitted = true;
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return Response.json({ post: { id: 'test', state: 'queued' }, undoToken: 'undo' });
  });
  const post = { url: 'https://x.com/person/status/42?foo=bar', text: 'Example' };
  for (const [setting, expected] of [[undefined, 'https://fxtwitter.com/person/status/42?foo=bar'], [true, 'https://fxtwitter.com/person/status/42?foo=bar'], [false, post.url]]) {
    config = { portal: 'https://relay.example.com', key: 'test-key', useFxTwitter: setting };
    await send({ type: 'relay.capture', post });
    assert.deepEqual(bodies.at(-1), { ...post, url: expected });
  }
  assert.equal(post.url, 'https://x.com/person/status/42?foo=bar');
});

test('checkmarks match locally, share reads across rows, and follow the configured account', async t => {
  config = { portal: 'https://relay.example.com', key: 'one' };
  permitted = true;
  const item = { id: 'post-1', statusId: '1900000000000000001', removable: true };
  const unseen = { id: 'post-2', statusId: '2', removable: false };
  const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, config.portal + '/api/extension/saved');
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    assert.equal(options.credentials, 'omit');
    return Response.json({ posts: options.headers.Authorization === 'Bearer one'
      ? [{ ...item, text: 'not needed on X' }, unseen] : [] });
  });
  const lookup = { type: 'relay.saved', statusIds: [item.statusId, '3'] };
  const [first, second] = await Promise.all([send(lookup), send({ ...lookup, statusIds: ['2'] })]);
  assert.deepEqual(first, { posts: [item] });
  assert.deepEqual(second, { posts: [unseen] });
  assert.equal(calls.mock.callCount(), 1);
  await send({ ...lookup, force: true });
  config.key = 'two';
  assert.deepEqual(await send(lookup), { posts: [] });
  assert.equal(calls.mock.callCount(), 3);
  permitted = false;
  assert.equal((await send(lookup)).setup, true);
});

test('removing uses the exact saved pair, invalidates stale markers and never toggles on failure', async t => {
  config = { portal: 'https://relay.example.com', key: 'remove-test' };
  permitted = true;
  const item = { id: 'post-3', statusId: '42', removable: true };
  const lookup = { type: 'relay.saved', statusIds: ['42'] };
  const remove = { type: 'relay.remove', ...item, targets: ['ignored'] };
  let saved = true, changed = false;
  const calls = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'GET') return Response.json({ posts: saved ? [item] : [] });
    assert.equal(url, config.portal + '/api/extension/remove');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer remove-test');
    assert.deepEqual(JSON.parse(options.body), { id: item.id, statusId: item.statusId });
    if (changed) return Response.json({ error: 'Review the post.' }, { status: 409 });
    saved = false;
    return Response.json({});
  });
  for (const message of [{ ...remove, id: '../bad' }, { ...remove, statusId: 42 }, { ...lookup, statusIds: ['x'] }]) {
    assert.ok((await send(message)).error);
  }
  assert.equal(calls.mock.callCount(), 0);
  assert.deepEqual(await send(lookup), { posts: [item] });
  assert.deepEqual(await send(remove), {});
  assert.deepEqual(await send(lookup), { posts: [] });
  changed = true;
  assert.equal((await send(remove)).error, 'Review the post.');
  assert.equal(calls.mock.callCount(), 4);
});

test('a forced check after deleting in Relay supersedes even an in-flight snapshot', async t => {
  config = { portal: 'https://relay.example.com', key: 'force-race' };
  permitted = true;
  const item = { id:'old', statusId:'19', removable:true };
  const lookup = { type:'relay.saved', statusIds:['19'] };
  const started = Promise.withResolvers(), stale = Promise.withResolvers();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (calls++ === 0) {
      started.resolve();
      await stale.promise;
      return Response.json({ posts:[item] });
    }
    return Response.json({ posts:[] });
  });
  const before = send(lookup);
  await started.promise;
  const after = send({ ...lookup, force:true });
  await new Promise(resolve=>setImmediate(resolve));
  stale.resolve();
  await before;
  assert.deepEqual(await after, { posts:[] });
  assert.deepEqual(await send(lookup), { posts:[] });
  assert.equal(calls, 2);
});

test('a capture conflict checks current markers without replaying a write or issuing Undo', async t => {
  config = { portal: 'https://relay.example.com', key:'conflict' };
  permitted = true;
  const existing = { id:'new', statusId:'19', removable:true };
  let posts = [existing];
  const methods = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    methods.push(options.method);
    if (options.method === 'POST') return Response.json({ error:'Already in Relay.' }, { status:409 });
    assert.equal(url, config.portal + '/api/extension/saved');
    return Response.json({ posts });
  });
  const capture = { type:'relay.capture', post:{ url:'https://x.com/maker/status/19' } };
  assert.deepEqual(await send(capture), { existing });
  posts = [];
  const changed = await send(capture);
  assert.match(changed.error, /try adding it again/);
  assert.deepEqual(methods, ['POST','GET','POST','GET']);
});
