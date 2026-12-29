import { getAttachment, typeOf, isMedia } from './message.js';

const file = Object.fromEntries(new URLSearchParams(location.search));
const msg = document.getElementById('msg');
document.title = file.name || 'MailPeek';

try {
  if (!file.name || !isMedia(file.name)) throw new Error('This file type cannot be shown here.');
  const url = URL.createObjectURL(await getAttachment(file));
  const type = typeOf(file.name);
  const tag = type.startsWith('image/') ? 'img' : type.startsWith('video/') ? 'video' : type.startsWith('audio/') ? 'audio' : 'iframe';
  const node = document.createElement(tag);
  node.src = url;
  if (tag === 'video' || tag === 'audio') node.controls = true;
  node.onerror = () => {
    node.replaceWith(msg);
    msg.textContent = 'Chrome cannot play this file format. Use Download in MailPeek and open it in a media player.';
  };
  msg.replaceWith(node);
} catch (err) {
  msg.textContent = err.message;
}
