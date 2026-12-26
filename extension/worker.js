import { hostAccess, request, storageReady } from './portal.js';

const validStatus = id => typeof id === 'string' && /^\d{1,22}$/.test(id);
const validId = id => typeof id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(id);

// A busy feed mounts many rows per second. Share the in-flight request and
// a short-lived index across tabs, never across keys or portal connections.
let index;
async function savedPosts(config, { statusIds, force }) {
  if (!Array.isArray(statusIds) || !statusIds.every(validStatus)) throw new Error('Invalid X post IDs.');
  // A read started before a portal deletion is stale even if still in flight.
  if (force || !index || index.portal !== config.portal || index.key !== config.key ||
      (index.loaded && Date.now() - index.loaded >= 15000)) {
    const entry = { portal: config.portal, key: config.key };
    index = entry;
    entry.promise = request(config, '/api/extension/saved').then(result => {
      if (!Array.isArray(result?.posts)) throw new Error('Unexpected response from Relay.');
      const items = new Map();
      for (const { id, statusId, removable } of result.posts) {
        if (validId(id) && validStatus(statusId)) items.set(statusId, { id, statusId, removable: removable === true });
      }
      entry.loaded = Date.now();
      return items;
    }).catch(error => {
      if (index === entry) index = null;
      throw error;
    });
  }
  const items = await index.promise;
  return { posts: statusIds.map(id => items.get(id)).filter(Boolean) };
}

async function mutate(config, path, body) {
  try {
    return await request(config, path, body);
  } finally {
    // Even an ambiguous network failure or a duplicate can change the answer.
    index = null;
  }
}

async function handle(message, previousCapture) {
  if (message.type === 'relay.options') {
    await chrome.runtime.openOptionsPage();
    return {};
  }
  await storageReady;
  const config = await chrome.storage.local.get(['portal', 'key', 'useFxTwitter']);
  if (!config.portal || !config.key || !await chrome.permissions.contains(hostAccess(config.portal))) {
    throw new Error('Connect Relay to your portal first.', { cause: 'setup' });
  }
  if (message.type === 'relay.saved') return savedPosts(config, message);
  if (message.type === 'relay.remove' && validId(message.id) && validStatus(message.statusId)) {
    const result = await mutate(config, '/api/extension/remove', { id: message.id, statusId: message.statusId });
    if (!result) throw new Error('Unexpected response from Relay.');
    return {};
  }
  if (message.type === 'relay.pair') {
    const { firstId, secondId } = message;
    if (!validId(firstId) || !validId(secondId) || firstId === secondId) throw new Error('Invalid post pair.');
    const result = await mutate(config, '/api/extension/pair', { firstId, secondId });
    if (!result) throw new Error('Unexpected response from Relay.');
    return {};
  }
  if (message.type === 'relay.capture') {
    // Preserve click order across tabs even if two requests would reach
    // the server in reverse order. Keep the connection from this click.
    if (previousCapture) await previousCapture;
    const post = config.useFxTwitter === false || typeof message.post?.url !== 'string' ? message.post : { ...message.post, url: message.post.url.replace(/^https:\/\/x\.com\//, 'https://fxtwitter.com/') };
    let result;
    try {
      result = await mutate(config, '/api/posts', post);
    } catch (error) {
      // A competing add or a portal edit can race the click. Only represent
      // an existing save if Relay still lists it for this account. Never
      // replay a write on network failures or manufacture an Undo receipt.
      const statusId = post?.url?.match(/\/status\/(\d{1,22})(?:[/?#]|$)/)?.[1];
      if (error.status !== 409 || !statusId) throw error;
      const { posts } = await savedPosts(config, { statusIds: [statusId], force: true });
      if (posts.length) return { existing: posts[0] };
      throw new Error('Check the shared pipeline in Relay. If the post was removed, try adding it again.');
    }
    if (!validId(result?.post?.id) || !result.undoToken) throw new Error('Unexpected response from Relay.');
    const receipt = { id: result.post.id, held: result.post.state === 'held', undoToken: result.undoToken };
    const previous = result.pairCandidate;
    if (!receipt.held && validId(previous?.id) && previous.id !== receipt.id && validStatus(previous.statusId)) {
      receipt.pairCandidate = { id: previous.id, statusId: previous.statusId };
    }
    return receipt;
  }
  if (message.type === 'relay.undo' && validId(message.id) && message.undoToken) {
    await mutate(config, `/api/posts/${message.id}/undo`, { undoToken: message.undoToken });
    return {};
  }
  throw new Error('Unknown Relay action.');
}

let captureTail;
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !/^https:\/\/(?:(?:www|mobile)\.)?x\.com\//.test(sender.url)) {
    return;
  }
  const result = handle(message, message.type === 'relay.capture' ? captureTail : undefined);
  if (message.type === 'relay.capture') {
    const settled = result.then(() => {}, () => {});
    captureTail = settled;
    settled.then(() => { if (captureTail === settled) captureTail = undefined; });
  }
  result.then(respond, error => respond({
    error: error.message,
    setup: error.cause === 'setup',
    unsupported: error.cause === 'unsupported',
  }));
  return true;
});
