'use strict';
// Feuille d'émargement électronique : signature au doigt/souris sur canvas.
document.addEventListener('DOMContentLoaded', () => {
  const table = document.getElementById('emargement-table');
  if (!table) return;

  document.querySelectorAll('tr[data-user]').forEach((row) => {
    const canvas = row.querySelector('canvas.signature');
    const ctx = canvas.getContext('2d');
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#1f2937';
    let drawing = false;

    // pré-remplir si une signature existe déjà (l'img à côté sert d'aperçu)
    const paint = (img) => { try { ctx.drawImage(img, 0, 0, canvas.width, canvas.height); } catch (e) {} };

    const pos = (ev) => {
      const r = canvas.getBoundingClientRect();
      const p = ev.touches ? ev.touches[0] : ev;
      return { x: (p.clientX - r.left) * (canvas.width / r.width), y: (p.clientY - r.top) * (canvas.height / r.height) };
    };
    const start = (ev) => { drawing = true; const p = pos(ev); ctx.beginPath(); ctx.moveTo(p.x, p.y); ev.preventDefault(); };
    const move = (ev) => {
      if (!drawing) return;
      const p = pos(ev); ctx.lineTo(p.x, p.y); ctx.stroke(); ev.preventDefault();
    };
    const stop = () => { drawing = false; canvas.dataset.signed = '1'; };

    canvas.addEventListener('mousedown', start);
    canvas.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
    canvas.addEventListener('touchstart', start, { passive: false });
    canvas.addEventListener('touchmove', move, { passive: false });
    canvas.addEventListener('touchend', stop);

    row.querySelector('.sig-clear').addEventListener('click', () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.dataset.signed = '0';
      const img = row.querySelector('.sig-preview'); if (img) img.remove();
    });
  });

  document.getElementById('save-emargement').addEventListener('click', async () => {
    const lignes = [];
    document.querySelectorAll('tr[data-user]').forEach((row) => {
      const canvas = row.querySelector('canvas.signature');
      lignes.push({
        user_id: Number(row.dataset.user),
        present: row.querySelector('.present').checked ? 1 : 0,
        signature: canvas.dataset.signed === '1' ? canvas.toDataURL('image/png') : null,
      });
    });
    const status = document.getElementById('save-status');
    status.textContent = 'enregistrement…';
    const r = await fetch(`/portail/formateur/sessions/${window.SESSION_ID}/emargement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: window.EMARGEMENT_DATE, lignes }),
    });
    if (r.ok) {
      const j = await r.json();
      status.textContent = `✅ ${j.saved} ligne(s) enregistrée(s) — émargement horodaté.`;
    } else {
      status.textContent = '❌ erreur lors de l\'enregistrement';
    }
  });
});

// ---------- Dépôt / suppression du scan de la feuille signée sur papier ----------
document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('scan-form');
  if (!form) return;
  const status = document.getElementById('scan-status');
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const file = document.getElementById('scan-file').files[0];
    const date = document.getElementById('scan-date').value;
    if (!file || !date) return;
    status.textContent = 'envoi du scan…';
    try {
      const r = await fetch(`/portail/formateur/sessions/${window.SESSION_ID}/emargement/scan?date=${encodeURIComponent(date)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) },
        body: file,
      });
      if (r.ok) {
        status.textContent = `✅ scan déposé (${file.name}) — rechargez la page pour le voir dans la liste.`;
        form.reset();
        setTimeout(() => location.reload(), 800);
      } else {
        const j = await r.json().catch(() => ({}));
        status.textContent = `❌ ${j.error || 'erreur lors du dépôt'}`;
      }
    } catch (e) {
      status.textContent = '❌ erreur réseau lors du dépôt';
    }
  });
  document.querySelectorAll('.scan-del').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Supprimer ce scan ?')) return;
      const r = await fetch(`/portail/formateur/sessions/${window.SESSION_ID}/emargement/scan/${btn.dataset.id}`, { method: 'DELETE' });
      if (r.ok) location.reload();
      else alert('Suppression impossible (droits insuffisants ?).');
    });
  });
});
