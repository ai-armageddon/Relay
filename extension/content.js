(() => {
  const tweet = 'article[data-testid="tweet"]';
  const avatars = '[data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container-"]';
  const pending = new Set();
  const buttons = new WeakMap();
  const label = 'Add to pipeline';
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

  function capture(article) {
    const link = own(article, '[data-testid="User-Name"] a[href*="/status/"] time')?.closest('a')
      || own(article, 'a[href*="/status/"] time')?.closest('a')
      || own(article, 'a[href*="/status/"]');
    const match = link?.href.match(/^https:\/\/(?:(?:www|mobile)\.)?x\.com\/(\w{1,15}|i\/web)\/status\/(\d+)(?:[/?#]|$)/);
    if (!match) throw new Error('Could not find the link to this post.');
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

  async function save(article, button) {
    let post;
    try {
      // Read on click because X may have recycled the article since injection.
      post = capture(article);
    } catch (error) {
      notify(error.message);
      return;
    }
    if (pending.has(post.url)) return;
    pending.add(post.url);
    button.disabled = true;
    try {
      const saved = await send({ type: 'relay.capture', post });
      if (!saved) return;
      notify(saved.held ? 'Saved on hold' : 'Added to pipeline', 'Undo', async () => {
        const undone = await send({ type: 'relay.undo', id: saved.id, undoToken: saved.undoToken });
        if (undone) notify('Removed from pipeline', null, null, 2000);
      });
    } finally {
      button.disabled = false;
      pending.delete(post.url);
    }
  }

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

  // Place the tooltip outside the row so X's clipped containers cannot hide it.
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
    tip.textContent = label;
    document.body.append(tip);
    const rect = button.getBoundingClientRect();
    const x = Math.max(6, Math.min(rect.right, innerWidth - 6) - tip.offsetWidth);
    const above = rect.top - tip.offsetHeight - 6;
    tip.style.left = x + 'px';
    tip.style.top = (above >= 6 ? above : rect.bottom + 6) + 'px';
  }
  window.addEventListener('scroll', hideTip, {capture:true, passive:true});
  window.addEventListener('resize', hideTip);

  function makeButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'relay-x-button';
    button.setAttribute('aria-label', label);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'M22 2 9 15M22 2l-7 20-6-7-7-6Z');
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
      if (event.isTrusted) save(button.closest(tweet), button);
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
    childList:true, subtree:true, attributes:true, attributeFilter:['role','data-testid','aria-label'],
  });
  document.querySelectorAll(tweet).forEach(attach);
})();
