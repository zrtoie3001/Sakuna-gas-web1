const { DamagedTank } = require("../models");
const { Op } = require("sequelize");
const { appendDamagedTank, updateDamagedTankSheet } = require("../services/sheetsService");

async function list(req, res) {
  try {
    const { status, q } = req.query;
    const where = {};
    if (status) where.status = status;
    if (q) where[Op.or] = [
      { brandName: { [Op.iLike]: `%${q}%` } },
      { issue: { [Op.iLike]: `%${q}%` } },
      { tankNumber: { [Op.iLike]: `%${q}%` } },
    ];
    const rows = await DamagedTank.findAll({ where, order: [["reported_at", "DESC"]] });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
}

async function create(req, res) {
  try {
    const { brandName, weightKg, tankNumber, issue, repair, status, note, reportedAt } = req.body;
    const row = await DamagedTank.create({ brandName, weightKg, tankNumber, issue, repair, status: status || "waiting", note, reportedAt: reportedAt || new Date() });
    appendDamagedTank(row).catch(() => {});
    res.status(201).json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
}

async function update(req, res) {
  try {
    const row = await DamagedTank.findByPk(req.params.id);
    if (!row) return res.status(404).json({ error: "not found" });
    await row.update(req.body);
    updateDamagedTankSheet(row).catch(() => {});
    res.json(row);
  } catch (e) { res.status(500).json({ error: e.message }); }
}

async function remove(req, res) {
  try {
    const row = await DamagedTank.findByPk(req.params.id);
    if (!row) return res.status(404).json({ error: "not found" });
    await row.destroy();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

module.exports = { list, create, update, remove };
