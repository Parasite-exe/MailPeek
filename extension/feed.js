// Parses Gmail's Atom feed (service workers have no DOMParser).
function decode(s = '') {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
    if (e[0] !== '#') return named[e.toLowerCase()] ?? all;
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}

const tag = (xml, name) => decode(xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] || '').trim();

export function parseFeed(xml) {
  const head = xml.split('<entry>')[0];
  const email = tag(head, 'title').match(/[^\s<>]+@[^\s<>]+/)?.[0]?.toLowerCase();
  if (!email) return null;
  const messages = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const raw = tag(e, 'id');
    const num = raw.match(/:(\d+)$/)?.[1];
    return {
      id: num ? BigInt(num).toString(16) : raw, // same hex id the Gmail page uses
      subject: tag(e, 'title') || '(no subject)',
      snippet: tag(e, 'summary'),
      from: tag(e, 'name') || tag(e, 'email') || 'Unknown sender',
      fromEmail: tag(e, 'email').toLowerCase(),
      time: Date.parse(tag(e, 'issued') || tag(e, 'modified')) || Date.now(),
      link: decode(e.match(/<link[^>]*href="([^"]+)"/)?.[1] || '')
    };
  });
  return { email, messages };
}
