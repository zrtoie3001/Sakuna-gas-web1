const { Customer, DeliveryAddress, Order, Brand, Product, CustomerLocation } = require("../models");
const { Op } = require("sequelize");

async function getOrCreateCustomer(req, res) {
  const { lineUserId } = req.params;
  let customer = await Customer.findOne({
    where: { lineUserId },
    include: [{ model: DeliveryAddress, as: "addresses" }],
  });
  if (!customer) return res.json(null);

  const recentOrders = await Order.findAll({
    where: { customerId: customer.id },
    include: [{ model: Brand, as: "brand" }, { model: Product, as: "product" }],
    order: [["createdAt", "DESC"]],
    limit: 5,
  });

  res.json({ ...customer.toJSON(), recentOrders });
}

async function addAddress(req, res) {
  const { lineUserId } = req.params;
  const customer = await Customer.findOne({ where: { lineUserId } });
  if (!customer) return res.status(404).json({ error: "Customer not found" });

  const { label, address, lat, lng, isDefault } = req.body;
  if (isDefault) await DeliveryAddress.update({ isDefault: false }, { where: { customerId: customer.id } });
  const addr = await DeliveryAddress.create({ customerId: customer.id, label, address, lat, lng, isDefault });
  res.status(201).json(addr);
}

async function getAddresses(req, res) {
  const customer = await Customer.findOne({ where: { lineUserId: req.params.lineUserId } });
  if (!customer) return res.json([]);
  const addresses = await DeliveryAddress.findAll({ where: { customerId: customer.id }, order: [["isDefault", "DESC"], ["createdAt", "DESC"]] });
  res.json(addresses);
}

// Admin: list customers — aggregated from orders table
async function listCustomers(req, res) {
  try {
    const { page = 1, limit = 20, search } = req.query;
    const { sequelize: seq } = require("../config/database");
    const { QueryTypes } = require("sequelize");
    const offset = (parseInt(page) - 1) * parseInt(limit);

    const replacements = { limit: parseInt(limit), offset };
    const searchSqlAddr = search
      ? `AND (customer_name ILIKE :q OR customer_phone ILIKE :q OR delivery_address ILIKE :q)`
      : "";
    if (search) replacements.q = `%${search}%`;

    // Group by (address + phone + name) all 3 — same address but different phone or name = different customer
    const addrKey  = `LOWER(REGEXP_REPLACE(TRIM(delivery_address), '\\s+', ' ', 'g'))`;
    const phoneKey = `LOWER(TRIM(COALESCE(NULLIF(TRIM(customer_phone),''), '')))`;
    const nameKey  = `LOWER(TRIM(COALESCE(NULLIF(NULLIF(TRIM(customer_name),''),'ลูกค้าหน้าร้าน'), '')))`;
    const groupKey = `${addrKey} || '|' || ${phoneKey} || '|' || ${nameKey}`;

    const rows = await seq.query(
      `SELECT
         ${groupKey} AS id,
         MAX(TRIM(delivery_address)) AS "lastAddress",
         MAX(NULLIF(NULLIF(TRIM(customer_name),''),'ลูกค้าหน้าร้าน')) AS name,
         MAX(NULLIF(TRIM(customer_phone),'')) AS phone,
         COUNT(id) AS "totalOrders",
         MAX(created_at) AS "lastOrderAt"
       FROM orders
       WHERE status != 'cancelled'
         AND NULLIF(TRIM(delivery_address),'') IS NOT NULL
         ${searchSqlAddr}
       GROUP BY ${groupKey}
       ORDER BY MAX(created_at) DESC
       LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT }
    );

    const [countRow] = await seq.query(
      `SELECT COUNT(*) AS total FROM (
         SELECT ${groupKey}
         FROM orders
         WHERE status != 'cancelled'
           AND NULLIF(TRIM(delivery_address),'') IS NOT NULL
           ${searchSqlAddr}
         GROUP BY ${groupKey}
       ) sub`,
      { replacements: search ? { q: `%${search}%` } : {}, type: QueryTypes.SELECT }
    );

    res.json({
      customers: rows.map(r => ({
        id: r.id,
        name: r.name,
        phone: r.phone,
        totalOrders: parseInt(r.totalOrders),
        lastOrderAt: r.lastOrderAt,
        lastAddress: r.lastAddress,
        addresses: [],
        pictureUrl: null,
      })),
      total: parseInt(countRow?.total || 0),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

// Admin: orders for a customer looked up by address + phone/name combination
async function getCustomerOrdersByPhone(req, res) {
  try {
    const { phone, name, address } = req.query;
    if (!phone && !name && !address) return res.json({ customer: null, orders: [] });

    const { sequelize: seq } = require("../config/database");
    const { QueryTypes } = require("sequelize");

    const addrNorm = `LOWER(REGEXP_REPLACE(TRIM(delivery_address), '\\s+', ' ', 'g'))`;
    const phoneNorm = `LOWER(TRIM(COALESCE(NULLIF(TRIM(customer_phone),''), NULLIF(NULLIF(TRIM(customer_name),''),'ลูกค้าหน้าร้าน'), '')))`;

    let whereClause = `status != 'cancelled'`;
    const replacements = {};

    const addrNormExpr  = `LOWER(REGEXP_REPLACE(TRIM(delivery_address), '\\s+', ' ', 'g'))`;
    const phoneNormExpr = `LOWER(TRIM(COALESCE(NULLIF(TRIM(customer_phone),''), '')))`;
    const nameNormExpr  = `LOWER(TRIM(COALESCE(NULLIF(NULLIF(TRIM(customer_name),''),'ลูกค้าหน้าร้าน'), '')))`;

    if (address) {
      whereClause += ` AND ${addrNormExpr} = :addrKey`;
      replacements.addrKey = address.toLowerCase().replace(/\s+/g, ' ').trim();
    }
    if (phone) {
      whereClause += ` AND ${phoneNormExpr} = :phoneKey`;
      replacements.phoneKey = phone.toLowerCase().trim();
    }
    if (name) {
      whereClause += ` AND ${nameNormExpr} = :nameKey`;
      replacements.nameKey = name.toLowerCase().replace(/\s+/g, ' ').trim();
    }

    const rows = await seq.query(
      `SELECT o.id, o.order_number AS "orderNumber", o.note, o.qty, o.total,
        o.is_paid AS "isPaid", o.status, o.payment_method AS "paymentMethod",
        o.customer_name AS "customerName", o.customer_phone AS "customerPhone",
        o.delivery_address AS "deliveryAddress", o.created_at AS "createdAt",
        p.name AS "product_name", p.kg AS "product_kg",
        b.name AS "brand_name"
       FROM orders o
       LEFT JOIN products p ON o.product_id = p.id
       LEFT JOIN brands b ON o.brand_id = b.id
       WHERE ${whereClause}
       ORDER BY o.created_at DESC
       LIMIT 200`,
      { replacements, type: QueryTypes.SELECT }
    );

    const orders = rows.map(r => ({
      ...r,
      product: r.product_name ? { name: r.product_name, kg: r.product_kg } : null,
      brand: r.brand_name ? { name: r.brand_name } : null,
    }));

    res.json({ orders });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

// Admin: delete customer — clears delivery_address on all matching orders so they won't appear in list
async function deleteCustomer(req, res) {
  try {
    const { address } = req.body;
    if (!address) return res.status(400).json({ error: "address required" });
    const { sequelize: seq } = require("../config/database");
    const { QueryTypes } = require("sequelize");
    await seq.query(
      `UPDATE orders SET delivery_address = NULL
       WHERE LOWER(REGEXP_REPLACE(TRIM(delivery_address),'\\s+',' ','g')) = LOWER(REGEXP_REPLACE(TRIM(:address),'\\s+',' ','g'))
         AND status != 'cancelled'`,
      { replacements: { address }, type: QueryTypes.UPDATE }
    );
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

// Admin: update customer contact info across all matching orders
async function updateCustomerContact(req, res) {
  try {
    const { oldAddress, oldPhone, newName, newPhone, newAddress } = req.body;
    if (!oldAddress) return res.status(400).json({ error: "oldAddress required" });

    const { sequelize: seq } = require("../config/database");
    const { QueryTypes } = require("sequelize");

    // Build WHERE clause matching the customer's (address, phone) group key
    const normOld = `LOWER(REGEXP_REPLACE(TRIM(delivery_address),'\\s+',' ','g')) = LOWER(REGEXP_REPLACE(TRIM(:oldAddress),'\\s+',' ','g'))`;
    const phoneMatch = oldPhone
      ? `AND COALESCE(NULLIF(TRIM(customer_phone),''),'') = :oldPhone`
      : `AND COALESCE(NULLIF(TRIM(customer_phone),''),'') = ''`;

    const setClauses = [];
    const replacements = { oldAddress, oldPhone: oldPhone || "" };
    if (newName !== undefined) { setClauses.push(`customer_name = :newName`); replacements.newName = newName || null; }
    if (newPhone !== undefined) { setClauses.push(`customer_phone = :newPhone`); replacements.newPhone = newPhone || null; }
    if (newAddress !== undefined) { setClauses.push(`delivery_address = :newAddress`); replacements.newAddress = newAddress || null; }
    if (!setClauses.length) return res.status(400).json({ error: "Nothing to update" });

    const [, meta] = await seq.query(
      `UPDATE orders SET ${setClauses.join(", ")}
       WHERE ${normOld} ${phoneMatch} AND status != 'cancelled'`,
      { replacements, type: QueryTypes.UPDATE }
    );

    res.json({ updated: meta });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

async function getCustomerNote(req, res) {
  try {
    const { address, phone = "" } = req.query;
    if (!address) return res.json({ note: "" });
    const { sequelize: seq } = require("../config/database");
    const { QueryTypes } = require("sequelize");
    const addrKey = address.toLowerCase().replace(/\s+/g, " ").trim();
    const [row] = await seq.query(
      `SELECT note FROM customer_notes WHERE address_key = :addrKey AND phone = :phone LIMIT 1`,
      { replacements: { addrKey, phone: phone || "" }, type: QueryTypes.SELECT }
    );
    res.json({ note: row?.note || "" });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

async function upsertCustomerNote(req, res) {
  try {
    const { address, phone = "", note } = req.body;
    if (!address) return res.status(400).json({ error: "address required" });
    const { sequelize: seq } = require("../config/database");
    const { QueryTypes } = require("sequelize");
    const addrKey = address.toLowerCase().replace(/\s+/g, " ").trim();
    await seq.query(
      `INSERT INTO customer_notes (address_key, phone, note, updated_at)
       VALUES (:addrKey, :phone, :note, NOW())
       ON CONFLICT (address_key, phone) DO UPDATE SET note = :note, updated_at = NOW()`,
      { replacements: { addrKey, phone: phone || "", note: note || "" }, type: QueryTypes.INSERT }
    );
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

async function getCustomerOrders(req, res) {
  const customer = await Customer.findByPk(req.params.id);
  if (!customer) return res.status(404).json({ error: "Not found" });
  const orders = await Order.findAll({
    where: { customerId: customer.id },
    include: [{ model: Brand, as: "brand" }, { model: Product, as: "product" }],
    order: [["createdAt", "DESC"]],
  });
  res.json({ customer, orders });
}

// ── Location helpers ──────────────────────────────────────────────────────────

async function getLocationByContact(req, res) {
  const { phone, address, customerId } = req.query;
  if (!customerId && !phone && !address) return res.json(null);

  // Try each identifier in order: customerId → phone → address
  const attempts = [];
  if (customerId) attempts.push({ customerId });
  if (phone) attempts.push({ customerPhone: phone });
  if (address) attempts.push({ customerAddress: address });

  for (const where of attempts) {
    const loc = await CustomerLocation.findOne({ where, order: [["updatedAt", "DESC"]] });
    if (loc) return res.json(loc);
  }
  res.json(null);
}

async function saveLocation(req, res) {
  const { customerId, customerPhone, customerAddress, latitude, longitude,
    locationName, addressText, locationNote, locationAccuracy, source } = req.body;
  if (!latitude || !longitude) return res.status(400).json({ error: "ต้องระบุ latitude และ longitude" });

  const createdBy     = req.user?.id;
  const createdByName = req.user?.name || "admin";

  // Upsert: update existing or create new per phone or address
  const where = customerId ? { customerId } : customerPhone ? { customerPhone } : customerAddress ? { customerAddress } : null;
  if (!where) return res.status(400).json({ error: "ต้องระบุ customerId, customerPhone หรือ customerAddress" });

  const [loc, created] = await CustomerLocation.findOrCreate({
    where,
    defaults: { customerId, customerPhone, customerAddress, latitude, longitude,
      locationName, addressText, locationNote,
      locationAccuracy: locationAccuracy || "EXACT",
      source: source || "STAFF_LOCATION",
      createdBy, createdByName, isDefault: true },
  });

  if (!created) {
    await loc.update({ latitude, longitude, locationName, addressText, locationNote,
      locationAccuracy: locationAccuracy || loc.locationAccuracy,
      source: source || "STAFF_LOCATION",
      createdBy, createdByName,
      ...(customerAddress && { customerAddress }),
    });
  }
  res.json(loc);
}

async function updateLocation(req, res) {
  const loc = await CustomerLocation.findByPk(req.params.locId);
  if (!loc) return res.status(404).json({ error: "Not found" });
  await loc.update(req.body);
  res.json(loc);
}

async function deleteLocation(req, res) {
  const loc = await CustomerLocation.findByPk(req.params.locId);
  if (!loc) return res.status(404).json({ error: "Not found" });
  await loc.destroy();
  res.json({ ok: true });
}

async function todayDeliveryLocations(req, res) {
  const { sequelize: seq } = require("../config/database");
  const { QueryTypes } = require("sequelize");

  const tz = "Asia/Bangkok";
  const todayStart = new Date(new Date().toLocaleDateString("en-CA", { timeZone: tz }) + "T00:00:00+07:00");
  const todayEnd   = new Date(new Date().toLocaleDateString("en-CA", { timeZone: tz }) + "T23:59:59+07:00");

  const { User } = require("../models");
  const orders = await Order.findAll({
    where: {
      createdAt: { [Op.between]: [todayStart, todayEnd] },
      status: { [Op.notIn]: ["cancelled"] },
    },
    attributes: ["id", "orderNumber", "customerName", "customerPhone", "deliveryAddress",
      "deliveryLat", "deliveryLng", "status", "isPaid", "total", "driverId"],
    include: [{ model: User, as: "driver", attributes: ["id", "name"], required: false }],
    order: [["createdAt", "ASC"]],
  });

  // Enrich with saved locations by phone
  const phones = [...new Set(orders.map(o => o.customerPhone).filter(Boolean))];
  const locs = phones.length
    ? await CustomerLocation.findAll({ where: { customerPhone: { [Op.in]: phones } } })
    : [];
  const locByPhone = new Map(locs.map(l => [l.customerPhone, l]));

  const result = orders.map(o => {
    const json = o.toJSON();
    const saved = locByPhone.get(o.customerPhone);
    return {
      ...json,
      driverName: json.driver?.name ?? null,
      savedLat: saved?.latitude ?? null,
      savedLng: saved?.longitude ?? null,
      locationName: saved?.locationName ?? null,
      locationNote: saved?.locationNote ?? null,
      locationAccuracy: saved?.locationAccuracy ?? null,
      hasLocation: !!(saved || (o.deliveryLat && o.deliveryLng)),
    };
  });
  res.json(result);
}

// Called after creating an order — if existing customer info changed, update all their orders
async function updateContactFromOrder(req, res) {
  try {
    const { origPhone, origAddress, origName, newPhone, newAddress, newName } = req.body;
    // Must have at least one lookup key
    if (!origPhone && !origAddress) return res.json({ updated: 0 });
    // Must have at least one change
    const hasChange =
      (newPhone !== undefined && newPhone !== origPhone) ||
      (newAddress !== undefined && newAddress !== origAddress) ||
      (newName !== undefined && newName !== origName);
    if (!hasChange) return res.json({ updated: 0 });

    const { sequelize: seq } = require("../config/database");
    const { QueryTypes } = require("sequelize");

    // Build WHERE: match ALL provided fields together (AND) to avoid overwriting unrelated orders
    const replacements = {};
    const whereParts = [];
    if (origName) {
      whereParts.push(`LOWER(TRIM(COALESCE(customer_name,''))) = LOWER(TRIM(:origName))`);
      replacements.origName = origName.trim();
    }
    if (origPhone) {
      whereParts.push(`COALESCE(NULLIF(TRIM(customer_phone),''),'') = :origPhone`);
      replacements.origPhone = origPhone.trim();
    }
    if (origAddress) {
      whereParts.push(`LOWER(REGEXP_REPLACE(TRIM(delivery_address),'\\s+',' ','g')) = LOWER(REGEXP_REPLACE(TRIM(:origAddress),'\\s+',' ','g'))`);
      replacements.origAddress = origAddress.trim();
    }
    if (!whereParts.length) return res.json({ updated: 0 });
    // Never touch store-front orders (หน้าร้าน) — they're not customer records
    const whereClause = whereParts.join(" AND ") + ` AND COALESCE(delivery_address,'') != 'หน้าร้าน'`;

    const setClauses = [];
    if (newName    !== undefined) { setClauses.push(`customer_name    = :newName`);    replacements.newName    = newName    || null; }
    if (newPhone   !== undefined) { setClauses.push(`customer_phone   = :newPhone`);   replacements.newPhone   = newPhone   || null; }
    if (newAddress !== undefined) { setClauses.push(`delivery_address = :newAddress`); replacements.newAddress = newAddress || null; }
    if (!setClauses.length) return res.json({ updated: 0 });

    const [, meta] = await seq.query(
      `UPDATE orders SET ${setClauses.join(", ")} WHERE (${whereClause}) AND status != 'cancelled'`,
      { replacements, type: QueryTypes.UPDATE }
    );
    res.json({ updated: meta });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

// Find nearby pinned locations with similar address text
async function nearbyLocations(req, res) {
  try {
    const { address } = req.query;
    if (!address || address.trim().length < 4) return res.json([]);

    const { sequelize: seq } = require("../config/database");
    const { QueryTypes } = require("sequelize");

    // Extract meaningful words (length >= 3, skip short room/floor tokens)
    const skipWords = new Set(["ห้อง","ชั้น","เลขที่","ตึก","อาคาร","ซอย","ถนน","แขวง","เขต","กทม","กรุงเทพ","และ","หรือ","the","at"]);
    const words = address.split(/[\s,/\-]+/)
      .map(w => w.replace(/[^฀-๿a-zA-Z0-9]/g, "").trim())
      .filter(w => w.length >= 3 && !/^\d+$/.test(w) && !skipWords.has(w));

    if (!words.length) return res.json([]);

    // Build similarity conditions — address contains any meaningful word
    const conditions = words.map((_, i) => `customer_address ILIKE :w${i}`).join(" OR ");
    const replacements = {};
    words.forEach((w, i) => { replacements[`w${i}`] = `%${w}%`; });

    const rows = await seq.query(
      `SELECT DISTINCT ON (customer_address) id, customer_address AS "customerAddress",
        customer_phone AS "customerPhone", latitude, longitude, location_name AS "locationName"
       FROM customer_locations
       WHERE customer_address IS NOT NULL AND customer_address != :addr AND (${conditions})
       ORDER BY customer_address, updated_at DESC
       LIMIT 5`,
      { replacements: { ...replacements, addr: address.trim() }, type: QueryTypes.SELECT }
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
}

module.exports = { getOrCreateCustomer, addAddress, getAddresses, listCustomers, getCustomerOrders, getCustomerOrdersByPhone, updateCustomerContact, updateContactFromOrder, deleteCustomer, getCustomerNote, upsertCustomerNote, getLocationByContact, saveLocation, updateLocation, deleteLocation, todayDeliveryLocations, nearbyLocations };
