const { MaintenanceCost } = require("../models");
const { Op } = require("sequelize");
const { appendMaintenanceCost } = require("../services/sheetsService");

async function list(req, res) {
  try {
    const { category, q, from, to } = req.query;
    const where = {};
    if (category) where.category = category;
    if (from || to) {
      where.costDate = {};
      if (from) where.costDate[Op.gte] = from;
      if (to) where.costDate[Op.lte] = to;
    }
    if (q) where[Op.or] = [
      { description: { [Op.iLike]: `%${q}%` } },
      { category: { [Op.iLike]: `%${q}%` } },
    ];
    const rows = await MaintenanceCost.findAll({ where, order: [["cost_date", "DESC"], ["created_at", "DESC"]] });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
}

async function create(req, res) {
  try {
    const { category, description, qty, unit, unitPrice, stockQty, note, costDate } = req.body;
    const total = (Number(qty) || 1) * (Number(unitPrice) || 0);
    const row = await MaintenanceCost.create({
      category, description, qty: qty || 1, unit, unitPrice: unitPrice || 0,
      total, stockQty: stockQty || 0, note, costDate: costDate || new Date().toISOString().slice(0, 10),
    });
    appendMaintenanceCost(row).catch(() => {});
    res.status(201).json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
}

async function update(req, res) {
  try {
    const row = await MaintenanceCost.findByPk(req.params.id);
    if (!row) return res.status(404).json({ error: "not found" });
    if (req.body.qty !== undefined || req.body.unitPrice !== undefined) {
      req.body.total = (Number(req.body.qty ?? row.qty) || 1) * (Number(req.body.unitPrice ?? row.unitPrice) || 0);
    }
    await row.update(req.body);
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
}

async function remove(req, res) {
  try {
    const row = await MaintenanceCost.findByPk(req.params.id);
    if (!row) return res.status(404).json({ error: "not found" });
    await row.destroy();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

module.exports = { list, create, update, remove };
