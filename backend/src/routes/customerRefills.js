const express = require("express");
const router = express.Router();
const { CustomerRefill, CustomerRefillPayment, sequelize } = require("../models");
const { requireAuth } = require("../middleware/auth");
const { Op } = require("sequelize");

// generate REF-XXXXX
async function genRefNumber() {
  const [[{ nextval }]] = await sequelize.query(`SELECT nextval('customer_refill_seq')`);
  return `REF-${String(nextval).padStart(5, "0")}`;
}

// ── List ──────────────────────────────────────────────────────────────────────
router.get("/", requireAuth, async (req, res) => {
  try {
    const { tab, search, date, page = 1, limit = 50 } = req.query;
    const where = {};

    if (tab === "active")  where.workStatus = { [Op.in]: ["waiting_send", "sent_refill"] };
    else if (tab === "ready") where.workStatus = "tank_returned";
    else if (tab === "done") where[Op.and] = [{ workStatus: "customer_picked" }, { payStatus: "paid" }];

    if (search) {
      where[Op.or] = [
        { customerName: { [Op.iLike]: `%${search}%` } },
        { customerPhone: { [Op.iLike]: `%${search}%` } },
        { refNumber: { [Op.iLike]: `%${search}%` } },
      ];
    }
    if (date) where.receivedAt = date;

    const { rows, count } = await CustomerRefill.findAndCountAll({
      where, include: [{ model: CustomerRefillPayment, as: "payments" }],
      order: [["createdAt", "DESC"]],
      limit: Number(limit), offset: (Number(page) - 1) * Number(limit),
    });
    res.json({ rows, total: count });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Stats (dashboard) ─────────────────────────────────────────────────────────
router.get("/stats", requireAuth, async (req, res) => {
  try {
    const all = await CustomerRefill.findAll({ attributes: ["workStatus", "payStatus", "totalAmount", "paidAmount"] });
    const active  = all.filter(r => ["waiting_send","sent_refill"].includes(r.workStatus)).length;
    const ready   = all.filter(r => r.workStatus === "tank_returned").length;
    const done    = all.filter(r => r.workStatus === "customer_picked" && r.payStatus === "paid").length;
    const unpaidAmt = all.reduce((s, r) => s + (Number(r.totalAmount) - Number(r.paidAmount)), 0);
    res.json({ active, ready, done, total: all.length, unpaidAmt });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Create ────────────────────────────────────────────────────────────────────
router.post("/", requireAuth, async (req, res) => {
  try {
    const { customerName, customerPhone, brandName, weightKg, qty, pricePerTank, note, receivedAt, paidNow, payMethod } = req.body;
    if (!customerName || !brandName || !weightKg || !qty || !pricePerTank)
      return res.status(400).json({ error: "กรุณากรอกข้อมูลให้ครบ" });

    const totalAmount = Number(pricePerTank) * Number(qty);
    const refNumber = await genRefNumber();
    const refill = await CustomerRefill.create({
      refNumber, customerName, customerPhone, brandName,
      weightKg: Number(weightKg), qty: Number(qty),
      pricePerTank: Number(pricePerTank), totalAmount,
      paidAmount: 0,
      workStatus: "waiting_send", payStatus: "unpaid",
      receivedAt: receivedAt || new Date().toISOString().split("T")[0],
      note, createdById: req.user.id, createdByName: req.user.name,
    });

    if (paidNow && Number(paidNow) > 0) {
      await CustomerRefillPayment.create({ refillId: refill.id, amount: Number(paidNow), method: payMethod || "cash" });
      const newPaid = Number(paidNow);
      const payStatus = newPaid >= totalAmount ? "paid" : "partial";
      await refill.update({ paidAmount: newPaid, payStatus });
    }

    const full = await CustomerRefill.findByPk(refill.id, { include: [{ model: CustomerRefillPayment, as: "payments" }] });
    res.status(201).json(full);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Get one ───────────────────────────────────────────────────────────────────
router.get("/:id", requireAuth, async (req, res) => {
  try {
    const r = await CustomerRefill.findByPk(req.params.id, { include: [{ model: CustomerRefillPayment, as: "payments" }] });
    if (!r) return res.status(404).json({ error: "Not found" });
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Update (info + status) ────────────────────────────────────────────────────
router.put("/:id", requireAuth, async (req, res) => {
  try {
    const r = await CustomerRefill.findByPk(req.params.id);
    if (!r) return res.status(404).json({ error: "Not found" });
    const allowed = ["customerName","customerPhone","brandName","weightKg","qty","pricePerTank","totalAmount","note",
                     "workStatus","payStatus","receivedAt","sentAt","returnedAt","pickedAt"];
    const patch = {};
    for (const k of allowed) if (req.body[k] !== undefined) patch[k] = req.body[k];
    // auto-set dates on status change
    if (patch.workStatus === "sent_refill"    && !r.sentAt     && !patch.sentAt)     patch.sentAt     = new Date().toISOString().split("T")[0];
    if (patch.workStatus === "tank_returned"  && !r.returnedAt && !patch.returnedAt) patch.returnedAt = new Date().toISOString().split("T")[0];
    if (patch.workStatus === "customer_picked"&& !r.pickedAt   && !patch.pickedAt)   patch.pickedAt   = new Date().toISOString().split("T")[0];
    await r.update(patch);
    const full = await CustomerRefill.findByPk(r.id, { include: [{ model: CustomerRefillPayment, as: "payments" }] });
    res.json(full);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Add payment ───────────────────────────────────────────────────────────────
router.post("/:id/payment", requireAuth, async (req, res) => {
  try {
    const r = await CustomerRefill.findByPk(req.params.id);
    if (!r) return res.status(404).json({ error: "Not found" });
    const { amount, method, note } = req.body;
    if (!amount || Number(amount) <= 0) return res.status(400).json({ error: "จำนวนเงินไม่ถูกต้อง" });
    await CustomerRefillPayment.create({ refillId: r.id, amount: Number(amount), method: method || "cash", note });
    const newPaid = Number(r.paidAmount) + Number(amount);
    const payStatus = newPaid >= Number(r.totalAmount) ? "paid" : "partial";
    await r.update({ paidAmount: newPaid, payStatus });
    const full = await CustomerRefill.findByPk(r.id, { include: [{ model: CustomerRefillPayment, as: "payments" }] });
    res.json(full);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Delete ────────────────────────────────────────────────────────────────────
router.delete("/:id", requireAuth, async (req, res) => {
  try {
    const r = await CustomerRefill.findByPk(req.params.id);
    if (!r) return res.status(404).json({ error: "Not found" });
    await r.destroy();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
