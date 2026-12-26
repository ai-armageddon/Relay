(() => {
  const tweet = 'article[data-testid="tweet"]';
  const avatars = '[data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container-"]';
  const pending = new Set();
  const buttons = new WeakMap();
  const statusIds = new WeakMap();
  const saved = new Map();
  const undoToasts = new Map();
  let pairing;
  let legacyServer = false;
  let revision = 0;
  let refreshTimer;
  const nativeActions = ['reply','retweet','unretweet','like','unlike','bookmark','removeBookmark','unbookmark']
    .map(id => '[data-testid="' + id + '"]').join(',');
  const share = '[data-testid="share"],[data-testid="shareButton"],[aria-label="Share" i],[aria-label="Share post" i]';

  // Quoted posts have their own name, text and images inside a clickable card.
  function own(article, selector) {
    return Array.from(article.querySelectorAll(selector)).find(element => {
      const parent = element.parentElement.closest(tweet + ', [role="link"]:not(a)');
      return parent === article;
    });
  }

  function visibleText(element) {
    if (!element) return '';
    const copy = element.cloneNode(true);
    copy.querySelectorAll('img').forEach(image => image.replaceWith(image.alt));
    copy.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
    return copy.textContent.trim();
  }

  function picture(src) {
    if (src?.startsWith('https://pbs.twimg.com/') && src.length <= 2048) return src;
  }

  function permalink(article) {
    const link = own(article, '[data-testid="User-Name"] a[href*="/status/"] time')?.closest('a')
      || own(article, 'a[href*="/status/"] time')?.closest('a')
      || own(article, 'a[href*="/status/"]');
    return link?.href.match(/^https:\/\/(?:(?:www|mobile)\.)?x\.com\/(\w{1,15}|i\/web)\/status\/(\d{1,22})(?:[/?#]|$)/);
  }

  function capture(article, match) {
    const [, user, id] = match;
    const name = own(article, '[data-testid="User-Name"] a');
    const handle = user === 'i' || user === 'i/web'
      ? name?.pathname.match(/^\/(\w{1,15})$/)?.[1] || ''
      : user;
    const avatar = own(article, avatars)?.querySelector('img');
    const image = own(article, '[data-testid="tweetPhoto"] img');
    const video = own(article, 'video[poster]');
    return {
      url: `https://x.com/${handle || user}/status/${id}`,
      handle,
      authorName: visibleText(name).slice(0, 120) || handle,
      text: visibleText(own(article, '[data-testid="tweetText"]')).slice(0, 26000),
      avatarUrl: picture(avatar?.src),
      imageUrl: picture(image?.src) || picture(video?.poster),
    };
  }

  function notify(text, action, onClick, duration = 5000) {
    let stack = document.querySelector('.relay-x-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'relay-x-stack';
      stack.setAttribute('aria-live', 'polite');
      document.body.append(stack);
    }
    const toast = document.createElement('div');
    toast.className = 'relay-x-toast';
    toast.textContent = text;
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action;
      button.addEventListener('click', event => {
        if (!event.isTrusted) return;
        toast.remove();
        onClick();
      });
      toast.append(button);
    }
    stack.append(toast);
    setTimeout(() => toast.remove(), duration);
    return toast;
  }

  async function send(message) {
    let result;
    try {
      result = await chrome.runtime.sendMessage(message);
      if (!result) throw new Error();
    } catch {
      notify('Could not reach the Relay extension. Reload X and try again.');
      return;
    }
    if (result.setup) {
      notify(result.error, 'Connect', () => send({ type: 'relay.options' }), 9000);
    } else if (result.error) {
      notify(result.error);
    } else {
      return result;
    }
  }

  function render(button) {
    const statusId = statusIds.get(button);
    const item = saved.get(statusId);
    const label = !item ? 'Add to pipeline' : item.removable ? 'Remove from pipeline' : 'In pipeline · Review in Relay';
    button.disabled = pending.has(statusId);
    if (button.getAttribute('aria-label') === label) return;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(!!item));
    button.querySelector('path').setAttribute('d', item ? 'M4 12.5 9.5 18 20 6.5' : 'M22 2 9 15M22 2l-7 20-6-7-7-6Z');
    if (tipOwner === button) showTip(button);
  }

  function mounted() {
    return Array.from(document.querySelectorAll('.relay-x-button')).filter(button => statusIds.has(button));
  }

  // Match only the mounted cards in the extension worker. No list of viewed
  // tweets is uploaded to the portal. Ignore snapshots overtaken by a click.
  async function refresh(force = false) {
    if (document.hidden || pending.size) return;
    const ids = [...new Set([...mounted().map(button => statusIds.get(button)).filter(Boolean), ...undoToasts.keys()])];
    if (pairing && !ids.includes(pairing.first.statusId)) ids.push(pairing.first.statusId);
    if (!ids.length) return;
    const version = ++revision;
    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: 'relay.saved', statusIds: ids, force });
    } catch { return; }
    if (version !== revision || (!result?.setup && !result?.unsupported && !Array.isArray(result?.posts))) return;
    legacyServer = !!result.unsupported;
    saved.clear();
    // Older servers accept saves and Undo, but cannot verify checkmarks.
    // A local marker would get stuck even after removal in the portal.
    if (legacyServer) {
      hidePair();
      mounted().forEach(render);
      return;
    }
    for (const item of result.posts || []) saved.set(item.statusId, item);
    for (const [id, toast] of undoToasts) {
      if (saved.get(id)?.id !== toast.id) toast.element.remove();
    }
    if (pairing && [pairing.first, pairing.second].some(({ id, statusId }) => {
      const item = saved.get(statusId);
      return !item?.removable || item.id !== id;
    })) hidePair();
    mounted().forEach(render);
  }

  function scheduleRefresh() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      refresh();
    }, 100);
  }

  async function change(statusId, message, button, keyboard) {
    if (pending.has(statusId)) return;
    hidePair();
    pending.add(statusId);
    const version = ++revision;
    mounted().forEach(render);
    try {
      // Portal changes may have overtaken this checkmark. Reconcile first.
      // A click to remove must never add a post or delete its replacement.
      if (message.type === 'relay.remove') {
        const snapshot = await send({ type: 'relay.saved', statusIds: [statusId], force: true });
        if (!Array.isArray(snapshot?.posts)) return;
        const current = snapshot.posts.find(item => item.statusId === statusId);
        if (current) saved.set(statusId, current);
        else saved.delete(statusId);
        if (current?.id !== message.id) {
          undoToasts.get(statusId)?.element.remove();
          undoToasts.delete(statusId);
          notify(current ? 'This post was saved again. Checkmark updated.' : 'No longer in Relay. Click the plane to add it again.');
          return;
        }
        if (!current.removable || !message.removable) return notify('Review this post in Relay before making changes.');
      }
      const result = await send(message);
      if (!result) return;
      if (message.type === 'relay.capture') {
        if (result.existing) {
          saved.set(statusId, result.existing);
          notify('Already in your pipeline. Checkmark updated.');
          return;
        }
        const { id, undoToken, held } = result;
        if (!legacyServer) saved.set(statusId, { id, removable: true });
        const confirmation = held ? 'Saved on hold' : 'Added to pipeline';
        const element = notify(legacyServer ? confirmation + '. Update the Relay server for pairing.' : confirmation, 'Undo', () => {
          if ((legacyServer ? undoToasts : saved).get(statusId)?.id === id) change(statusId, { type: 'relay.undo', id, undoToken });
        });
        undoToasts.set(statusId, { id, element });
        setTimeout(() => {
          if (undoToasts.get(statusId)?.id === id) undoToasts.delete(statusId);
        }, 5000);
        if (result.pairCandidate && version === revision && button.isConnected && statusIds.get(button) === statusId) {
          offerPair(button, statusId, id, result.pairCandidate, keyboard);
        }
      } else {
        saved.delete(statusId);
        undoToasts.get(statusId)?.element.remove();
        undoToasts.delete(statusId);
        notify('Removed from pipeline', null, null, 2000);
      }
    } finally {
      pending.delete(statusId);
      mounted().forEach(render);
      scheduleRefresh();
    }
  }

  function toggle(button, keyboard) {
    // X recycles articles. Never remove a post based on a stale row or URL.
    const article = button.closest(tweet);
    const match = article && permalink(article);
    if (!match) return notify('Could not find the link to this post.');
    const statusId = match[2];
    if (statusId !== statusIds.get(button)) return attach(article);
    const item = saved.get(statusId);
    if (!item) return change(statusId, { type: 'relay.capture', post: capture(article, match) }, button, keyboard);
    change(statusId, { type: 'relay.remove', statusId, id: item.id, removable: item.removable });
  }

  document.addEventListener('visibilitychange', () => refresh(true));
  window.addEventListener('focus', () => refresh(true));
  setInterval(() => refresh(), 20000);

  function actionRow(article) {
    // Share is often unlabeled by test ID and its accessible name is localized.
    // Use the post's own native actions, never a media carousel or quoted post.
    const first = own(article, nativeActions) || own(article, share);
    if (!first) return null;
    const group = first.closest('[role="group"], [role="toolbar"]');
    if (group && group !== article && article.contains(group)) return group;
    // Some layouts omit the group role. Confine the fallback to the first
    // horizontal container joining native controls, not the entire post.
    for (let p = first.parentElement; p && p !== article; p = p.parentElement) {
      if (p.querySelectorAll(nativeActions + ',' + share).length < 2) continue;
      const style = getComputedStyle(p);
      if (style.display.endsWith('flex') && style.flexDirection === 'row') return p;
    }
    return null;
  }

  // Place overlays outside the row so X's clipped containers cannot hide them.
  function place(button, element, bottom = innerHeight) {
    const rect = button.getBoundingClientRect();
    const x = Math.max(6, Math.min(rect.right, innerWidth - 6) - element.offsetWidth);
    const above = rect.top - element.offsetHeight - 6;
    const y = above >= 6 ? above : rect.bottom + 6;
    element.style.left = x + 'px';
    element.style.top = Math.max(6, Math.min(y, bottom - element.offsetHeight - 6)) + 'px';
  }

  function hidePair() {
    if (!pairing) return;
    const { panel, button, timer } = pairing;
    pairing = null;
    clearTimeout(timer);
    if (panel.querySelector(':focus-visible') && button.isConnected) button.focus({ preventScroll: true });
    panel.remove();
  }

  // Both captures already succeeded. Only an explicit choice links them.
  function offerPair(button, statusId, id, previous, keyboard) {
    const panel = document.createElement('div');
    panel.className = 'relay-x-pair';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'relay-x-pair-title');
    panel.setAttribute('aria-describedby', 'relay-x-pair-description');
    panel.addEventListener('keydown', event => {
      if (['Enter',' '].includes(event.key)) {
        event.stopPropagation();
        if (event.repeat) event.preventDefault();
      }
    });
    const title = document.createElement('strong');
    title.id = 'relay-x-pair-title';
    const link = document.createElement('a');
    link.href = 'https://x.com/i/web/status/' + previous.statusId;
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = 'previous post';
    title.append('Pair with ', link, '?');
    const description = document.createElement('div');
    description.id = 'relay-x-pair-description';
    description.textContent = 'Send both back-to-back.';
    const separate = document.createElement('button');
    separate.type = 'button';
    separate.textContent = 'Keep separate';
    separate.addEventListener('click', hidePair);
    const pair = document.createElement('button');
    pair.type = 'button';
    pair.textContent = 'Pair posts';
    pair.addEventListener('click', async event => {
      if (!event.isTrusted || pairing?.panel !== panel) return;
      hidePair();
      const result = await send({ type: 'relay.pair', firstId: previous.id, secondId: id });
      if (result) notify('Posts paired', null, null, 2000);
      scheduleRefresh();
    });
    panel.append(title, description, separate, pair);
    document.body.append(panel);
    place(button, panel, document.querySelector('.relay-x-stack').getBoundingClientRect().top);
    pairing = { panel, button, first: previous, second: { statusId, id }, timer: setTimeout(hidePair, 9000) };
    if (keyboard && [button, document.body].includes(document.activeElement)) pair.focus({ preventScroll: true });
  }
  document.addEventListener('pointerdown', event => {
    if (pairing && !pairing.panel.contains(event.target)) hidePair();
  }, true);
  document.addEventListener('keydown', event => {
    if (pairing && event.key === 'Escape') {
      event.stopPropagation();
      hidePair();
    }
  }, true);

  let tip;
  let tipOwner;
  function hideTip() {
    tip?.remove();
    tip = tipOwner = null;
  }
  function showTip(button) {
    hideTip();
    tipOwner = button;
    tip = document.createElement('div');
    tip.className = 'relay-x-tooltip';
    tip.setAttribute('aria-hidden', 'true'); // The button already has this name.
    tip.textContent = button.getAttribute('aria-label');
    document.body.append(tip);
    place(button, tip);
  }
  function repositionOverlays() {
    hideTip();
    if (!pairing) return;
    const { button, panel } = pairing;
    const rect = button.getBoundingClientRect();
    if (rect.bottom <= 0 || rect.top >= innerHeight) return hidePair();
    place(button, panel, document.querySelector('.relay-x-stack')?.getBoundingClientRect().top);
  }
  window.addEventListener('scroll', repositionOverlays, {capture:true, passive:true});
  window.addEventListener('resize', repositionOverlays);

  function makeButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'relay-x-button';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    svg.append(path);
    button.append(svg);
    button.addEventListener('pointerenter', () => showTip(button));
    button.addEventListener('pointerleave', () => {
      if (tipOwner === button && !button.matches(':focus-visible')) hideTip();
    });
    button.addEventListener('focus', () => showTip(button));
    button.addEventListener('blur', () => { if (tipOwner === button) hideTip(); });
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      hideTip();
      if (event.isTrusted) toggle(button, event.detail === 0);
    });
    button.addEventListener('keydown', event => {
      if (event.key === 'Escape') hideTip();
      if (['Enter',' '].includes(event.key)) event.stopPropagation();
    });
    return button;
  }

  function attach(article) {
    if (!article.isConnected || article.parentElement.closest(tweet)) return;
    const row = actionRow(article);
    let button = buttons.get(article);
    // Cloned cards can contain copies without event handlers, or X may have
    // replaced just the action row while keeping the article in the feed.
    for (const stale of article.querySelectorAll('.relay-x-button')) {
      if (stale !== button) stale.remove();
    }
    const previous = button?.parentElement;
    if (previous && previous !== row) {
      previous.classList.remove('relay-x-actions', 'relay-x-static');
      button.remove();
    }
    if (!row) return;
    if (!button) {
      button = makeButton();
      buttons.set(article, button);
    }
    const statusId = permalink(article)?.[2];
    if (!statusIds.has(button) || statusIds.get(button) !== statusId) {
      if (pairing?.button === button) hidePair();
      statusIds.set(button, statusId);
      render(button);
      scheduleRefresh();
    }
    if (!row.classList.contains('relay-x-actions')) {
      const style = getComputedStyle(row);
      row.style.setProperty('--relay-x-inset', style.paddingInlineEnd);
      row.classList.toggle('relay-x-static', style.position === 'static');
      row.classList.add('relay-x-actions');
    }
    // Keep Share and every other native child intact, including their handlers.
    if (row.lastElementChild !== button) row.append(button);
  }

  // Process newly mounted posts and action rows without rescanning the feed.
  new MutationObserver(mutations => {
    if (tipOwner && !tipOwner.isConnected) hideTip();
    if (pairing && !pairing.button.isConnected) hidePair();
    const changed = new Set();
    for (const { target, addedNodes } of mutations) {
      const article = target.closest?.(tweet);
      if (article) changed.add(article);
      else for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches(tweet)) changed.add(node);
        node.querySelectorAll(tweet).forEach(post => changed.add(post));
      }
    }
    changed.forEach(attach);
  }).observe(document.body, {
    childList:true, subtree:true, attributes:true, attributeFilter:['role','data-testid','aria-label','href'],
  });
  document.querySelectorAll(tweet).forEach(attach);
})();
