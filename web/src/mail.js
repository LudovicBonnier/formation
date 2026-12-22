'use strict';
/**
 * Envoi d'emails de notification (SMTP via nodemailer).
 * Si SMTP_HOST n'est pas configure, les emails sont logues en console
 * (mode developpement / recette sans relais SMTP).
 */
const nodemailer = require('nodemailer');
const db = require('./db/database');

let transporter = null;
if (process.env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === '1',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    // Relais interne avec certificat auto-signe : SMTP_TLS_REJECT_UNAUTHORIZED=0
    tls: { rejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== '0' },
  });
}

async function sendMail({ to, subject, text }) {
  const from = process.env.MAIL_FROM || 'formation@adapei42.fr';
  if (!to) return;
  if (!transporter) {
    console.log(`[mail:log] TO=${to} | ${subject}\n${text}`);
    return;
  }
  await transporter.sendMail({ from, to, subject, text });
  console.log(`[mail] envoye a ${to} : ${subject}`);
}

async function emailsOfRole(role) {
  const rows = await db.all('SELECT email FROM users WHERE role=? AND actif=1', [role]);
  return rows.map((r) => r.email);
}

// Nouveau vœu déposé -> manager du salarié + back-office
async function notifyNouveauVoeu(voeuId) {
  const v = await db.get(`SELECT v.*, u.email AS user_email, u.prenom AS user_prenom, u.nom AS user_nom, u.manager_id, f.titre AS formation_titre
    FROM voeux v JOIN users u ON u.id=v.user_id LEFT JOIN formations f ON f.id=v.formation_id WHERE v.id=?`, [voeuId]);
  if (!v) return;
  const dest = new Set(await emailsOfRole('backoffice'));
  if (v.manager_id) {
    const m = await db.get('SELECT email FROM users WHERE id=?', [v.manager_id]);
    if (m) dest.add(m.email);
  }
  const sujet = `💌 Nouveau vœu de formation — ${v.user_prenom} ${v.user_nom}`;
  const texte = `${v.user_prenom} ${v.user_nom} (${v.user_email}) a déposé un vœu pour la formation « ${v.formation_titre || '—'} ».\nCommentaire : ${v.commentaire || '—'}\nConnectez-vous au portail manager : ${process.env.BASE_URL || ''}/portail/manager/`;
  for (const to of dest) await sendMail({ to, subject: sujet, text: texte }).catch((e) => console.error('[mail] echec:', e.message));
}

// Vœu traité (validé/refusé) -> salarié
async function notifyVoeuTraite(voeuId) {
  const v = await db.get(`SELECT v.*, u.email AS user_email, u.prenom AS user_prenom, u.nom AS user_nom, f.titre AS formation_titre
    FROM voeux v JOIN users u ON u.id=v.user_id LEFT JOIN formations f ON f.id=v.formation_id WHERE v.id=?`, [voeuId]);
  if (!v) return;
  await sendMail({
    to: v.user_email,
    subject: `💌 Votre vœu de formation a été ${v.statut === 'valide' ? 'validé ✅' : 'refusé ❌'}`,
    text: `Bonjour ${v.user_prenom},\nvotre vœu pour « ${v.formation_titre || '—'} » est ${v.statut}.\nRéponse : ${v.reponse || '—'}\n${process.env.BASE_URL || ''}/portail/salarie/voeux`,
  }).catch((e) => console.error('[mail] echec:', e.message));
}

// Nouvelle inscription -> salarié (+ son manager)
async function notifyInscription(sessionId, userId) {
  const s = await db.get(`SELECT s.date_debut, s.date_fin, s.lieu, f.titre AS formation_titre FROM sessions s JOIN formations f ON f.id=s.formation_id WHERE s.id=?`, [sessionId]);
  const u = await db.get('SELECT email, prenom, nom, manager_id FROM users WHERE id=?', [userId]);
  if (!s || !u) return;
  const fmt = (d) => { const dt = new Date(d); return isNaN(dt.getTime()) ? String(d).slice(0, 10) : dt.toISOString().slice(0, 10); };
  const sujet = `📅 Inscription confirmée — ${s.formation_titre}`;
  const texte = `Bonjour ${u.prenom},\nvous êtes inscrit(e) à la formation « ${s.formation_titre} ».\nDates : ${fmt(s.date_debut)} → ${fmt(s.date_fin)} — Lieu : ${s.lieu || 'à confirmer'}\n${process.env.BASE_URL || ''}/portail/salarie/`;
  const dest = new Set([u.email]);
  if (u.manager_id) {
    const m = await db.get('SELECT email FROM users WHERE id=?', [u.manager_id]);
    if (m) dest.add(m.email);
  }
  for (const to of dest) await sendMail({ to, subject: sujet, text: texte }).catch((e) => console.error('[mail] echec:', e.message));
}

module.exports = { sendMail, notifyNouveauVoeu, notifyVoeuTraite, notifyInscription };
