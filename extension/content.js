// Backup source: reads unread rows from an open Gmail inbox tab.
(() => {
  if (window.__mailPeek3) return;
  window.__mailPeek3 = true;
  const sent = new Map();

  // Gmail shows sender photos inside an opened conversation; remember them.
  function photos() {
    const found = {};
    for (const img of document.querySelectorAll('img[jid], img[data-hovercard-id]')) {
      const email = (img.getAttribute('jid') || img.dataset.hovercardId || '').toLowerCase();
      if (!email.includes('@') || !/^https:\/\/[\w.-]*(googleusercontent|google)\.com\//.test(img.src)) continue;
      if (/default-user|\/cleardot/.test(img.src) || sent.get(email) === img.src) continue;
      sent.set(email, img.src);
      found[email] = img.src;
    }
    if (Object.keys(found).length) chrome.runtime.sendMessage({ type: 'photos', photos: found }).catch(() => {});
  }
  let last = '', timer = null;

  function arrival(row) {
    const title = row.querySelector('.xW span[title]')?.getAttribute('title') || '';
    const parsed = Date.parse(title.replace(/\u202f/g, ' ').replace(' at ', ' '));
    // Gmail's row only goes down to the minute, so mark it as approximate.
    // Unknown or unreadable dates count as old, so they are never shown as new.
    return { time: parsed || 0, approx: true };
  }

  function scan() {
    timer = null;
    if (!chrome.runtime?.id) return; // extension was reloaded
    photos();
    const email = document.title.match(/[^\s<>]+@[^\s<>]+\.[a-z]{2,}/i)?.[0]?.toLowerCase();
    // Only the inbox: other views would report old unread mail as new.
    if (!email || !/^(#inbox(\/p\d+)?)?$/.test(location.hash)) return;
    const rows = [...document.querySelectorAll('div[role="main"] tr.zA')];
    if (!rows.length) return;
    const messages = rows.filter(r => r.classList.contains('zE')).slice(0, 20).map(row => {
      const idNode = row.querySelector('[data-legacy-last-message-id], [data-legacy-thread-id]');
      const senders = row.querySelectorAll('.yW [email]');
      const sender = senders[senders.length - 1];
      return {
        id: idNode?.dataset.legacyLastMessageId || idNode?.dataset.legacyThreadId,
        from: sender?.getAttribute('name') || sender?.textContent || 'Unknown sender',
        fromEmail: (sender?.getAttribute('email') || '').toLowerCase(),
        subject: row.querySelector('.bog')?.textContent.trim() || '(no subject)',
        snippet: (row.querySelector('.y2')?.textContent || '').replace(/^\s*[-–—]\s*/, '').trim(),
        threadId: row.querySelector('[data-legacy-thread-id]')?.dataset.legacyThreadId,
        ...arrival(row)
      };
    }).filter(m => m.id);
    const signature = email + messages.map(m => m.id).join();
    if (signature === last) return;
    last = signature;
    chrome.runtime.sendMessage({ type: 'tabMail', email, messages, index: Number(location.pathname.match(/\/u\/(\d+)/)?.[1] || 0) }).catch(() => {});
  }

  const schedule = () => { if (!timer) timer = setTimeout(scan, 200); };
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  schedule();
})();
