'use strict';
const express = require('express');
const db = require('../db/database');
const { requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(requireRole('formateur', 'backoffice', 'admin'));

// ---------- Mes sessions ----------
router.get('/', async (req, res) => {
  const isBO = ['backoffice', 'admin'].includes(req.user.role);
  const sessions = isBO
    ? await db.all(`SELECT s.*, f.titre AS formation_titre, u.nom AS formateur_nom, u.prenom AS formateur_prenom,
         (SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite') AS inscrits
       FROM sessions s JOIN formations f ON f.id=s.formation_id LEFT JOIN users u ON u.id=s.formateur_id
       ORDER BY s.date_debut DESC`)
    : await db.all(`SELECT s.*, f.titre AS formation_titre,
         (SELECT COUNT(*) FROM inscriptions i WHERE i.session_id=s.id AND i.statut='inscrite') AS inscrits
       FROM sessions s JOIN formations f ON f.id=s.formation_id
       WHERE s.formateur_id=? ORDER BY s.date_debut DESC`, [req.user.id]);
  res.render('formateur/accueil', { titre: 'Mes sessions', sessions, isBO });
});

// ---------- Feuille d'émargement ----------
router.get('/sessions/:id/emargement', async (req, res) => {
  const s = await db.get(`SELECT s.*, f.titre AS formation_titre FROM sessions s JOIN formations f ON f.id=s.formation_id WHERE s.id=?`, [req.params.id]);
  if (!s) return res.status(404).render('error', { code: 404, message: 'Session introuvable' });
  if (s.formateur_id !== req.user.id && !['backoffice', 'admin'].includes(req.user.role)) {
    return res.status(403).render('error', { code: 403, message: 'Cette session ne vous est pas attribuée.' });
  }
  const inscrits = await db.all(`SELECT i.id AS inscription_id, u.id AS user_id, u.nom, u.prenom, u.email, u.plateforme, u.etablissement
    FROM inscriptions i JOIN users u ON u.id=i.user_id WHERE i.session_id=? AND i.statut='inscrite' ORDER BY u.nom, u.prenom`, [s.id]);
  const date = (req.query.date || new Date().toISOString().slice(0, 10));
  const emargements = await db.all(`SELECT user_id, present, signature FROM emargements WHERE session_id=? AND date=?`, [s.id, date]);
  const map = {};
  emargements.forEach(e => { map[e.user_id] = e; });
  const scans = await db.all(`SELECT sc.id, sc.date, sc.filename, sc.mime, sc.created_at, u.prenom AS up_prenom, u.nom AS up_nom
    FROM session_scans sc LEFT JOIN users u ON u.id=sc.uploaded_by
    WHERE sc.session_id=? ORDER BY sc.date DESC, sc.id DESC`, [s.id]);
  res.render('formateur/emargement', { titre: 'Émargement', s, inscrits, date, map, scans, today: new Date().toISOString().slice(0, 10) });
});

// ---------- Export PDF de la feuille d'émargement (Qualiopi) ----------
router.get('/sessions/:id/emargement/pdf', async (req, res) => {
  const PDFDocument = require('pdfkit');
  const s = await db.get(`SELECT s.*, f.titre AS formation_titre, f.organisme, u.nom AS formateur_nom, u.prenom AS formateur_prenom
    FROM sessions s JOIN formations f ON f.id=s.formation_id LEFT JOIN users u ON u.id=s.formateur_id WHERE s.id=?`, [req.params.id]);
  if (!s) return res.status(404).render('error', { code: 404, message: 'Session introuvable' });
  if (s.formateur_id !== req.user.id && !['backoffice', 'admin'].includes(req.user.role)) {
    return res.status(403).render('error', { code: 403, message: 'Non autorisé' });
  }
  const date = req.query.date || new Date().toISOString().slice(0, 10);
  const vierge = req.query.vierge === '1'; // feuille vierge : noms seuls, à signer sur papier
  const inscrits = await db.all(`SELECT u.id AS user_id, u.nom, u.prenom, u.email, u.plateforme, u.etablissement
    FROM inscriptions i JOIN users u ON u.id=i.user_id WHERE i.session_id=? AND i.statut='inscrite' ORDER BY u.nom, u.prenom`, [s.id]);
  const em = vierge ? [] : await db.all('SELECT user_id, present, signature FROM emargements WHERE session_id=? AND date=?', [s.id, date]);
  const map = {}; em.forEach(e => { map[e.user_id] = e; });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="emargement-${vierge ? 'vierge-' : ''}session-${s.id}-${date}.pdf"`);
  const doc = new PDFDocument({ size: 'A4', margin: 40 });
  doc.pipe(res);

  const fmt = (d) => { if (!d) return ''; const dt = new Date(d); return isNaN(dt.getTime()) ? String(d).slice(0, 10) : dt.toISOString().slice(0, 10); };

  doc.fontSize(15).text(vierge
    ? "FEUILLE D'ÉMARGEMENT VIERGE — À SIGNER SUR PAPIER"
    : "FEUILLE D'ÉMARGEMENT — FORMATION PROFESSIONNELLE", { align: 'center' });
  doc.moveDown(0.4);
  doc.fontSize(10).text('Organisme certifié Qualiopi : ADAPEI 42');
  doc.text(`Formation : ${s.formation_titre}`);
  doc.text(`Organisme formateur : ${s.organisme || ''}`);
  doc.text(`Dates de la session : ${fmt(s.date_debut)} → ${fmt(s.date_fin)}   Lieu : ${s.lieu || ''}`);
  doc.text(`Formateur : ${s.formateur_prenom || ''} ${s.formateur_nom || ''}`);
  doc.text(`Date d'émargement : ${date}`);
  doc.moveDown();

  const top = doc.y;
  doc.fontSize(9).font('Helvetica-Bold');
  doc.text('Nom', 40, top, { width: 100 });
  doc.text('Prénom', 140, top, { width: 80 });
  doc.text('Établissement', 220, top, { width: 110 });
  doc.text('Présent', 330, top, { width: 45 });
  doc.text('Signature', 385, top, { width: 170 });
  doc.font('Helvetica');
  doc.moveTo(40, top + 13).lineTo(555, top + 13).stroke();
  let y = top + 18;
  for (const i of inscrits) {
    if (y > 720) { doc.addPage(); y = 60; }
    const e = map[i.user_id];
    doc.text(i.nom.toUpperCase(), 40, y, { width: 100 });
    doc.text(i.prenom, 140, y, { width: 80 });
    doc.text(i.etablissement || '', 220, y, { width: 110 });
    doc.text(e && e.present ? 'X' : '', 330, y, { width: 45 });
    if (e && e.signature && e.signature.startsWith('data:image/png;base64,')) {
      try {
        const buf = Buffer.from(e.signature.split(',')[1], 'base64');
        doc.image(buf, 385, y - 4, { fit: [160, 45] });
      } catch (err) { /* signature illisible : ignoree */ }
    }
    y += 50;
    doc.moveTo(40, y - 6).lineTo(555, y - 6).strokeColor('#dddddd').stroke();
  }
  doc.moveDown(2);
  doc.fontSize(8).fillColor('#666666')
     .text(vierge
       ? `Feuille vierge éditée le ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC — formation.adapei42.fr — à imprimer et faire signer physiquement, puis à déposer scannée dans le portail.`
       : `Édité le ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC — formation.adapei42.fr — document généré électroniquement, signatures conservées en base.`, 40, doc.y, { width: 515 });
  doc.end();
});

// ---------- Scan de la feuille signée sur papier ----------
const MIME_BY_EXT = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

async function getSessionOrForbid(req, res) {
  const s = await db.get('SELECT id, formateur_id FROM sessions WHERE id=?', [req.params.id]);
  if (!s) { res.status(404).json({ error: 'Session introuvable' }); return null; }
  if (s.formateur_id !== req.user.id && !['backoffice', 'admin'].includes(req.user.role)) {
    res.status(403).json({ error: 'Non autorisé' }); return null;
  }
  return s;
}

// upload du scan (corps brut octet-stream, nom de fichier en header x-filename)
router.post('/sessions/:id/emargement/scan',
  express.raw({ type: () => true, limit: '30mb' }),
  async (req, res) => {
    const s = await getSessionOrForbid(req, res);
    if (!s) return;
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Fichier vide' });
    const date = (req.query.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    let filename = String(req.headers['x-filename'] || req.query.filename || 'scan').slice(0, 255);
    const ext = ('.' + filename.split('.').pop()).toLowerCase();
    const mime = MIME_BY_EXT[ext] || req.headers['content-type'] || 'application/octet-stream';
    if (!MIME_BY_EXT[ext]) return res.status(400).json({ error: `Format non accepté (${ext || 'inconnu'}) — PDF, PNG, JPG ou WEBP` });
    await db.run(`INSERT INTO session_scans (session_id, date, filename, mime, data, uploaded_by) VALUES (?,?,?,?,?,?)`,
      [s.id, date, filename, mime, req.body, req.user.id]);
    res.json({ ok: true, filename, size: req.body.length });
  });

// téléchargement d'un scan
router.get('/sessions/:id/emargement/scan/:scanId', async (req, res) => {
  const s = await getSessionOrForbid(req, res);
  if (!s) return;
  const sc = await db.get('SELECT filename, mime, data FROM session_scans WHERE id=? AND session_id=?', [req.params.scanId, s.id]);
  if (!sc) return res.status(404).render('error', { code: 404, message: 'Scan introuvable' });
  res.setHeader('Content-Type', sc.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${sc.filename}"`);
  res.send(sc.data);
});

// suppression d'un scan (auteur du dépôt, back-office ou admin)
router.delete('/sessions/:id/emargement/scan/:scanId', async (req, res) => {
  const s = await getSessionOrForbid(req, res);
  if (!s) return;
  const sc = await db.get('SELECT uploaded_by FROM session_scans WHERE id=? AND session_id=?', [req.params.scanId, s.id]);
  if (!sc) return res.status(404).json({ error: 'Scan introuvable' });
  if (sc.uploaded_by !== req.user.id && !['backoffice', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Non autorisé' });
  }
  await db.run('DELETE FROM session_scans WHERE id=? AND session_id=?', [req.params.scanId, s.id]);
  res.json({ ok: true });
});

// ---------- Enregistrer l'émargement (JSON) ----------
router.post('/sessions/:id/emargement', async (req, res) => {
  const s = await db.get('SELECT formateur_id FROM sessions WHERE id=?', [req.params.id]);
  if (!s) return res.status(404).json({ error: 'Session introuvable' });
  if (s.formateur_id !== req.user.id && !['backoffice', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Non autorisé' });
  }
  const { date, lignes } = req.body; // lignes: [{user_id, present, signature}]
  if (!date || !Array.isArray(lignes)) return res.status(400).json({ error: 'Payload invalide' });
  const upsert = db.driver === 'sqlite'
    ? `INSERT INTO emargements (session_id, user_id, date, present, signature, saisi_par)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(session_id, user_id, date) DO UPDATE SET
         present=excluded.present, signature=excluded.signature, saisi_par=excluded.saisi_par, created_at=CURRENT_TIMESTAMP`
    : `INSERT INTO emargements (session_id, user_id, date, present, signature, saisi_par)
       VALUES (?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE present=VALUES(present), signature=VALUES(signature), saisi_par=VALUES(saisi_par), created_at=CURRENT_TIMESTAMP`;
  for (const l of lignes) {
    await db.run(upsert, [req.params.id, l.user_id, date, l.present ? 1 : 0, l.signature || null, req.user.id]);
    // met à jour le statut de l'inscription
    await db.run(`UPDATE inscriptions SET statut=? WHERE session_id=? AND user_id=?`,
      [l.present ? 'presente' : 'absente', req.params.id, l.user_id]);
  }
  res.json({ ok: true, saved: lignes.length });
});

module.exports = router;
