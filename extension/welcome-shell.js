// Both the download page and extension setup use this shell without needing Chrome APIs.
import { sp } from './brand.js';
import { liquidLogo } from './logo.js';

__ui.mount(document.body, { theme: { mode: 'dark' } });
document.querySelector('#word').innerHTML = sp.word(24);

const wide = () => innerWidth > 860;
try {
  if (liquidLogo(document.querySelector('canvas'), {
    at: () => wide() ? .25 : .5,
    y: () => .12,
    scale: () => wide() ? .6 : .45,
  })) {
    document.querySelector('#still').hidden = true;
  }
} catch { /* Keep the static mark if the shader cannot compile. */ }
