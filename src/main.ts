import './style.css';
import { App } from './app/app';
import { handleInvite } from './app/screens/online';

const root = document.getElementById('ui');
if (!root) throw new Error('missing #ui');
const app = new App(root);
if (!handleInvite(app)) app.home();
window.addEventListener('hashchange', () => handleInvite(app));

const hideBoot = () => {
  const boot = document.getElementById('boot');
  if (!boot || boot.classList.contains('done')) return;
  boot.classList.add('done');
  setTimeout(() => boot.remove(), 450);
};
requestAnimationFrame(hideBoot);
setTimeout(hideBoot, 400);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    /* offline support is optional */
  });
}
