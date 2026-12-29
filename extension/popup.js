import { loadMessage, prepare, withoutData, getAttachment, isMedia, withDisposition, typeOf } from './message.js';
import { findOtp } from './otp.js';

const $ = id => document.getElementById(id);
const defaults = {
  notify: true, openOn: 'all', interval: 2, autoCopy: false, sound: true, hideContent: false,
  hideOtp: false, openOnStart: true, quiet: false, quietFrom: '23:00', quietTo: '07:00', keepMinutes: 10, muted: '', images: true, darkMail: true,
  catPrimary: true, catSocial: false, catPromotions: false, catUpdates: false, catSpam: false, allInbox: false
};
const when = t => `${new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true })}, ${
  new Date(t).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}`;
const COLLAPSED = 120;
let reading = null;
let settings = { ...defaults }, recent = [], accounts = {}, photos = {}, tab = 'all', shown = null;
const bodies = new Map(), expanded = new Set(), revealed = new Set();
const dark = matchMedia('(prefers-color-scheme: dark)');
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, onclick, className) {
  const b = el('button', text, className);
  b.onclick = onclick;
  return b;
}

const ago = t => {
  const min = Math.floor((Date.now() - t) / 60000);
  if (min < 1) return 'just now';
  const [n, unit] = min < 60 ? [min, 'minute'] : min < 1440 ? [Math.floor(min / 60), 'hour'] : [Math.floor(min / 1440), 'day'];
  return `${n} ${unit}${n > 1 ? 's' : ''} ago`;
};

// Hides a code wherever it appears, including "123 456" and "123-456".
const isSecret = item => !!item.otp && settings.hideOtp && !revealed.has(item.id);
const mask = (text, item) => isSecret(item)
  ? text.replace(new RegExp(item.otp.split('').join('[ -]?'), 'g'), '••••••') : text;

// Dark view recolours backgrounds and text only. Pictures are never filtered, so their colours stay real.
const CARD = '#131728';
const rgb = value => (value.match(/[\d.]+/g) || []).map(Number);
const light = ([r, g, b]) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;

function lighten([r, g, b]) {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, d = max - min, l = (max + min) / 2;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const M = Math.max(r, g, b);
  const h = !d ? 0 : M === r ? ((g - b) / 255 / d + 6) % 6 : M === g ? (b - r) / 255 / d + 2 : (r - g) / 255 / d + 4;
  return `hsl(${h * 60} ${s * 100}% ${Math.max(1 - l, 0.72) * 100}%)`;
}

function darken(doc) {
  const view = doc.defaultView;
  const changes = [], pictured = new Set();
  // Read every colour first, then write, so one change does not affect the next.
  for (const node of [doc.body, ...doc.body.querySelectorAll('*')]) {
    if (/^(IMG|VIDEO|PICTURE|SVG|STYLE)$/i.test(node.tagName)) continue;
    const css = view.getComputedStyle(node);
    if (css.backgroundImage.includes('url(') || pictured.has(node.parentElement)) { pictured.add(node); continue; }
    const back = rgb(css.backgroundColor), text = rgb(css.color);
    if ((back[3] ?? 1) > 0.1 && light(back) > 0.45) {
      changes.push([node, 'background-color', light(back) > 0.92 ? 'transparent' : '#1c2138']);
      if (css.backgroundImage !== 'none') changes.push([node, 'background-image', 'none']);
    }
    if (light(text) < 0.6) changes.push([node, 'color', lighten(text)]);
    if (css.borderTopWidth !== '0px' && light(rgb(css.borderTopColor)) > 0.6) changes.push([node, 'border-color', '#2b314d']);
  }
  changes.forEach(([node, prop, value]) => node.style.setProperty(prop, value, 'important'));
}

// The email runs in a sandbox with scripts disabled, keeping its own formatting.
function frameFor(html, index) {
  const frame = el('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  frame.scrolling = 'no';
  const images = settings.images ? 'https: data:' : 'data:';
  const night = settings.darkMail && dark.matches;
  frame.srcdoc = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https:; img-src ${images}; font-src https: data:">
<base href="https://mail.google.com/mail/u/${index}/" target="_blank">
<style>html{overflow:hidden;background:${night ? CARD : '#fff'}}body{margin:0;padding:6px 2px;color:${night ? '#e6e8f5' : '#202124'};font:13px/1.5 Arial,sans-serif;display:flow-root;overflow-wrap:break-word}img{max-width:100%;height:auto}a{color:${night ? '#8fb0ff' : '#1a55c4'}}</style>
<body>${html}</body>`;
  frame.night = night;
  return frame;
}

// Scales wide layouts down to fit, and shows either a preview or the whole mail.
function fit(holder, frame, open, more) {
  const doc = frame.contentDocument;
  const room = holder.clientWidth;
  if (!doc?.body || !room) return;
  frame.style.width = `${room}px`;
  const natural = doc.documentElement.scrollWidth;
  const scale = Math.min(1, room / natural);
  if (scale < 1) frame.style.width = `${natural}px`;
  frame.style.transform = scale < 1 ? `scale(${scale})` : '';
  const full = Math.ceil(doc.body.getBoundingClientRect().height);
  const height = open ? full : Math.min(full, COLLAPSED / scale);
  frame.style.height = `${height}px`;
  holder.style.height = `${Math.ceil(height * scale)}px`;
  if (more) {
    more.hidden = !open && !more.dataset.files && full <= COLLAPSED && scale > 0.9;
    more.textContent = open ? '← Back to list' : 'Read more';
  }
}

// One formatted message. "Read more" opens it in the wide reader.
function view(html, item, index, always, hasFiles) {
  const holder = el('div', '', 'frame');
  const actions = el('div', '', 'actions');
  const more = always ? null : button('Read more', e => {
    e.stopPropagation();
    setReading(reading === item.id ? null : item.id, holder.closest('article'));
  });
  if (more) { more.hidden = true; more.dataset.files = hasFiles ? '1' : ''; actions.append(more); }
  const frame = frameFor(mask(html, item), index);
  holder.refit = () => fit(holder, frame, always || reading === item.id, more);
  frame.onload = () => {
    if (frame.night) darken(frame.contentDocument);
    holder.refit();
    frame.contentDocument.querySelectorAll('img').forEach(img => img.addEventListener('load', holder.refit));
  };
  holder.append(frame);
  return [holder, actions];
}

const refit = () => document.querySelectorAll('.frame').forEach(h => h.refit?.());
addEventListener('resize', refit);

function setReading(id, box) {
  reading = id;
  document.body.classList.toggle('reading', !!id);
  document.querySelectorAll('article.open').forEach(n => n.classList.remove('open'));
  if (id && box) box.classList.add('open');
  if (!id) draw();
  setTimeout(() => { refit(); $('list').scrollTop = id ? 0 : $('list').scrollTop; }, 80);
}

async function download(file, label) {
  label.textContent = 'Downloading…';
  label.disabled = true;
  label.closest('.file').querySelector('.note')?.remove();
  const got = await chrome.runtime.sendMessage({ type: 'download', file }).catch(err => ({ error: err.message }));
  label.disabled = false;
  label.textContent = got?.ok ? 'Downloaded ✓' : 'Download';
  if (!got?.ok) label.closest('.file').append(el('div', got?.error || 'Download failed', 'note'));
}

function attachmentList(files, id, index) {
  const list = el('div', '', 'files');
  list.append(el('div', `${files.length} attachment${files.length > 1 ? 's' : ''}`, 'dim'));
  for (const a of files) {
    const file = { url: a.url, name: a.name, n: a.n, id, index };
    const row = el('div', '', 'file');
    if (typeOf(a.name).startsWith('image/') && (a.url || a.data)) {
      const img = el('img', '', 'preview');
      img.src = a.data ? `data:${typeOf(a.name)};base64,${a.data}` : withDisposition(a.url, 'inline');
      img.onerror = () => img.remove();
      row.append(img);
    }
    const name = el('div', '', 'name');
    name.append(el('b', a.name), el('span', ` ${a.size || ''}`, 'dim'));
    const actions = el('div', '', 'actions');
    if (isMedia(a.name)) {
      actions.append(button('Open', () => chrome.tabs.create({ url: `view.html?${new URLSearchParams(
        Object.fromEntries(Object.entries(file).filter(([, v]) => v !== undefined && v !== '')))}` })));
    }
    const save = button('Download', () => download(file, save), 'primary');
    actions.append(save);
    row.append(name, actions);
    list.append(row);
  }
  return list;
}

const nameOf = from => from.replace(/\s*<[^>]*>/, '').replace(/"/g, '').trim() || from;

// Saved for the whole Chrome session, so reopening the popup does not load again.
async function getThread(item, index) {
  if (item.test) return { messages: [item.test] };
  const key = `body:${item.id}`;
  const saved = (await chrome.storage.local.get(key))[key];
  if (saved) return saved;
  const thread = await loadMessage(item, index);
  const small = withoutData(thread);
  if (JSON.stringify(small).length < 200000) await chrome.storage.local.set({ [key]: small }).catch(() => {});
  return thread;
}

async function showBody(item, box) {
  const index = accounts[item.account]?.index ?? 0;
  const target = box.querySelector('.body');
  let thread;
  try {
    if (!bodies.has(item.id)) bodies.set(item.id, getThread(item, index));
    thread = await bodies.get(item.id);
  } catch (err) {
    bodies.delete(item.id);
    const retry = button('Try again', () => { target.textContent = 'Loading…'; showBody(item, box); });
    target.replaceChildren(el('div', mask(item.snippet, item), 'dim'), el('p', `Full mail not loaded: ${err.message}`, 'note'), retry);
    return;
  }
  const messages = thread.messages.map(m => ({ ...m, ...prepare(m.html) }));
  const last = messages.length - 1;
  const latest = messages[last];

  // Which earlier message is this a reply to? Prefer the one it quotes.
  const parent = i => {
    const quoted = prepare(messages[i].quoted || '').text;
    for (let j = i - 1; j >= 0; j--) {
      const start = messages[j].text.slice(0, 40);
      if (start.length > 8 && quoted.includes(start)) return j;
    }
    return i - 1;
  };
  const replyLine = i => {
    const p = messages[parent(i)];
    return el('div', `Reply to ${nameOf(p.from)}’s message: “${mask(p.text.slice(0, 60), item) || 'picture or attachment'}”`, 'reply');
  };

  target.replaceChildren();
  if (last > 0) target.append(replyLine(last));
  const [holder, actions] = view(latest.body, item, index, false, !!latest.attachments?.length);
  target.append(holder, actions);
  if (latest.attachments?.length) target.append(attachmentList(latest.attachments, item.id, index));
  if (last === 0 && latest.quoted) { // only one message available: keep its quote reachable
    const toggle = button('Show quoted message', () => {
      toggle.replaceWith(...view(latest.quoted, item, index, true));
    });
    actions.append(toggle);
  }

  if (last > 0) {
    const earlier = el('div', '', 'earlier');
    earlier.append(el('div', `Earlier in this conversation (${last})`, 'dim'));
    const older = [];
    for (let i = last - 1; i >= 0; i--) {
      const m = messages[i];
      const row = el('div', '', 'old');
      row.append(el('b', nameOf(m.from)), el('span', `  ${m.date}`, 'dim'));
      if (i > 0) row.append(replyLine(i));
      const preview = el('div', mask(m.text.slice(0, 220), item) || '(open to view)', 'text');
      row.append(preview);
      row.onclick = () => {
        if (row.classList.contains('open')) return;
        row.classList.add('open');
        preview.replaceWith(...view(m.body, item, index, true));
        if (m.attachments?.length) row.append(attachmentList(m.attachments, '', index));
      };
      older.push(row);
    }
    earlier.append(...older.slice(0, 3));
    if (older.length > 3) {
      const rest = button(`Show ${older.length - 3} older`, () => rest.replaceWith(...older.slice(3)), 'wide');
      earlier.append(rest);
    }
    target.append(earlier);
    const first = messages[0];
    chrome.runtime.sendMessage({ type: 'thread', id: item.id, thread: `${item.account}|${first.from}|${first.date}` });
  }

  // A code the short preview missed
  const code = !item.otp && findOtp(item.subject, latest.text);
  if (code) chrome.runtime.sendMessage({ type: 'otp', id: item.id, otp: code });
}

// Bodies load only when their card scrolls into view.
const jobs = new WeakMap();
const watcher = new IntersectionObserver(entries => entries.forEach(e => {
  if (!e.isIntersecting) return;
  watcher.unobserve(e.target);
  jobs.get(e.target)?.();
}), { rootMargin: '150px' });

const PERSONAL = /^(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|proton|protonmail)\./;

// Profile photo seen in Gmail, else the company's logo, else the first letter.
function avatarFor(item) {
  const node = el('div', '', 'avatar');
  const letter = (item.from.trim()[0] || '?').toUpperCase();
  const hue = [...item.from].reduce((n, c) => (n + c.charCodeAt(0) * 37) % 360, 0);
  node.style.background = `hsl(${hue} 55% 45%)`;
  const domain = item.fromEmail?.split('@')[1];
  const src = photos[item.fromEmail] ||
    (settings.images && domain && !PERSONAL.test(domain) && `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(domain)}`);
  if (!src) { node.textContent = letter; return node; }
  const img = el('img');
  img.onerror = () => { node.textContent = letter; };
  img.src = src;
  node.append(img);
  return node;
}

function card(item, ids = [item.id]) {
  const box = el('article');
  const top = el('div', '', 'top');
  const who = el('div', '', 'who');
  const name = el('div', '', 'sender');
  name.append(el('b', item.from), el('span', item.fromEmail || '', 'dim'));
  const to = el('div');
  to.append(el('span', 'To: ', 'dim'), el('span', item.account, 'hl'));
  const time = el('div');
  const since = el('span', ago(item.time), 'hl pill ago');
  since.dataset.time = item.time;
  time.append(el('span', when(item.time), 'hl'), since);
  who.append(name, to, time);
  const remove = button('✕', () => chrome.runtime.sendMessage({ type: 'delete', ids }), 'remove');
  remove.title = 'Remove from this list (the email stays in Gmail)';
  top.append(avatarFor(item), who, remove);
  box.append(top, el('div', mask(item.subject, item), 'subject'));

  if (item.otp) {
    const row = el('div', '', 'code');
    const copy = button('Copy', async () => {
      await navigator.clipboard.writeText(item.otp);
      copy.textContent = 'Copied ✓';
    }, 'primary');
    row.append(el('strong', isSecret(item) ? '••••••' : item.otp));
    if (settings.hideOtp) {
      const eye = button(revealed.has(item.id) ? '🙈' : '👁', () => {
        revealed.has(item.id) ? revealed.delete(item.id) : revealed.add(item.id);
        draw();
      });
      eye.title = revealed.has(item.id) ? 'Hide code' : 'Show code';
      row.append(eye);
    }
    row.append(copy);
    box.append(row);
  }
  box.append(el('div', 'Loading…', 'body'));
  const open = el('div', '', 'actions');
  open.append(button('Open in Gmail ↗', () => chrome.tabs.create({ url: item.link })));
  box.append(open);
  jobs.set(box, () => showBody(item, box));
  watcher.observe(box);
  return box;
}

// Keeps "5 minutes ago" current.
setInterval(() => document.querySelectorAll('.ago').forEach(n => {
  n.textContent = ago(Number(n.dataset.time));
}), 15000);

function draw() {
  // Leave the reader alone while you are reading, unless that mail was removed.
  if (reading) {
    if (recent.some(r => r.id === reading)) return;
    reading = null;
    document.body.classList.remove('reading');
  }
  const query = $('search').value.trim().toLowerCase();
  const items = recent.filter(r => (tab === 'all' || r.otp) &&
    `${r.from} ${r.fromEmail} ${r.subject} ${r.snippet} ${r.account}`.toLowerCase().includes(query));
  const threads = new Set();
  const visible = items.filter(r => {
    const again = r.thread && threads.has(r.thread);
    if (r.thread) threads.add(r.thread);
    return !again || r.otp; // older codes keep their own card
  });
  const scroll = $('list').scrollTop;
  watcher.disconnect();
  $('list').replaceChildren(...visible.map(r =>
    card(r, r.thread && !r.otp ? recent.filter(x => x.thread === r.thread && !x.otp).map(x => x.id) : [r.id])));
  $('list').scrollTop = scroll;
  if (!items.length) $('list').append(el('div', recent.length ? 'Nothing matches.' : 'No new mail yet. New messages will appear here.', 'empty'));
  $('clear').disabled = !recent.length;
}

async function render() {
  const data = await chrome.storage.session.get('status');
  const stored = await chrome.storage.local.get(['recent', 'accounts', 'photos']);
  accounts = stored.accounts || {};
  recent = stored.recent || [];
  photos = stored.photos || {};
  const signature = JSON.stringify([recent, photos]);
  if (signature !== shown) { shown = signature; draw(); } // don't redraw on every check

  const status = data.status;
  const count = Object.values(accounts).filter(a => a.enabled).length;
  $('status').textContent = status?.error
    ? (count ? 'Feed unavailable · keep your Gmail tabs pinned' : `${status.error} · sign in to Gmail`)
    : `Watching ${count} account(s)` + (status ? ` · ${new Date(status.checked).toLocaleTimeString()}` : '');

  if (!$('settings').hidden) return;
  $('accounts').replaceChildren(...Object.entries(accounts).map(([email, a]) => {
    const via = status?.feedAccounts?.includes(email) ? 'background' : 'Gmail tab';
    const label = el('label', `${email} (${via})`);
    const box = el('input');
    box.type = 'checkbox';
    box.checked = a.enabled;
    box.onchange = async () => {
      const stored = await chrome.storage.local.get('accounts');
      stored.accounts[email].enabled = box.checked;
      await chrome.storage.local.set(stored);
    };
    label.append(box);
    return label;
  }));
}

// Quiet time can only be changed while quiet hours are on.
function syncQuiet() {
  for (const input of document.querySelectorAll('input[type="time"]')) input.disabled = !settings.quiet;
}

async function start() {
  Object.assign(settings, (await chrome.storage.local.get('settings')).settings);
  for (const input of document.querySelectorAll('[data-key]')) {
    const key = input.dataset.key;
    const prop = input.type === 'checkbox' ? 'checked' : 'value';
    input[prop] = settings[key];
    input.onchange = () => {
      settings[key] = key === 'keepMinutes' || key === 'interval' ? Number(input.value) : input[prop];
      chrome.storage.local.set({ settings });
      syncQuiet();
      if (['images', 'hideOtp', 'darkMail'].includes(key)) draw();
      if (key === 'keepMinutes') settings[key] = Number(input.value), chrome.storage.local.set({ settings });
    };
  }
  syncQuiet();
  chrome.storage.onChanged.addListener(render);
  chrome.runtime.sendMessage({ type: 'opened' });
  await render();
}

document.querySelectorAll('.tab').forEach(b => (b.onclick = () => {
  tab = b.dataset.tab;
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x === b));
  draw();
}));
$('search').oninput = draw;
$('gear').onclick = () => {
  if (reading) setReading(null);
  $('settings').hidden = !$('settings').hidden;
  $('list').hidden = $('bar').hidden = !$('settings').hidden;
  if ($('settings').hidden) draw(); else render();
};
$('refresh').onclick = async () => {
  $('status').textContent = 'Checking…';
  await chrome.runtime.sendMessage({ type: 'check' });
  render();
};
$('clear').onclick = () => chrome.runtime.sendMessage({ type: 'delete' });
$('add').onclick = () => chrome.tabs.create({ url: 'https://accounts.google.com/AddSession?continue=https://mail.google.com/mail/' });
start();
