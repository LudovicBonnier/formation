'use strict';
/** Journal de tracabilité : connexions, créations, inscriptions, annulations, prises d'identité... */
const db = require('./db/database');

async function log(req, action, entity, entityId, detail) {
  try {
    await db.run(
      `INSERT INTO audit_logs (user_id, user_email, action, entity, entity_id, detail, ip, user_agent) VALUES (?,?,?,?,?,?,?,?)`,
      [
        req.user ? req.user.id : null,
        req.user ? req.user.email : (req.body && req.body.email ? String(req.body.email) : null),
        action,
        entity || null,
        entityId != null ? String(entityId) : null,
        detail ? JSON.stringify(detail) : null,
        (req.headers['x-forwarded-for'] || req.ip || '').toString().slice(0, 45),
        String(req.headers['user-agent'] || '').slice(0, 255),
      ]
    );
  } catch (e) {
    console.error('[audit] écriture impossible :', e.message);
  }
}

module.exports = { log };
