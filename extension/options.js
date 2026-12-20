import { hostAccess, localPortal, portalOrigin, request, storageReady } from './portal.js';

const form = document.querySelector('form');
const portalInput = document.querySelector('#portal');
const keyInput = document.querySelector('#key');
const save = document.querySelector('[type="submit"]');
const disconnect = document.querySelector('#disconnect');
const status = document.querySelector('#status');
const fxInput = document.querySelector('#useFxTwitter');

function report(text, error = false) {
  status.dataset.error = error;
  status.textContent = text;
}

function setBusy(value) {
  for (const element of form.elements) element.disabled = value;
}

let savedPortal;
async function load() {
  await storageReady;
  const { portal, key, username, useFxTwitter } = await chrome.storage.local.get(['portal', 'key', 'username', 'useFxTwitter']);
  fxInput.checked = useFxTwitter !== false;
  savedPortal = key && portal;
  portalInput.value = portal || localPortal;
  keyInput.value = '';
  keyInput.placeholder = savedPortal ? 'Saved · paste a new key to replace' : 'Paste your personal key';
  disconnect.hidden = !savedPortal;
  if (savedPortal) report('Saved connection for ' + username + '.');
  setBusy(false);
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const portal = portalOrigin(portalInput.value);
    let key = keyInput.value.trim();
    if (!key && portal !== savedPortal) {
      keyInput.focus();
      throw new Error('Paste the extension key for this portal.');
    }
    setBusy(true);
    report('Testing connection…');
    if (!await chrome.permissions.request(hostAccess(portal))) {
      throw new Error('Allow access to your portal to connect.');
    }
    if (!key) {
      const saved = await chrome.storage.local.get(['portal', 'key']);
      if (saved.portal !== portal || !saved.key) throw new Error('Paste your extension key.');
      key = saved.key;
    }
    const result = await request({ portal, key }, '/api/extension');
    if (!result?.username) throw new Error('Unexpected response. Check your portal URL.');
    await chrome.storage.local.set({ portal, key, username: result.username });
    if (savedPortal && hostAccess(savedPortal).origins[0] !== hostAccess(portal).origins[0]) {
      await chrome.permissions.remove(hostAccess(savedPortal));
    }
    await load();
    report('Connected as ' + result.username + '. You can return to X.');
  } catch (error) {
    report(error.message, true);
  } finally {
    setBusy(false);
  }
});

disconnect.addEventListener('click', async () => {
  setBusy(true);
  try {
    await chrome.storage.local.remove(['portal', 'key', 'username']);
    await chrome.permissions.remove(hostAccess(savedPortal));
    await load();
    report('Disconnected on this browser.');
  } catch (error) {
    report(error.message, true);
  } finally {
    setBusy(false);
  }
});

load().catch(error => report(error.message, true));
fxInput.addEventListener('change', () => { const checked = fxInput.checked; chrome.storage.local.set({ useFxTwitter: checked }).catch(error => { fxInput.checked = !checked; report(error.message, true); }); });