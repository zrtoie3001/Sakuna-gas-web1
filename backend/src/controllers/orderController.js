const { Op } = require("sequelize");
const { v4: uuid } = require("uuid");
const { Order, Customer, DeliveryAddress, Brand, Product, DiscountCode, OrderStatusLog, DeliveryZone, ProductZonePrice, User } = require("../models");
const { getDeliveryInfo } = require("../services/mapsService");
const { sendOrderConfirmation, sendStatusUpdate, notifyAdminNewOrder } = require("../services/lineService");
const { isOpen, getNextOpenTime } = require("../utils/businessHours");
const { appendOrder, updateOrderStatus, syncStockToSheet, deleteOrderFromSheet } = require("../services/sheetsService");

// สยาม + ยูนิค ใช้ถังร่วมกัน — deduct จากยี่ห้อที่มีสต็อก
const SHARED_BRANDS = ["สยาม", "ยูนิค"];
async function deductStock(GasStock, brandName, weightKg, qty, field = "hasGas") {
  const wkg = Number(weightKg);
  const addEmpty = field === "hasGas"; // ขายถังมีแก๊ส → เพิ่มถังเปล่า
  if (SHARED_BRANDS.includes(brandName)) {
    const { Op } = require("sequelize");
    const stocks = await GasStock.findAll({ where: { brandName: { [Op.in]: SHARED_BRANDS }, weightKg: wkg }, order: [[field, "DESC"]] });
    let remaining = qty;
    for (const s of stocks) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Number(s[field]));
      if (take > 0) {
        const updates = { [field]: Number(s[field]) - take };
        if (addEmpty) updates.emptyTank = Number(s.emptyTank || 0) + take;
        await s.update(updates);
        remaining -= take;
      }
    }
    if (remaining > 0) throw new Error(`สต็อก ${brandName} ${weightKg}กก. ไม่พอ`);
  } else {
    const stock = await GasStock.findOne({ where: { brandName, weightKg: wkg } });
    if (!stock || Number(stock[field]) < qty) throw new Error(`สต็อก ${brandName} ${weightKg}กก. ไม่พอ`);
    const updates = { [field]: Number(stock[field]) - qty };
    if (addEmpty) updates.emptyTank = Number(stock.emptyTank || 0) + qty;
    await stock.update(updates);
  }
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function pointInPolygon(lat, lng, coords) {
  let inside = false;
  for (let i = 0, j = coords.length - 1; i < coords.length; j = i++) {
    const xi = coords[i].lat, yi = coords[i].lng;
    const xj = coords[j].lat, yj = coords[j].lng;
    if (((yi > lng) !== (yj > lng)) && (lat < (xj - xi) * (lng - yi) / (yj - yi) + xi))
      inside = !inside;
  }
  return inside;
}

function generateOrderNumber() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  const rand = String(Math.floor(Math.random() * 9000) + 1000);
  return `SKG${d.getFullYear().toString().slice(-2)}${pad(d.getMonth()+1)}${pad(d.getDate())}${rand}`;
}

async function generateUniqueOrderNumber() {
  const { Order } = require("../models");
  for (let i = 0; i < 10; i++) {
    const num = generateOrderNumber();
    const exists = await Order.findOne({ where: { orderNumber: num }, attributes: ["id"] });
    if (!exists) return num;
  }
  throw new Error("ไม่สามารถสร้างเลขออเดอร์ได้ กรุณาลองใหม่");
}

// ── Customer: create order ────────────────────────────────────────────────────
async function createOrder(req, res) { try {
  const {
    lineUserId, brandId, productId, qty, customerName, customerPhone,
    deliveryLat, deliveryLng, deliveryAddress,
    paymentMethod, discountCode: codeStr, note,
    unitPrice: unitPriceOverride,  // admin can override price
    channel, orderDate,
  } = req.body;

  // Validate product
  const product = await Product.findByPk(productId);
  if (!product || !product.isActive) return res.status(400).json({ error: "Product not found" });

  const brand = await Brand.findByPk(brandId);
  if (!brand || !brand.isActive) return res.status(400).json({ error: "Brand not found" });

  // Distance & zone (skip when admin creates order without coordinates)
  let distanceKm = 0, zone = null, deliveryFee = 0;
  if (deliveryLat && deliveryLng) {
    const info = await getDeliveryInfo(deliveryLat, deliveryLng);
    distanceKm = info.distanceKm;
    deliveryFee = distanceKm > 3 ? 10 : 0;
    const lat = Number(deliveryLat), lng = Number(deliveryLng);
    const zones = await DeliveryZone.findAll({ where: { isActive: true } });
    zones.sort((a, b) => (a.maxKm == null ? 1 : b.maxKm == null ? -1 : a.maxKm - b.maxKm));
    // Polygon zones first
    for (const z of zones) {
      if (z.polygonCoords) {
        try {
          const coords = JSON.parse(z.polygonCoords);
          if (pointInPolygon(lat, lng, coords)) { zone = z; break; }
        } catch {}
      }
    }
    // Distance zones fallback
    if (!zone) {
      for (const z of zones) {
        if (!z.polygonCoords && !z.centerLat && z.maxKm && distanceKm <= z.maxKm) { zone = z; break; }
      }
    }
    if (!zone) return res.status(400).json({ error: "ที่อยู่อยู่นอกพื้นที่จัดส่ง" });
  } else {
    // Admin-created order: use first distance zone as default
    zone = (await DeliveryZone.findOne({ where: { isActive: true, centerLat: null }, order: [["maxKm", "ASC"]] })) || { name: "admin" };
  }

  // Price — admin can override, otherwise use homePrice
  const unitPrice = unitPriceOverride ? Number(unitPriceOverride) : Number(product.homePrice);

  const subtotal = unitPrice * qty;

  // Discount
  let discountAmount = 0;
  let discountCodeRecord = null;
  if (codeStr) {
    discountCodeRecord = await DiscountCode.findOne({
      where: { code: codeStr.toUpperCase(), isActive: true },
    });
    if (!discountCodeRecord) return res.status(400).json({ error: "โค้ดส่วนลดไม่ถูกต้อง" });
    if (discountCodeRecord.expiresAt && new Date() > discountCodeRecord.expiresAt)
      return res.status(400).json({ error: "โค้ดหมดอายุแล้ว" });
    if (discountCodeRecord.maxUses && discountCodeRecord.usedCount >= discountCodeRecord.maxUses)
      return res.status(400).json({ error: "โค้ดถูกใช้ครบแล้ว" });
    if (subtotal < Number(discountCodeRecord.minOrderAmount))
      return res.status(400).json({ error: `ยอดขั้นต่ำ ฿${discountCodeRecord.minOrderAmount}` });
    if (discountCodeRecord.allowedProducts?.length && !discountCodeRecord.allowedProducts.includes(productId))
      return res.status(400).json({ error: "โค้ดนี้ใช้ได้เฉพาะบางสินค้าเท่านั้น" });

    discountAmount = discountCodeRecord.type === "percent"
      ? Math.round(subtotal * discountCodeRecord.value / 100)
      : Math.min(Number(discountCodeRecord.value), subtotal);
  }

  const total = subtotal + deliveryFee - discountAmount;

  // Upsert customer (lineUserId may be absent for admin-created orders)
  let customer = null;
  if (lineUserId) {
    customer = await Customer.findOne({ where: { lineUserId } });
    if (!customer) {
      const count = await Customer.count();
      customer = await Customer.create({ lineUserId, name: customerName, phone: customerPhone, customerNumber: `C${String(count + 1).padStart(3, "0")}` });
    } else {
      await customer.update({ name: customerName, phone: customerPhone, totalOrders: customer.totalOrders + 1 });
    }
  } else if (customerPhone) {
    customer = await Customer.findOne({ where: { phone: customerPhone } });
    if (!customer) {
      const count = await Customer.count();
      customer = await Customer.create({ name: customerName || "ลูกค้าทั่วไป", phone: customerPhone, customerNumber: `C${String(count + 1).padStart(3, "0")}` });
    }
  }

  // Save address (only if customer record exists)
  if (customer && deliveryAddress) {
    const existingAddr = await DeliveryAddress.findOne({
      where: { customerId: customer.id, address: deliveryAddress },
    });
    if (!existingAddr) {
      await DeliveryAddress.create({
        customerId: customer.id,
        address: deliveryAddress,
        lat: deliveryLat,
        lng: deliveryLng,
      });
    }
  }

  const offHours = !isOpen();

  const order = await Order.create({
    orderNumber: await generateUniqueOrderNumber(),
    customerId: customer?.id || null,
    brandId,
    productId,
    qty,
    unitPrice,
    subtotal,
    deliveryFee,
    discountAmount,
    total,
    discountCodeId: discountCodeRecord?.id,
    customerName,
    customerPhone,
    deliveryAddress,
    deliveryLat,
    deliveryLng,
    distanceKm,
    zone: zone.name,
    paymentMethod,
    note,
    channel: channel || (lineUserId ? "line" : "admin"),
    createdById: req.user?.id || null,
    createdByName: req.user?.name || null,
    ...(orderDate && { createdAt: new Date(orderDate), updatedAt: new Date(orderDate) }),
  });

  // Increment discount usage
  if (discountCodeRecord) {
    await discountCodeRecord.increment("usedCount");
  }

  // Fetch full order with associations
  const fullOrder = await Order.findByPk(order.id, {
    include: [{ model: Brand, as: "brand" }, { model: Product, as: "product" }],
  });

  // Notify
  if (lineUserId) {
    sendOrderConfirmation(lineUserId, fullOrder).catch(() => {});
    notifyAdminNewOrder(fullOrder).catch(() => {});
  }
  appendOrder(fullOrder).catch(() => {});
  syncStockToSheet().catch(() => {});

  res.status(201).json({ order: fullOrder });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

// ── Get single order (customer track) ─────────────────────────────────────────
async function getOrderById(req, res) {
  const order = await Order.findByPk(req.params.id, {
    include: [
      { model: Brand, as: "brand" },
      { model: Product, as: "product" },
      { model: OrderStatusLog, as: "statusLogs", order: [["createdAt", "ASC"]] },
    ],
  });
  if (!order) return res.status(404).json({ error: "Order not found" });
  res.json(order);
}

// ── Admin: list orders ────────────────────────────────────────────────────────
async function listOrders(req, res) {
  const { status, date, page = 1, limit = 20, unpaid, source, q } = req.query;
  const andClauses = [];
  if (status) andClauses.push({ status });
  if (q) {
    const like = `%${q}%`;
    andClauses.push({ [Op.or]: [
      { customerName: { [Op.iLike]: like } },
      { customerPhone: { [Op.iLike]: like } },
      { deliveryAddress: { [Op.iLike]: like } },
      { orderNumber: { [Op.iLike]: like } },
    ]});
  }
  if (source === "walkin") {
    andClauses.push({ [Op.or]: [
      { channel: "walk-in" },
      { [Op.and]: [{ channel: null }, { note: { [Op.like]: "__walkin:%" } }, { note: { [Op.notLike]: "__phone_walkin:%" } }] },
    ]});
  } else if (source === "phone") {
    andClauses.push({ [Op.or]: [
      { channel: "phone" },
      { channel: "line" },
      { [Op.and]: [{ channel: null }, { note: { [Op.like]: "__phone_walkin:%" } }] },
      { [Op.and]: [{ channel: null }, { note: null }] },
      { [Op.and]: [{ channel: null }, { note: { [Op.notLike]: "__walkin:%" } }] },
    ]});
  }
  if (unpaid === "1") {
    andClauses.push({ isPaid: false });
    andClauses.push({ status: { [Op.ne]: "cancelled" } });
    const since = new Date(); since.setDate(since.getDate() - 30); since.setHours(0,0,0,0);
    const today = new Date(); today.setHours(0,0,0,0);
    andClauses.push({ createdAt: { [Op.between]: [since, today] } });
  } else if (date) {
    const start = new Date(date); start.setHours(0, 0, 0, 0);
    const end   = new Date(date); end.setHours(23, 59, 59, 999);
    andClauses.push({ [Op.or]: [
      { createdAt: { [Op.between]: [start, end] } },
      { scheduledDate: date },
    ]});
  }
  const where = andClauses.length ? { [Op.and]: andClauses } : {};
  const { rows, count } = await Order.findAndCountAll({
    where,
    include: [
      { model: Brand, as: "brand" },
      { model: Product, as: "product" },
      { model: Customer, as: "customer" },
      { model: User, as: "driver", attributes: ["id", "name"], required: false },
    ],
    order: [["createdAt", "DESC"]],
    limit: parseInt(limit),
    offset: (page - 1) * parseInt(limit),
  });
  res.json({ orders: rows, total: count, page: parseInt(page), pages: Math.ceil(count / limit) });
}

// ── Admin/Driver: update status ───────────────────────────────────────────────
async function updateStatus(req, res) {
  const { status, note } = req.body;
  const order = await Order.findByPk(req.params.id, {
    include: [
      { model: Brand, as: "brand" },
      { model: Product, as: "product" },
      { model: Customer, as: "customer" },
      { model: User, as: "driver", attributes: ["id", "name"], required: false },
    ],
  });
  if (!order) return res.status(404).json({ error: "Order not found" });

  if (req.user.role === "driver" && !["out_for_delivery", "delivered"].includes(status))
    return res.status(403).json({ error: "Driver cannot set this status" });

  const prevStatus = order.status;
  const updateData = { status };
  if (status === "delivered" && !order.deliveredAt) updateData.deliveredAt = new Date();
  await order.update(updateData);
  await OrderStatusLog.create({ orderId: order.id, status, note, changedBy: req.user.id });

  // ── ตัดสต็อกตอน delivered (เฉพาะออเดอร์ที่ยังไม่ได้ตัด และไม่ใช่ parent ที่ถูก split แล้ว) ──
  if (status === "delivered" && prevStatus !== "delivered" && !order.stockDeducted && !order.isSplit) {
    try {
      const { GasStock } = require("../models");
      const n = order.note || "";
      if (n.startsWith("__walkin:") || n.startsWith("__phone_walkin:")) {
        const walkin = JSON.parse(n.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]);
        if (walkin.type === "mixed" && Array.isArray(walkin.items)) {
          for (const it of walkin.items) {
            const q = Number(it.qty) || 1;
            if (it.type === "gas") await deductStock(GasStock, it.brandName, Number(it.weightKg), q, "hasGas").catch(() => {});
            else if (it.type === "new_tank") await deductStock(GasStock, it.brandName, Number(it.weightKg), q, "newTank").catch(() => {});
          }
        } else if (walkin.type === "gas") {
          await deductStock(GasStock, walkin.brandName, Number(walkin.weightKg), Number(walkin.qty) || 1, "hasGas").catch(() => {});
        } else if (walkin.type === "new_tank") {
          await deductStock(GasStock, walkin.brandName, Number(walkin.weightKg), Number(walkin.qty) || 1, "newTank").catch(() => {});
        }
      } else if (order.productId) {
        const { Product: Prod, Brand: B } = require("../models");
        const prod = await Prod.findByPk(order.productId, { include: [{ model: B, as: "brand" }] });
        if (prod) await deductStock(GasStock, prod.brand?.name, Number(prod.kg), Number(order.qty) || 1, "hasGas").catch(() => {});
      }
      await order.update({ stockDeducted: true });
    } catch (e) { console.error("Stock deduct error:", e.message); }
    syncStockToSheet().catch(() => {});
  }

  // ── คืนสต็อกเมื่อยกเลิก (เฉพาะออเดอร์ที่ตัดสต็อกไปแล้ว) ──
  if (status === "cancelled" && prevStatus !== "cancelled" && order.stockDeducted) {
    try {
      const { GasStock, Equipment } = require("../models");
      const n = order.note || "";
      if (n.startsWith("__walkin:") || n.startsWith("__phone_walkin:")) {
        const walkin = JSON.parse(n.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]);
        if (walkin.type === "mixed" && Array.isArray(walkin.items)) {
          for (const it of walkin.items) {
            const q = Number(it.qty) || 1;
            if (it.type === "gas") {
              const stock = await GasStock.findOne({ where: { brandName: it.brandName, weightKg: Number(it.weightKg) } });
              if (stock) await stock.update({ hasGas: stock.hasGas + q });
            } else if (it.type === "new_tank") {
              const stock = await GasStock.findOne({ where: { brandName: it.brandName, weightKg: Number(it.weightKg) } });
              if (stock) await stock.update({ newTank: stock.newTank + q });
            } else if (it.type === "equipment" && it.equipId) {
              const eq = await Equipment.findByPk(it.equipId);
              if (eq) await eq.update({ qty: eq.qty + q });
            }
          }
        } else if (walkin.type === "gas") {
          const stock = await GasStock.findOne({ where: { brandName: walkin.brandName, weightKg: Number(walkin.weightKg) } });
          if (stock) await stock.update({ hasGas: stock.hasGas + (Number(walkin.qty) || 1) });
        } else if (walkin.type === "new_tank") {
          const stock = await GasStock.findOne({ where: { brandName: walkin.brandName, weightKg: Number(walkin.weightKg) } });
          if (stock) await stock.update({ newTank: stock.newTank + (Number(walkin.qty) || 1) });
        }
      } else if (order.productId) {
        const { Product: Prod } = require("../models");
        const prod = await Prod.findByPk(order.productId, { include: [{ model: require("../models").Brand, as: "brand" }] });
        if (prod) {
          const stock = await GasStock.findOne({ where: { brandName: prod.brand?.name, weightKg: Number(prod.kg) } });
          if (stock) await stock.update({ hasGas: stock.hasGas + (Number(order.qty) || 1) });
        }
      }
      await order.update({ stockDeducted: false });
    } catch (e) { console.error("Stock restore error:", e.message); }
    syncStockToSheet().catch(() => {});
  }

  // ── un-cancel: ตัดสต็อกคืน (เฉพาะออเดอร์ที่สต็อกถูกคืนไปแล้ว) ──
  if (prevStatus === "cancelled" && status !== "cancelled" && !order.stockDeducted && !order.isSplit) {
    try {
      const { GasStock } = require("../models");
      const n = order.note || "";
      if (n.startsWith("__walkin:") || n.startsWith("__phone_walkin:")) {
        const walkin = JSON.parse(n.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]);
        if (walkin.type === "mixed" && Array.isArray(walkin.items)) {
          for (const it of walkin.items) {
            const q = Number(it.qty) || 1;
            if (it.type === "gas") await deductStock(GasStock, it.brandName, Number(it.weightKg), q, "hasGas").catch(() => {});
            else if (it.type === "new_tank") await deductStock(GasStock, it.brandName, Number(it.weightKg), q, "newTank").catch(() => {});
          }
        } else if (walkin.type === "gas") {
          await deductStock(GasStock, walkin.brandName, Number(walkin.weightKg), Number(walkin.qty) || 1, "hasGas").catch(() => {});
        } else if (walkin.type === "new_tank") {
          await deductStock(GasStock, walkin.brandName, Number(walkin.weightKg), Number(walkin.qty) || 1, "newTank").catch(() => {});
        }
      } else if (order.productId) {
        const { Product: Prod, Brand: B } = require("../models");
        const prod = await Prod.findByPk(order.productId, { include: [{ model: B, as: "brand" }] });
        if (prod) await deductStock(GasStock, prod.brand?.name, Number(prod.kg), Number(order.qty) || 1, "hasGas").catch(() => {});
      }
      await order.update({ stockDeducted: true });
    } catch (e) { console.error("Stock re-deduct error:", e.message); }
    appendOrder(order).catch(() => {});
    syncStockToSheet().catch(() => {});
  }

  // Auto-create debt when delivered and not yet paid
  if (status === "delivered" && prevStatus !== "delivered") {
    try {
      const { Debt } = require("../models");
      const alreadyHasDebt = await Debt.findOne({ where: { orderId: order.id } });
      if (!alreadyHasDebt && !order.isPaid && !order.parentOrderId) {
        await Debt.create({
          customerName:  order.customerName || "ลูกค้าทั่วไป",
          customerPhone: order.customerPhone || null,
          type:          "money",
          amount:        Number(order.total) || 0,
          note:          `ออเดอร์ ${order.orderNumber}`,
          orderId:       order.id,
          isPaid:        false,
        });
      }
    } catch (e) { console.error("Auto-debt error:", e.message); }
  }

  // LINE notification
  if (order.customer?.lineUserId) {
    sendStatusUpdate(order.customer.lineUserId, order, status).catch(() => {});
  }
  updateOrderStatus(order).catch(() => {});

  res.json(order);
}

// ── Admin: split order into sub-orders per driver ─────────────────────────────
async function splitOrder(req, res) {
  try {
    const { splits } = req.body; // [{ driverId, qty }, ...]
    if (!Array.isArray(splits) || splits.length < 2)
      return res.status(400).json({ error: "ต้องแยกอย่างน้อย 2 ส่วน" });

    const order = await Order.findByPk(req.params.id, {
      include: [
        { model: Brand, as: "brand" },
        { model: Product, as: "product" },
        { model: User, as: "driver", attributes: ["id", "name"], required: false },
      ],
    });
    if (!order) return res.status(404).json({ error: "Order not found" });
    if (order.isSplit) return res.status(400).json({ error: "ออเดอร์นี้ถูกแยกแล้ว" });
    if (order.parentOrderId) return res.status(400).json({ error: "ไม่สามารถแยกออเดอร์ย่อยได้" });
    if (order.status === "cancelled") return res.status(400).json({ error: "ออเดอร์ถูกยกเลิกแล้ว" });

    const totalQty = splits.reduce((s, sp) => s + (Number(sp.qty) || 0), 0);
    if (totalQty !== Number(order.qty))
      return res.status(400).json({ error: `จำนวนรวม (${totalQty}) ต้องเท่ากับออเดอร์เดิม (${order.qty})` });

    const drivers = await User.findAll({ where: { id: splits.map(s => s.driverId) }, attributes: ["id", "name"] });
    const driverMap = Object.fromEntries(drivers.map(d => [d.id, d]));

    // สร้าง sub-orders
    const subOrders = [];
    for (const sp of splits) {
      const driver = driverMap[sp.driverId];
      if (!driver) return res.status(400).json({ error: `ไม่พบ driver: ${sp.driverId}` });
      const q = Number(sp.qty);
      const sub = await Order.create({
        orderNumber: await generateUniqueOrderNumber(),
        parentOrderId: order.id,
        customerId: order.customerId,
        brandId: order.brandId,
        productId: order.productId,
        driverId: driver.id,
        qty: q,
        unitPrice: order.unitPrice,
        subtotal: 0,
        deliveryFee: 0,
        discountAmount: 0,
        total: 0, // ราคารวมอยู่ที่ออเดอร์แม่
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        deliveryAddress: order.deliveryAddress,
        deliveryLat: order.deliveryLat,
        deliveryLng: order.deliveryLng,
        paymentMethod: order.paymentMethod,
        note: order.note,
        channel: order.channel,
        status: "preparing",
        stockDeducted: false,
        createdById: req.user.id,
        createdByName: req.user.name,
      });
      sub.driver = driver;
      updateOrderStatus(sub).catch(() => {});
      await OrderStatusLog.create({ orderId: sub.id, status: "preparing", changedBy: req.user.id });
      subOrders.push({ ...sub.toJSON(), driver: driver.toJSON() });
    }

    // ทำเครื่องหมาย parent ว่าถูก split แล้ว + ลบ driverId ออก
    await order.update({ isSplit: true, driverId: null });

    res.json({ parent: order, subOrders });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

// ── Driver: accept order ──────────────────────────────────────────────────────
async function acceptOrder(req, res) {
  const order = await Order.findByPk(req.params.id);
  if (!order) return res.status(404).json({ error: "Not found" });
  if (order.status !== "pending") return res.status(400).json({ error: "Order already taken" });
  await order.update({ driverId: req.user.id, status: "preparing" });
  await OrderStatusLog.create({ orderId: order.id, status: "preparing", changedBy: req.user.id });
  // อัปเดต Sheets พร้อมชื่อ driver
  order.driver = req.user;
  updateOrderStatus(order).catch(() => {});
  res.json(order);
}

// ── Walk-in sale: create order record ────────────────────────────────────────
async function createWalkinOrder(req, res) {
  try {
    const { type, customerName, customerPhone, paymentMethod, note,
            brandName, weightKg, qty, price, items,
            cartItems,  // new: mixed cart
            deliveryAddress: customAddress, orderStatus,
            source, scheduledDate, orderDate } = req.body;
    // prefix แยก หน้าร้าน vs โทรสั่ง/LINE
    const PREFIX = source === "phone" ? "__phone_walkin:" : "__walkin:";

    const { GasStock, Equipment, EquipmentSale } = require("../models");
    let total = 0;
    let walkinNote = note || "";
    let totalQty = 1;

    // ── Mixed cart (multiple items) ───────────────────────────────────────────
    if (type === "mixed" && cartItems && cartItems.length) {
      const noteItems = [];
      for (const it of cartItems) {
        const q = Number(it.qty) || 1;
        const p = Number(it.price) || 0;
        if (it.type === "gas") {
          const wkg = Number(it.weightKg);
          if (!isNaN(wkg)) {
            try { await deductStock(GasStock, it.brandName, wkg, q, "hasGas"); }
            catch (err) { return res.status(400).json({ error: err.message }); }
          }
        } else if (it.type === "new_tank") {
          const wkg = Number(it.weightKg);
          if (!isNaN(wkg)) {
            try { await deductStock(GasStock, it.brandName, wkg, q, "newTank"); }
            catch (err) { return res.status(400).json({ error: err.message }); }
          }
        } else if (it.type === "equipment") {
          const eq = await Equipment.findByPk(it.equipId);
          if (!eq) return res.status(400).json({ error: `ไม่พบสินค้า: ${it.name}` });
          if (eq.qty < q) return res.status(400).json({ error: `สต็อก ${it.name} ไม่พอ` });
          await eq.update({ qty: eq.qty - q });
          await EquipmentSale.create({ equipmentId: eq.id, qty: q, salePrice: p, note: note || null });
        } else if (it.type === "tank_exchange") {
          const wkg = Number(it.weightKg);
          if (!isNaN(wkg)) {
            try { await deductStock(GasStock, it.brandName, wkg, q, "newTank"); }
            catch (err) { return res.status(400).json({ error: err.message }); }
          }
        }
        // refill_service: no stock deduction
        total += p * q;
        noteItems.push({ ...it, qty: q, price: p });
      }
      walkinNote = `${PREFIX}${JSON.stringify({ type: "mixed", items: noteItems })}` + (note ? `\n${note}` : "");
      // refill_service และ tank_exchange ไม่นับจำนวนถัง
      const countableTypes = ["gas", "new_tank"];
      totalQty = cartItems.filter(it => countableTypes.includes(it.type)).reduce((s, it) => s + (Number(it.qty) || 1), 0);

    // ── Single gas ────────────────────────────────────────────────────────────
    } else if (type === "gas") {
      const q = Number(qty) || 1;
      if (!brandName || !weightKg) return res.status(400).json({ error: "กรุณาเลือกยี่ห้อและน้ำหนัก" });
      try { await deductStock(GasStock, brandName, Number(weightKg), q, "hasGas"); }
      catch (err) { return res.status(400).json({ error: err.message }); }
      total = Number(price) * q; totalQty = q;
      walkinNote = `${PREFIX}${JSON.stringify({ type: "gas", brandName, weightKg, qty: q, unitPrice: Number(price) })}` + (note ? `\n${note}` : "");

    // ── Single new tank ───────────────────────────────────────────────────────
    } else if (type === "new_tank") {
      const q = Number(qty) || 1;
      if (!brandName || !weightKg) return res.status(400).json({ error: "กรุณาเลือกยี่ห้อและน้ำหนัก" });
      try { await deductStock(GasStock, brandName, Number(weightKg), q, "newTank"); }
      catch (err) { return res.status(400).json({ error: err.message }); }
      total = Number(price) * q; totalQty = q;
      walkinNote = `${PREFIX}${JSON.stringify({ type: "new_tank", brandName, weightKg, qty: q, unitPrice: Number(price) })}` + (note ? `\n${note}` : "");

    // ── Refill service (ฝากเติมแก๊ส) — no stock deduction ───────────────────
    } else if (type === "refill_service") {
      if (!brandName || !weightKg) return res.status(400).json({ error: "กรุณาเลือกยี่ห้อและน้ำหนัก" });
      const q = Number(qty) || 1;
      total = Number(price) * q; totalQty = 0; // ไม่นับจำนวนถัง
      walkinNote = `${PREFIX}${JSON.stringify({ type: "refill_service", brandName, weightKg, qty: q, unitPrice: Number(price) })}` + (note ? `\n${note}` : "");

    // ── Tank exchange (เทิร์นถัง) — deduct newTank ────────────────────────────
    } else if (type === "tank_exchange") {
      if (!brandName || !weightKg) return res.status(400).json({ error: "กรุณาเลือกยี่ห้อและน้ำหนัก" });
      const q = Number(qty) || 1;
      try { await deductStock(GasStock, brandName, Number(weightKg), q, "newTank"); }
      catch (err) { return res.status(400).json({ error: err.message }); }
      total = Number(price) * q; totalQty = 0; // ไม่นับจำนวนถัง
      walkinNote = `${PREFIX}${JSON.stringify({ type: "tank_exchange", brandName, weightKg, qty: q, unitPrice: Number(price) })}` + (note ? `\n${note}` : "");

    // ── Equipment only ────────────────────────────────────────────────────────
    } else {
      if (!items || !items.length) return res.status(400).json({ error: "กรุณาเลือกสินค้า" });
      for (const it of items) {
        const eq = await Equipment.findByPk(it.id);
        if (!eq) return res.status(400).json({ error: `ไม่พบสินค้า: ${it.name}` });
        if (eq.qty < it.qty) return res.status(400).json({ error: `สต็อก ${it.name} ไม่พอ` });
        const itQty = Number(it.qty); const itPrice = Number(it.price);
        await eq.update({ qty: eq.qty - itQty });
        await EquipmentSale.create({ equipmentId: eq.id, qty: itQty, salePrice: itPrice, note: note || null });
        total += itPrice * itQty;
      }
      walkinNote = `${PREFIX}${JSON.stringify({ type: "equipment", items })}` + (note ? `\n${note}` : "");
    }

    const resolvedChannel = source === "phone" ? "phone" : "walk-in";
    // walkin = delivered immediately; phone/LINE order = pending (รอรับงาน)
    const finalStatus = orderStatus || (source === "phone" ? "pending" : "delivered");
    // orderDate is a date-only string (YYYY-MM-DD) — attach current time so it's not midnight UTC
    let tsOverride = null;
    if (orderDate) {
      const now = new Date();
      tsOverride = new Date(`${orderDate}T${String(now.getHours()).padStart(2,"0")}:${String(now.getMinutes()).padStart(2,"0")}:${String(now.getSeconds()).padStart(2,"0")}`);
    }
    const deliveredAt = finalStatus === "delivered" ? (tsOverride || new Date()) : null;
    // walkin orders deduct stock at creation — mark as already deducted to prevent double-deduction on status change
    const walkinStockDeducted = !["equipment"].includes(type);

    let customer = null;
    if (customerPhone) {
      customer = await Customer.findOne({ where: { phone: customerPhone } });
      if (!customer) {
        const count = await Customer.count();
        customer = await Customer.create({
          name: customerName || "ลูกค้าทั่วไป",
          phone: customerPhone,
          customerNumber: `C${String(count + 1).padStart(3, "0")}`,
        });
      }
    }

    const order = await Order.create({
      orderNumber: await generateUniqueOrderNumber(),
      customerId: customer?.id || null,
      customerName: customerName || null,
      customerPhone: customerPhone || null,
      deliveryAddress: customAddress || (source === "walkin" ? "หน้าร้าน" : null),
      paymentMethod: paymentMethod || "cash",
      qty: totalQty,
      unitPrice: total,
      subtotal: total,
      deliveryFee: 0,
      discountAmount: 0,
      total,
      note: walkinNote,
      status: finalStatus,
      scheduledDate: scheduledDate || null,
      channel: resolvedChannel,
      createdById: req.user?.id || null,
      createdByName: req.user?.name || null,
      deliveredAt,
      stockDeducted: walkinStockDeducted,
      ...(tsOverride && { createdAt: tsOverride, updatedAt: tsOverride }),
    });

    appendOrder(order, walkinNote).catch(() => {});
    syncStockToSheet().catch(() => {});
    res.status(201).json(order);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

// ── Admin: update order fields ────────────────────────────────────────────────
function parseWalkinItems(note) {
  if (!note) return [];
  if (!note.startsWith("__walkin:") && !note.startsWith("__phone_walkin:")) return [];
  try {
    const w = JSON.parse(note.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]);
    if (w.type === "mixed" && Array.isArray(w.items)) return w.items;
    return [w];
  } catch { return []; }
}

async function updateOrder(req, res) {
  try {
    const order = await Order.findByPk(req.params.id);
    if (!order) return res.status(404).json({ error: "Not found" });

    const { customerName, customerPhone, deliveryAddress, qty, unitPrice, total, note, paymentMethod, status } = req.body;
    const updates = {};
    if (customerName   !== undefined) updates.customerName   = customerName;
    if (customerPhone  !== undefined) updates.customerPhone  = customerPhone;
    if (deliveryAddress !== undefined) updates.deliveryAddress = deliveryAddress;
    if (note           !== undefined) updates.note           = note;
    if (paymentMethod  !== undefined) updates.paymentMethod  = paymentMethod;
    if (status         !== undefined) updates.status         = status;
    if (qty            !== undefined) updates.qty            = Number(qty);
    if (unitPrice      !== undefined) updates.unitPrice      = Number(unitPrice);
    if (total          !== undefined) updates.total          = Number(total);
    if (req.body.scheduledDate !== undefined) updates.scheduledDate = req.body.scheduledDate || null;
    else if (qty !== undefined && unitPrice !== undefined && total === undefined) {
      updates.subtotal = Number(qty) * Number(unitPrice);
      updates.total    = Number(qty) * Number(unitPrice);
    }

    // Reconcile equipment stock when note changes
    if (note !== undefined && note !== order.note) {
      try {
        const { Equipment, EquipmentSale, GasStock } = require("../models");

        const oldItems = parseWalkinItems(order.note);
        const newItems = parseWalkinItems(note);

        // Restore old equipment stock
        for (const it of oldItems) {
          if (it.type === "equipment" && it.equipId) {
            const eq = await Equipment.findByPk(it.equipId);
            if (eq) await eq.update({ qty: eq.qty + (Number(it.qty) || 1) });
          }
        }

        // Restore old gas/new_tank stock
        for (const it of oldItems) {
          if (it.type === "gas") {
            const stock = await GasStock.findOne({ where: { brandName: it.brandName, weightKg: Number(it.weightKg) } });
            if (stock) await stock.update({ hasGas: stock.hasGas + (Number(it.qty) || 1) });
          } else if (it.type === "new_tank") {
            const stock = await GasStock.findOne({ where: { brandName: it.brandName, weightKg: Number(it.weightKg) } });
            if (stock) await stock.update({ newTank: stock.newTank + (Number(it.qty) || 1) });
          }
        }

        // Deduct new equipment stock
        for (const it of newItems) {
          if (it.type === "equipment" && it.equipId) {
            const eq = await Equipment.findByPk(it.equipId);
            if (!eq) return res.status(400).json({ error: `ไม่พบสินค้า: ${it.name}` });
            if (eq.qty < (Number(it.qty) || 1)) return res.status(400).json({ error: `สต็อก ${it.name || eq.name} ไม่พอ` });
            await eq.update({ qty: eq.qty - (Number(it.qty) || 1) });
            await EquipmentSale.create({ equipmentId: eq.id, qty: Number(it.qty) || 1, salePrice: Number(it.price) || 0, note: `แก้ไขออเดอร์ ${order.orderNumber}` }).catch(() => {});
          }
        }

        // Deduct new gas/new_tank stock
        for (const it of newItems) {
          if (it.type === "gas") {
            const stock = await GasStock.findOne({ where: { brandName: it.brandName, weightKg: Number(it.weightKg) } });
            if (stock) await stock.update({ hasGas: Math.max(0, stock.hasGas - (Number(it.qty) || 1)) });
          } else if (it.type === "new_tank") {
            const stock = await GasStock.findOne({ where: { brandName: it.brandName, weightKg: Number(it.weightKg) } });
            if (stock) await stock.update({ newTank: Math.max(0, stock.newTank - (Number(it.qty) || 1)) });
          }
        }
      } catch (e) { console.error("Stock reconcile error:", e.message); }
    }

    await order.update(updates);
    res.json(order);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

module.exports = { createOrder, getOrderById, listOrders, updateStatus, acceptOrder, createWalkinOrder, updateOrder, splitOrder };
