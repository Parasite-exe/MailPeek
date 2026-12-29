import { loadMessage, prepare, withoutData, getAttachment } from './message.js';

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target !== 'offscreen') return;
  if (msg.type === 'load') {
    loadMessage(msg.item, msg.index)
      .then(thread => reply({ thread: withoutData(thread), text: prepare(thread.messages.at(-1).html).text }))
      .catch(() => reply(null));
    return true;
  }
  if (msg.type === 'file') {
    getAttachment(msg.file).then(blob => {
      const url = URL.createObjectURL(blob);
      setTimeout(() => URL.revokeObjectURL(url), 600000);
      reply({ url, type: blob.type });
    }).catch(err => reply({ error: err.message }));
    return true;
  }
  if (msg.type === 'copy') {
    const t = document.getElementById('t');
    t.value = msg.text;
    t.select();
    document.execCommand('copy');
    t.value = '';
  } else if (msg.type === 'beep') {
    const ctx = new AudioContext();
    [880, 1175].forEach((freq, i) => {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.value = 0.15;
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.15);
      osc.stop(ctx.currentTime + i * 0.15 + 0.12);
    });
    setTimeout(() => ctx.close(), 600);
  }
  reply(true);
});
