'use strict';
// Menu lateral repliable (etat memorise en localStorage)
document.addEventListener('DOMContentLoaded', () => {
  const sidebar = document.getElementById('sidebar');
  const toggle = document.getElementById('sidebar-toggle');
  if (!sidebar || !toggle) return;
  const apply = (collapsed) => document.body.classList.toggle('sidebar-collapsed', collapsed);
  apply(localStorage.getItem('sidebar-collapsed') === '1');
  toggle.addEventListener('click', () => {
    const collapsed = !document.body.classList.contains('sidebar-collapsed');
    apply(collapsed);
    localStorage.setItem('sidebar-collapsed', collapsed ? '1' : '0');
  });
  // lien actif dans le menu (style GLPI : pastille latérale)
  const path = location.pathname;
  document.querySelectorAll('.side-nav a').forEach((a) => {
    if (a.getAttribute('href') && (path === a.getAttribute('href') || path.startsWith(a.getAttribute('href').replace(/\/$/, '') + '/'))) {
      a.classList.add('active');
    }
  });
});
