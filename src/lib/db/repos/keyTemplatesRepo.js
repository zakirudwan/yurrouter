// Templat kunci API (Fase C item 28+30) — satu skema aturan yang
// diterapkan ke banyak key. Aturan = JSON skema v1 yang sama dengan
// routingRules per key (lihat keyRules.js).
import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

function rowToTemplate(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    rules: parseJson(row.rules, {}) || {},
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listKeyTemplates() {
  const db = await getAdapter();
  return db.all(`SELECT * FROM keyTemplates ORDER BY name ASC`).map(rowToTemplate);
}

export async function getKeyTemplateByName(name) {
  if (!name) return null;
  const db = await getAdapter();
  return rowToTemplate(db.get(`SELECT * FROM keyTemplates WHERE name = ?`, [name]));
}

export async function getKeyTemplateById(id) {
  const db = await getAdapter();
  return rowToTemplate(db.get(`SELECT * FROM keyTemplates WHERE id = ?`, [id]));
}

export async function createKeyTemplate(name, rules) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const row = { id: uuidv4(), name, rules: rules || {}, createdAt: now, updatedAt: now };
  db.run(
    `INSERT INTO keyTemplates(id, name, rules, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?)`,
    [row.id, row.name, stringifyJson(row.rules), row.createdAt, row.updatedAt]
  );
  return rowToTemplate(db.get(`SELECT * FROM keyTemplates WHERE id = ?`, [row.id]));
}

export async function updateKeyTemplate(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM keyTemplates WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToTemplate(row), ...data };
    db.run(
      `UPDATE keyTemplates SET name = ?, rules = ?, updatedAt = ? WHERE id = ?`,
      [merged.name, stringifyJson(merged.rules || {}), new Date().toISOString(), id]
    );
    result = rowToTemplate(db.get(`SELECT * FROM keyTemplates WHERE id = ?`, [id]));
  });
  return result;
}

export async function deleteKeyTemplate(id) {
  const db = await getAdapter();
  const res = db.run(`DELETE FROM keyTemplates WHERE id = ?`, [id]);
  return (res?.changes ?? 0) > 0;
}
