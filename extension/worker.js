import { hostAccess, request, storageReady } from './portal.js';

async function handle(message) {
  if (message.type === 'relay.options') {
    await chrome.runtime.openOptionsPage();
    return {};
  }
  await storageReady;
  const config = await chrome.storage.local.get(['portal', 'key', 'useFxTwitter']);
  if (!config.portal || !config.key || !await chrome.permissions.contains(hostAccess(config.portal))) {
    throw new Error('Connect Relay to your portal first.', { cause: 'setup' });
  }
  if (message.type === 'relay.capture') {
    const post = config.useFxTwitter === false || typeof message.post?.url !== 'string' ? message.post : { ...message.post, url: message.post.url.replace(/^https:\/\/x\.com\//, 'https://fxtwitter.com/') };
    const result = await request(config, '/api/posts', post);
    if (!result?.post?.id || !result.undoToken) throw new Error('Unexpected response from Relay.');
    return { id: result.post.id, held: result.post.state === 'held', undoToken: result.undoToken };
  }
  if (message.type === 'relay.undo' && /^[a-z0-9_-]+$/i.test(message.id) && message.undoToken) {
    await request(config, `/api/posts/${message.id}/undo`, { undoToken: message.undoToken });
    return {};
  }
  throw new Error('Unknown Relay action.');
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !/^https:\/\/(?:(?:www|mobile)\.)?x\.com\//.test(sender.url)) {
    return;
  }
  handle(message).then(respond, error => respond({
    error: error.message,
    setup: error.cause === 'setup',
  }));
  return true;
});
