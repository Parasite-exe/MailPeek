// Loads the newest message of a conversation, using your existing Gmail sign-in.
// Gmail has no official cookie API for this, so two of its own pages are tried:
// "Print" (the whole conversation) and then "Show original" (one raw message).

const keys = new Map();

async function getText(url, wait = 12000) {
  const res = await fetch(url, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(wait) });
  if (!res.ok) throw new Error(`Gmail answered ${res.status}`);
  return res.text();
}

export function findKey(html) {
  return [
    /GLOBALS\s*=\s*\[(?:[^,\[\]]*,){9}\s*"([0-9a-f]{8,12})"/,
    /[?&;](?:amp;)?ik=([0-9a-f]{8,12})\b/,
    /["']ik["']\s*[:,=]\s*["']([0-9a-f]{8,12})["']/
  ].map(p => html.match(p)?.[1]).find(Boolean) || '';
}

async function getKey(base) {
  if (!keys.get(base)) keys.set(base, findKey(await getText(base)));
  return keys.get(base);
}

// ---------- Print view ----------
const ATT = /view=att/;
const absolute = (link, base) => {
  try {
    const url = new URL(link, base);
    return url.origin === 'https://mail.google.com' && ATT.test(url.search) ? url.href : '';
  } catch { return ''; }
};

// Takes Gmail's own attachment table out of the body and returns it as a list.
function takeAttachments(body, base) {
  const header = [...body.querySelectorAll('b, div, td, span')].find(n => /^\s*(\d+|One) attachments?\s*$/i.test(n.textContent));
  const found = [], tables = new Set(), seen = new Set();
  const add = (name, size, url) => {
    const key = url && (new URL(url).searchParams.get('attid') || url);
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    found.push({ name, size, url, n: found.length });
  };
  for (const label of body.querySelectorAll('b, strong')) {
    const name = label.textContent.trim();
    const row = label.closest('tr'), table = label.closest('table');
    if (!row || !name || name.length > 260 || row.querySelector('table') || /^(\d+|One) attachments?$/i.test(name)) continue;
    const rest = row.textContent.replace(name, '');
    const size = rest.match(/\d[\d.,]*\s*([KMG]B?\b|bytes)/i)?.[0] || '';
    const link = row.querySelector('a[href*="view=att"]')?.getAttribute('href') ||
      row.querySelector('img[src*="view=att"]')?.getAttribute('src');
    const known = /\.[a-z0-9]{1,8}$/i.test(name);
    if (rest.length > 300 || !(link ? size || known : size && known && header)) continue;
    add(name, size, link ? absolute(link, base) : '');
    tables.add(table);
  }
  if (found.length) {
    (header?.closest('table') || header)?.remove();
    tables.forEach(t => t?.remove());
  }
  // Photos placed inside the mail text, or listed without a name. Tiny ones are signature icons.
  for (const node of body.querySelectorAll('a[href*="view=att"], img[src*="view=att"]')) {
    const url = absolute(node.getAttribute('href') || node.getAttribute('src'), base);
    const small = ['width', 'height'].some(k => +node.getAttribute(k) > 0 && +node.getAttribute(k) <= 80);
    if (!url || small) continue;
    const alt = node.getAttribute('alt')?.trim() || '';
    add(/\.[a-z0-9]{2,5}$/i.test(alt) ? alt : `photo-${found.length + 1}.jpg`, '', url);
  }
  return found;
}

export function parsePrint(html, base = 'https://mail.google.com/mail/u/0/') {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const flat = node => node?.textContent.trim().replace(/\s+/g, ' ') || '';
  const messages = [...doc.querySelectorAll('table.message')].map(table => {
    const rows = [...(table.tBodies[0]?.rows || [])];
    if (rows.length < 3) return null;
    const to = [...rows[1].querySelectorAll('div')].map(flat).filter(Boolean);
    const body = rows[rows.length - 1].cells[0];
    const attachments = takeAttachments(body, base);
    return {
      from: flat(rows[0].cells[0]),
      date: flat(rows[0].cells[1]),
      to: (to.length ? to : [flat(rows[1])]).join(' · ').replace(/^To:\s*/i, ''),
      html: body.innerHTML,
      attachments
    };
  }).filter(Boolean);
  return messages.length ? { messages } : null; // oldest first
}

// ---------- Raw MIME ----------
function splitPart(raw) {
  const cut = raw.search(/\r?\n\r?\n/);
  const headers = {};
  (cut < 0 ? raw : raw.slice(0, cut)).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).forEach(line => {
    const m = line.match(/^([\w-]+):\s*(.*)$/);
    if (m) headers[m[1].toLowerCase()] ??= m[2];
  });
  return { headers, body: cut < 0 ? '' : raw.slice(cut).replace(/^\r?\n\r?\n/, '') };
}

function decodeBytes(bytes, charset) {
  try { return new TextDecoder(charset || 'utf-8').decode(bytes); }
  catch { return new TextDecoder().decode(bytes); }
}
const fromBase64 = s => Uint8Array.from(atob(s.replace(/[^A-Za-z0-9+/=]/g, '')), c => c.charCodeAt(0));
const fromQuoted = s => Uint8Array.from(
  s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))),
  c => c.charCodeAt(0) & 255);

export function decodeHeader(value = '') {
  return value.replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (all, charset, type, data) => {
    try {
      const bytes = type.toLowerCase() === 'b' ? fromBase64(data) : fromQuoted(data.replace(/_/g, ' '));
      return decodeBytes(bytes, charset);
    } catch { return all; }
  });
}

function walk(raw, out, depth = 0) {
  const { headers, body } = splitPart(raw);
  const type = headers['content-type'] || 'text/plain';
  const boundary = type.match(/boundary="?([^";]+)"?/i)?.[1];
  if (/^multipart\//i.test(type) && boundary && depth < 10) {
    body.split(`--${boundary}`).slice(1).filter(p => !p.startsWith('--'))
      .forEach(p => walk(p.replace(/^\r?\n/, ''), out, depth + 1));
    return;
  }
  const encoding = (headers['content-transfer-encoding'] || '').trim().toLowerCase();
  const charset = type.match(/charset="?([^";]+)"?/i)?.[1];
  const disposition = headers['content-disposition'] || '';
  const params = disposition + ';' + type;
  const encoded = params.match(/(?:file)?name\*=[\w-]*'[\w-]*'([^;\s]+)/i)?.[1];
  let name = decodeHeader(params.match(/(?:file)?name="?([^";]+)"?/i)?.[1] || '');
  if (encoded) try { name = decodeURIComponent(encoded); } catch { name ||= encoded; }
  const image = type.match(/^image\/([a-z0-9]+)/i)?.[1];
  if (!name && image) name = `photo-${out.files.length + 1}.${image}`;
  const cid = headers['content-id']?.replace(/[<>\s]/g, '');
  const attached = /^attachment/i.test(disposition);
  if (/^image\//i.test(type) && cid && encoding === 'base64') {
    out.images[cid] = `data:${type.split(';')[0].trim()};base64,${body.replace(/\s/g, '')}`;
    if (!attached && body.length < 8000) return; // tiny signature icons
  }
  if (attached || !/^text\//i.test(type)) {
    if (!name) return;
    const data = encoding === 'base64' ? body.replace(/\s/g, '')
      : btoa(String.fromCharCode(...new TextEncoder().encode(body).slice(0, 100000)));
    out.files.push({ name, data, size: `${Math.max(1, Math.round(data.length * 0.75 / 1024))} KB`, n: out.files.length });
    return;
  }
  const text = encoding === 'base64' ? decodeBytes(fromBase64(body), charset)
    : encoding === 'quoted-printable' ? decodeBytes(fromQuoted(body), charset) : body;
  if (/^text\/html/i.test(type)) out.html ||= text;
  else if (/^text\/plain/i.test(type)) out.text ||= text;
}

const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function parseRaw(raw) {
  const { headers } = splitPart(raw);
  if (!headers.from) return null;
  const out = { html: '', text: '', images: {}, files: [] };
  walk(raw, out);
  let html = out.html || `<div style="white-space:pre-wrap">${escapeHtml(out.text)}</div>`;
  html = html.replace(/cid:([^"')\s>]+)/g, (all, id) => out.images[id] || all);
  return {
    from: decodeHeader(headers.from), to: decodeHeader(headers.to || ''), cc: decodeHeader(headers.cc || ''),
    date: headers.date || '', html, attachments: out.files
  };
}

// ---------- Cleaning: remove scripts and fold away quoted earlier messages ----------
export function prepare(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, iframe, frame, object, embed, form, meta, base, link').forEach(n => n.remove());

  const quoted = [];
  const take = node => { quoted.push(node.outerHTML ?? escapeHtml(node.textContent)); node.remove(); };
  doc.querySelectorAll('.gmail_quote, .gmail_quote_container, blockquote[type="cite"], .yahoo_quoted')
    .forEach(n => { if (n.isConnected && !n.parentElement.closest('.gmail_quote')) take(n); });
  // Outlook: a header block, then the older message as following siblings
  const outlook = doc.querySelector('#appendonsend, #divRplyFwdMsg');
  if (outlook) { while (outlook.nextSibling) take(outlook.nextSibling); take(outlook); }
  // Plain text replies: everything from "On ... wrote:" or the first ">" line
  const plain = doc.body.querySelector(':scope > div[style*="pre-wrap"]');
  if (plain) {
    const text = plain.textContent;
    const cut = text.search(/^(On .{5,200}wrote:\s*$|>)/m);
    if (cut > 0) {
      quoted.unshift(`<div style="white-space:pre-wrap">${escapeHtml(text.slice(cut))}</div>`);
      plain.textContent = text.slice(0, cut).trimEnd();
    }
  }
  // A forward may be nothing but the quoted part, so keep it visible then.
  if (!doc.body.textContent.trim() && !doc.body.querySelector('img')) {
    return { body: quoted.join(''), quoted: '', text: '' };
  }
  const probe = doc.body.cloneNode(true);
  probe.querySelectorAll('style').forEach(n => n.remove());
  probe.querySelectorAll('br, p, div, td, tr, li, h1, h2, h3').forEach(n => n.append(' '));
  const styles = [...doc.head.querySelectorAll('style')].map(s => s.outerHTML).join('');
  return { body: styles + doc.body.innerHTML, quoted: quoted.join(''), text: probe.textContent.replace(/\s+/g, ' ').trim() };
}

// ---------- Loader ----------
export async function loadMessage(item, index) {
  const base = `https://mail.google.com/mail/u/${index}/`;
  const ik = await getKey(base);
  const linkId = item.link?.match(/message_id=([0-9a-f]+)/i)?.[1];
  const ids = [...new Set([item.threadId, linkId, item.id])].filter(x => /^[0-9a-f]{10,20}$/i.test(x || ''));
  if (!ids.length) throw new Error('No message id');
  let reason = ik ? 'Gmail did not return the message' : 'Could not read the Gmail session key';
  const tries = [
    ...ids.map(id => [`${base}?ui=2&ik=${ik}&view=pt&search=all&th=${id}`, page => parsePrint(page, base)]),
    ...[...new Set([item.id, linkId])].filter(x => /^[0-9a-f]{10,20}$/i.test(x || '')).map(id => [
      `${base}?ui=2&ik=${ik}&view=om&permmsgid=msg-f:${BigInt('0x' + id)}`,
      page => {
        const pre = new DOMParser().parseFromString(page, 'text/html').querySelector('#raw_message_text, pre');
        return pre ? parseRaw(pre.textContent) : null;
      }
    ])
  ];
  for (const [url, parse] of tries) {
    try {
      const found = parse(await getText(url));
      if (found) return found.messages ? found : { messages: [found] };
    } catch (err) { reason = err.message; }
  }
  keys.delete(base);
  throw new Error(reason);
}

// File contents are never stored; they are fetched again when you ask for them.
export const withoutData = thread => ({
  messages: thread.messages.map(m => ({ ...m, attachments: (m.attachments || []).map(({ data, ...a }) => a) }))
});

// ---------- Attachments ----------
const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  mp4: 'video/mp4', m4v: 'video/mp4', ogv: 'video/ogg', aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg', avif: 'image/avif',
  txt: 'text/plain', csv: 'text/plain', log: 'text/plain', md: 'text/plain', json: 'text/plain', xml: 'text/plain', html: 'text/plain', htm: 'text/plain', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
  pdf: 'application/pdf'
};
export const typeOf = name => TYPES[name.split('.').pop().toLowerCase()] || 'application/octet-stream';
export const isMedia = name => typeOf(name) !== 'application/octet-stream';
export const withDisposition = (url, disp) => url.replace(/([?&]disp=)[^&]*/, `$1${disp}`);

export async function getAttachment({ url, name, n, id, index }) {
  const type = typeOf(name);
  const tryUrl = async link => {
    const res = await fetch(link, { credentials: 'include', signal: AbortSignal.timeout(120000) });
    // A web page instead of the file means Gmail refused the request.
    if (!res.ok || (/text\/html/i.test(res.headers.get('content-type')) && !/\.html?$/i.test(name))) return null;
    const served = (res.headers.get('content-type') || '').split(';')[0];
    return new Blob([await res.arrayBuffer()], { type: served.startsWith('image/') || type === 'application/octet-stream' ? served : type });
  };
  if (url?.startsWith('https://mail.google.com/')) {
    const blob = await tryUrl(withDisposition(url, 'safe')).catch(() => null);
    if (blob) return blob;
  }
  if (/^[0-9a-f]{10,20}$/i.test(id || '')) {
    const base = `https://mail.google.com/mail/u/${index}/`;
    const ik = await getKey(base);
    // The full original mail. Gmail's "Show original" page cuts long mails short,
    // which gave broken videos, so the complete download is used instead.
    const raw = await getText(`${base}?ui=2&ik=${ik}&view=att&th=${id}&attid=0&disp=comp&safe=1&zw`, 120000).catch(() => '');
    const file = parseRaw(raw)?.attachments.find(f => f.name === name);
    if (file) return new Blob([fromBase64(file.data)], { type });
    const blob = await tryUrl(`${base}?ui=2&ik=${ik}&view=att&th=${id}&attid=0.${Number(n) + 1}&disp=safe&zw`).catch(() => null);
    if (blob) return blob;
  }
  throw new Error('Gmail did not give the file. Use "Open in Gmail".');
}
