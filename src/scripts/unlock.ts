import { decryptText } from '../lib/protect.mjs';

function runScripts(root: HTMLElement) {
  for (const inert of root.querySelectorAll('script')) {
    const live = document.createElement('script');
    for (const { name, value } of inert.attributes) live.setAttribute(name, value);
    live.textContent = inert.textContent;
    inert.replaceWith(live);
  }
}

const target = document.querySelector<HTMLElement>('[data-payload]');
const form = target?.querySelector<HTMLFormElement>('[data-unlock]');

if (target && form) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = form.querySelector<HTMLElement>('.unlock-error')!;
    error.hidden = true;
    const password = new FormData(form).get('password') as string;
    try {
      target.innerHTML = await decryptText(JSON.parse(target.dataset.payload!), password);
    } catch {
      error.hidden = false;
      return;
    }
    delete target.dataset.payload;
    runScripts(target);
    document.dispatchEvent(new Event('content:unlocked'));
    document.dispatchEvent(new Event('astro:after-swap'));
  });
}
