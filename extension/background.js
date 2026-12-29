import { findOtp } from './otp.js';
import { parseFeed } from './feed.js';

const DEFAULTS = {
  notify: true, openOn: 'all', interval: 2, autoCopy: false, sound: true, hideContent: false,
  hideOtp: false, openOnStart: true, quiet: false, quietFrom: '23:00', quietTo: '07:00', keepMinutes: 10, muted: '',
  catPrimary: true, catSocial: false, catPromotions: false, catUpdates: false, catSpam: false, allInbox: false
};

const local = chrome.storage.local;
const session = chrome.storage.session;

// One job at a time, so the feed and the Gmail tab never overwrite each other.
let chain = Promise.resolve();
const queue = job => (chain = chain.then(job).catch(err => console.warn(err)));

const getSettings = async () => ({ ...DEFAULTS, ...(await local.get('settings')).settings });

// Older installs may have other categories switched on: start again with Primary only, once.
async function primaryOnce() {
  const { primaryReset, settings } = await local.get(['primaryReset', 'settings']);
  if (primaryReset) return;
  if (settings) await local.set({ settings: { ...settings, catPrimary: true, catSocial: false, catPromotions: false, catUpdates: false, catSpam: false, allInbox: false } });
  await local.set({ primaryReset: true });
}

async function newDefaults() {
  const { defaultsV11, settings } = await local.get(['defaultsV11', 'settings']);
  if (defaultsV11) return;
  if (settings) await local.set({ settings: { ...settings, interval: 2, keepMinutes: 10 } });
  await local.set({ defaultsV11: true });
}

async function setup() {
  await chrome.alarms.create('check', { periodInMinutes: 0.5 });
  loop();
}

chrome.runtime.onInstalled.addListener(async () => {
  // Drop cards that were already old when they were added, and content saved by older versions.
  await queue(async () => {
    await primaryOnce();
    await newDefaults();
    const all = await local.get(null);
    await local.set({ recent: (all.recent || []).filter(r => r.received - r.time < 15 * 60000) });
    await local.remove(Object.keys(all).filter(k => k.startsWith('body:')));
  });
  await setup();
  // Start watching Gmail tabs that were already open, without a manual reload.
  for (const tab of await chrome.tabs.query({ url: 'https://mail.google.com/mail/*' })) {
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] }).catch(() => {});
  }
});
chrome.runtime.onStartup.addListener(async () => { await setup(); openAtStart(); });
// Also covers Chrome staying in the background and its first window being reopened.
chrome.windows.onCreated.addListener(async win => {
  if (win.type === 'normal' && (await chrome.windows.getAll({ windowTypes: ['normal'] })).length === 1) openAtStart();
});

let opening = false;
async function openAtStart() {
  if (opening || !(await getSettings()).openOnStart) return;
  opening = true;
  for (let attempt = 0; attempt < 8; attempt++) {
    await new Promise(done => setTimeout(done, 700)); // wait for the window to take focus
    try { await chrome.action.openPopup(); break; } catch { /* not ready yet */ }
  }
  opening = false;
}
chrome.alarms.onAlarm.addListener(loop); // restarts the loop if Chrome stopped it

// Checks every few seconds. The regular extension API calls keep the worker awake.
let looping = false, slowdown = 1;
async function loop() {
  if (looping) return;
  looping = true;
  for (;;) {
    const started = Date.now();
    await checkAll().catch(err => console.warn(err));
    const { interval } = await getSettings();
    // Count from when the check started, so its own duration is not added to the interval.
    const wait = Math.min(interval * slowdown, 25) * 1000 - (Date.now() - started);
    await new Promise(done => setTimeout(done, Math.max(wait, 100)));
  }
}

async function fetchFeed(i, path = '') {
  try {
    const res = await fetch(`https://mail.google.com/mail/u/${i}/feed/atom${path}`, {
      credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return { i, status: res.status, error: `Gmail feed answered ${res.status}` };
    const parsed = parseFeed(await res.text());
    return parsed ? { i, ...parsed } : { i, error: 'Gmail feed not available' };
  } catch {
    return { i, error: 'Could not reach the Gmail feed' };
  }
}

// Gmail's inbox tabs are separate feeds.
const FEEDS = {
  catPrimary: '/%5Esmartlabel_personal', catSocial: '/%5Esmartlabel_social', catPromotions: '/%5Esmartlabel_promo',
  catUpdates: '/%5Esmartlabel_notification', catSpam: '/spam', allInbox: ''
};

// Only mail that arrived after watching began counts as new.
async function startTimes(categories) {
  const { since = {} } = await session.get('since');
  const next = Object.fromEntries(['start', ...categories].map(k => [k, since[k] || Date.now()]));
  if (JSON.stringify(next) !== JSON.stringify(since)) await session.set({ since: next });
  return next;
}
const isNew = (time, from) => time >= from - 120000;

let slots = 8, lastScan = 0, running = null, round = 0;
function checkAll(full = false) {
  return (running ||= scan(full).finally(() => (running = null)));
}

async function scan(full) {
  // Look for newly added accounts once a minute; otherwise only ask the known ones.
  const discover = full || Date.now() - lastScan > 60000;
  if (discover) lastScan = Date.now();
  const settings = await getSettings();
  const enabled = Object.keys(FEEDS).filter(k => settings[k]);
  const since = await startTimes(enabled);
  round++;
  const ask = count => Promise.all(Array.from({ length: count }, (_, i) => fetchFeed(i)));
  const unique = list => {
    const map = new Map();
    for (const r of list) if (r.email && !map.has(r.email)) map.set(r.email, r); // Gmail repeats account 0
    return map;
  };
  let first = await ask(discover ? 8 : slots);
  let found = unique(first);
  if (discover && await signIn(found.size)) { first = await ask(8); found = unique(first); }

  // All accounts are asked at the same time, so more accounts do not mean a slower check.
  await Promise.all([...found].map(async ([email, main]) => {
    await Promise.all(enabled.map(async category => {
      // Extra categories are checked every third round, to keep requests low.
      if (category !== 'catPrimary' && category !== 'allInbox' && round % 3) return;
      const feed = category === 'allInbox' ? main : await fetchFeed(main.i, FEEDS[category]);
      if (feed.email !== email) return;
      queue(() => ingest(email, feed.messages, 'feed', main.i, since[category])); // not awaited: the clock keeps going
    }));
    queue(() => register(email, main.i));
  }));
  if (discover) slots = Math.max(found.size, 1);
  // Back off if Google says we are asking too often.
  slowdown = first.some(r => r.status === 429) ? Math.min(slowdown * 2, 8) : 1;
  await session.set({ status: { checked: Date.now(), feedAccounts: [...found.keys()], error: found.size ? '' : first[0].error } });
  queue(async () => { await prune(); await updateBadge(); });
}

// A browser that has not visited Gmail yet has no Gmail session, so the feed finds nothing.
// Once per browser session, open each signed-in inbox quietly to create it.
async function signIn(known) {
  if ((await session.get('signedIn')).signedIn) return false;
  await session.set({ signedIn: true });
  for (let i = known; i < 8; i++) {
    try {
      const res = await fetch(`https://mail.google.com/mail/u/${i}/`, { credentials: 'include', signal: AbortSignal.timeout(8000) });
      if (!new URL(res.url).pathname.startsWith(`/mail/u/${i}`)) break; // no further account
    } catch { break; }
  }
  // Some sign-ins only finish in a real tab: open one in the background and close it again.
  if (!known && !(await fetchFeed(0)).email) {
    const tab = await chrome.tabs.create({ url: 'https://mail.google.com/mail/u/0/', active: false });
    await new Promise(done => setTimeout(done, 8000));
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
  return true;
}

async function register(email, index) {
  const { accounts = {} } = await local.get('accounts');
  if (accounts[email]?.index === index) return;
  accounts[email] = { enabled: true, ...accounts[email], index };
  await local.set({ accounts });
}

async function ingest(email, messages, source, index, from) {
  const { accounts = {}, seen = {} } = await local.get(['accounts', 'seen']);
  const known = accounts[email];
  const account = accounts[email] = { enabled: true, ...known };
  if (index !== undefined) account.index = index;

  const ids = new Set(seen[email] || []);
  const fresh = messages.filter(m => !ids.has(m.id) && isNew(m.time, from)).sort((a, b) => a.time - b.time);
  fresh.forEach(m => ids.add(m.id));
  seen[email] = [...ids].slice(-500);
  if (fresh.length || JSON.stringify(known) !== JSON.stringify(account)) await local.set({ accounts, seen });
  if (source === 'feed') await correctTimes(messages);
  if (!account.enabled) return;

  const settings = await getSettings();
  const muted = settings.muted.toLowerCase().split(/[\s,]+/).filter(Boolean);
  for (const m of fresh) {
    if (muted.some(x => m.fromEmail?.includes(x))) continue;
    const item = {
      ...m, account: email, otp: findOtp(m.subject, m.snippet), received: Date.now(),
      expires: settings.keepMinutes ? Date.now() + settings.keepMinutes * 60000 : 0,
      link: m.link || `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#inbox/${m.id}`
    };
    // Read the whole mail now, so a code is found before the alert, not only when you open the list.
    const text = await preload(item, account.index ?? 0);
    item.otp ||= findOtp(item.subject, text);
    await remember(item);
    await announce(item, settings);
  }
  await updateBadge();
}

async function preload(item, index) {
  try {
    const answer = await Promise.race([
      offscreen({ type: 'load', item, index }),
      new Promise(done => setTimeout(done, 5000))
    ]);
    if (!answer?.thread) return '';
    await local.set({ [`body:${item.id}`]: answer.thread }).catch(() => {});
    return answer.text || '';
  } catch {
    return '';
  }
}

// The feed has the exact arrival time; a Gmail tab may only know when it saw the row.
async function correctTimes(messages) {
  const { recent = [] } = await local.get('recent');
  let changed = false;
  for (const item of recent) {
    const match = item.approx && messages.find(m => m.id === item.id);
    if (match) { item.time = match.time; item.approx = false; changed = true; }
  }
  if (changed) await local.set({ recent });
}

async function removeItems(ids) {
  const { recent = [] } = await local.get('recent');
  const gone = recent.filter(r => !ids || ids.includes(r.id));
  await local.set({ recent: recent.filter(r => !gone.includes(r)) });
  await forget(gone);
  await updateBadge();
}

async function forget(items) {
  await local.remove(items.map(r => `body:${r.id}`));
  for (const r of items) {
    await chrome.notifications.clear(`mail|${r.id}`);
    await session.remove(`mail|${r.id}`);
  }
}

async function remember(item) {
  const { recent = [] } = await local.get('recent');
  const same = r => r.id === item.id || (item.threadId && r.threadId === item.threadId && r.account === item.account);
  const replaced = recent.filter(r => same(r) && r.id !== item.id);
  const list = [item, ...recent.filter(r => !same(r))];
  await local.set({ recent: list.slice(0, 200) });
  await forget([...replaced, ...list.slice(200)]);
}

// Removes cards whose "keep for" time has passed (Gmail itself is untouched).
async function prune() {
  const { recent = [] } = await local.get('recent');
  const gone = recent.filter(r => r.expires && r.expires <= Date.now());
  if (gone.length) await removeItems(gone.map(r => r.id));
}

async function updateBadge() {
  const { recent = [] } = await local.get('recent');
  const { openedAt = 0 } = await session.get('openedAt');
  const unseen = recent.filter(r => r.received > openedAt);
  await chrome.action.setBadgeBackgroundColor({ color: unseen.some(r => r.otp) ? '#188038' : '#d93025' });
  await chrome.action.setBadgeText({ text: unseen.length ? String(unseen.length) : '' });
}

function isQuiet({ quiet, quietFrom, quietTo }) {
  if (!quiet) return false;
  const now = new Date().toTimeString().slice(0, 5);
  return quietFrom <= quietTo ? now >= quietFrom && now < quietTo : now >= quietFrom || now < quietTo;
}

async function announce(item, settings) {
  // Codes still come through in quiet hours, just without sound.
  const quiet = isQuiet(settings);
  if (quiet && !item.otp) return;

  if (item.otp && settings.autoCopy) await offscreen({ type: 'copy', text: item.otp });

  if (settings.notify) {
    const hide = settings.hideContent;
    const hideCode = settings.hideOtp && item.otp;
    const id = `mail|${item.id}`;
    await session.set({ [id]: { otp: item.otp, link: item.link } });
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: 'icons/128.png',
      title: item.otp
        ? (hide || hideCode ? 'New verification code' : `OTP ${item.otp}${settings.autoCopy ? ' (copied)' : ''}`)
        : (hide ? 'New email' : item.from),
      message: hide || hideCode ? (hide ? 'Open MailPeek to view it' : item.from) : (item.otp ? `${item.from}: ${item.subject}` : `${item.subject}\n${item.snippet}`).slice(0, 200),
      contextMessage: item.account,
      buttons: item.otp ? [{ title: 'Copy code' }, { title: 'Open email' }] : [{ title: 'Open email' }],
      requireInteraction: !!item.otp,
      silent: true
    });
  }

  // Opens the extension's own drop-down. Chrome refuses if no Chrome window is focused.
  if (settings.openOn === 'all' || (settings.openOn === 'otp' && item.otp)) {
    chrome.action.openPopup().catch(() => {});
  }
  if (settings.sound && !quiet) await offscreen({ type: 'beep' });
}

let creating = null;
async function offscreen(message) {
  if (!(await chrome.offscreen.hasDocument())) {
    creating ||= chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['BLOBS', 'CLIPBOARD', 'AUDIO_PLAYBACK', 'DOM_PARSER'],
      justification: 'Read new mail, save attachments, copy codes and play the alert sound'
    }).finally(() => (creating = null));
    await creating;
  }
  return chrome.runtime.sendMessage({ target: 'offscreen', ...message });
}

async function fromNotification(id, action) {
  const data = (await session.get(id))[id];
  if (!data) return;
  if (action === 'copy') await offscreen({ type: 'copy', text: data.otp });
  else await chrome.tabs.create({ url: data.link });
  await chrome.notifications.clear(id);
}

chrome.notifications.onClicked.addListener(async id => {
  const data = (await session.get(id))[id];
  fromNotification(id, data?.otp ? 'copy' : 'open');
});
chrome.notifications.onButtonClicked.addListener(async (id, button) => {
  const data = (await session.get(id))[id];
  fromNotification(id, data?.otp && button === 0 ? 'copy' : 'open');
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === 'offscreen') return;
  if (msg.type === 'tabMail' && sender.tab) {
    // Tabs are only a backup for accounts the feed cannot read; they cannot tell categories apart reliably.
    queue(async () => {
      const { status } = await session.get('status');
      if (!status || status.feedAccounts.includes(msg.email)) return;
      const since = await startTimes([]);
      await ingest(msg.email, msg.messages, 'tab', msg.index, since.start);
    });
  } else if (msg.type === 'check') {
    checkAll(true).then(() => reply(true));
    return true;
  } else if (msg.type === 'delete') {
    queue(() => removeItems(msg.ids)).then(() => reply(true));
    return true;
  } else if (msg.type === 'download') {
    // Done here, not in the popup, so closing the popup does not cancel the download.
    offscreen({ type: 'file', file: msg.file }).then(async got => {
      if (!got?.url) throw new Error(got?.error || 'Download failed');
      let name = msg.file.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '') || 'attachment';
      if (!/\.[a-z0-9]{1,8}$/i.test(name) && got.type?.startsWith('image/')) name += `.${got.type.slice(6)}`;
      await chrome.downloads.download({ url: got.url, filename: name });
      reply({ ok: true });
    }).catch(err => reply({ error: err.message }));
    return true;
  } else if (msg.type === 'otp') {
    queue(async () => {
      const { recent = [] } = await local.get('recent');
      const item = recent.find(r => r.id === msg.id);
      if (!item || item.otp) return;
      item.otp = msg.otp;
      await local.set({ recent });
    });
  } else if (msg.type === 'thread') {
    queue(async () => {
      const { recent = [] } = await local.get('recent');
      const item = recent.find(r => r.id === msg.id);
      if (!item || item.thread === msg.thread) return;
      item.thread = msg.thread;
      await local.set({ recent });
    });
  } else if (msg.type === 'photos' && sender.tab) {
    queue(async () => {
      const { photos = {} } = await local.get('photos');
      await local.set({ photos: Object.fromEntries(Object.entries({ ...photos, ...msg.photos }).slice(-300)) });
    });
  } else if (msg.type === 'opened') {
    queue(async () => { await session.set({ openedAt: Date.now() }); await updateBadge(); });

  }
});

loop();
