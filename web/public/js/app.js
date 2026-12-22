'use strict';
// Menu lateral : repliable en icones (desktop) / tiroir overlay (mobile)
document.addEventListener('DOMContentLoaded', () => {
  const sidebar = document.getElementById('sidebar');
  const toggle = document.getElementById('sidebar-toggle');
  if (!sidebar || !toggle) return;

  const isMobile = () => window.innerWidth <= 768;
  const applyDesktop = (collapsed) => document.body.classList.toggle('sidebar-collapsed', collapsed);
  const applyMobile = (open) => document.body.classList.toggle('sidebar-open', open);

  // état initial
  if (isMobile()) applyMobile(false);
  else applyDesktop(localStorage.getItem('sidebar-collapsed') === '1');

  // icône du bouton : « quand déplié (cliquer replie), » quand replié (cliquer déplie)
  const tgIc = toggle.querySelector('.tg-ic');
  const syncIcon = () => {
    if (tgIc) tgIc.textContent = document.body.classList.contains('sidebar-collapsed') ? '»' : '«';
  };
  syncIcon();

  const onToggle = () => {
    if (isMobile()) {
      applyMobile(!document.body.classList.contains('sidebar-open'));
    } else {
      const collapsed = !document.body.classList.contains('sidebar-collapsed');
      applyDesktop(collapsed);
      localStorage.setItem('sidebar-collapsed', collapsed ? '1' : '0');
      syncIcon();
    }
  };
  toggle.addEventListener('click', onToggle);
  const toggleMobile = document.getElementById('sidebar-toggle-mobile');
  if (toggleMobile) toggleMobile.addEventListener('click', () => applyMobile(true));
  // un clic sur un lien du tiroir le referme (mobile)
  document.querySelectorAll('.side-nav a').forEach((a) => a.addEventListener('click', () => { if (isMobile()) applyMobile(false); }));

  // clic sur le fond assombri (mobile) pour fermer le tiroir
  document.addEventListener('click', (ev) => {
    if (isMobile() && document.body.classList.contains('sidebar-open') &&
        !sidebar.contains(ev.target) && ev.target !== toggle && !toggle.contains(ev.target)) {
      applyMobile(false);
    }
  });

  window.addEventListener('resize', () => {
    if (isMobile()) applyDesktop(false);
    else applyMobile(false);
  });

  // lien actif dans le menu : correspondance exacte d'abord, sinon le préfixe le plus long (1 seul actif)
  const path = location.pathname;
  const links = Array.from(document.querySelectorAll('.side-nav a'));
  const norm = (h) => (h || '').replace(/\/$/, '');
  let best = links.find((a) => norm(a.getAttribute('href')) === norm(path)) || null;
  if (!best) {
    links.forEach((a) => {
      const href = norm(a.getAttribute('href'));
      if (href && path.startsWith(href + '/') && (!best || href.length > norm(best.getAttribute('href')).length)) best = a;
    });
  }
  links.forEach((a) => a.classList.toggle('active', a === best));

  // filtre des groupes dans la page d'attribution des habilitations
  document.querySelectorAll('.group-filter').forEach((input) => {
    const list = document.getElementById(input.dataset.target);
    if (!list) return;
    const items = Array.from(list.querySelectorAll('.group-item'));
    const count = document.getElementById('count-' + input.dataset.target.replace('list-', ''));
    const update = () => {
      const q = input.value.trim().toLowerCase();
      let visible = 0, checked = 0;
      items.forEach((it) => {
        const match = !q || it.textContent.toLowerCase().includes(q);
        it.style.display = match ? '' : 'none';
        if (match) visible++;
        if (it.querySelector('input').checked) checked++;
      });
      if (count) count.textContent = `${checked} coché(s) / ${visible} affiché(s)`;
    };
    input.addEventListener('input', update);
    update();
  });
});
