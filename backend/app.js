require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const path = require("path");
const { sequelize } = require("./src/config/database");
const logger = require("./src/utils/logger");

const app = express();
app.set("trust proxy", 1);

// ── Security & Performance ────────────────────────────────────────────────────
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(compression());

const allowedOrigins = [
  process.env.FRONTEND_URL,
  process.env.ADMIN_URL,
  process.env.DRIVER_URL,
  "https://liff.line.me",
].filter(Boolean);

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.some(o => origin.startsWith(o))) return cb(null, true);
    cb(null, false);
  },
  credentials: true,
}));

app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 1000, standardHeaders: true, legacyHeaders: false }));
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// ── Webhook (ต้อง mount ก่อน express.json เพื่อให้ LINE middleware อ่าน raw body ได้) ──
app.use("/webhook", require("./src/routes/webhook"));

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// ── Routes ────────────────────────────────────────────────────────────────────
app.use("/api/v1/auth",      require("./src/routes/auth"));
app.use("/api/v1/orders",    require("./src/routes/orders"));
app.use("/api/v1/products",  require("./src/routes/products"));
app.use("/api/v1/customers", require("./src/routes/customers"));
app.use("/api/v1/discounts", require("./src/routes/discounts"));
app.use("/api/v1/drivers",   require("./src/routes/drivers"));
app.use("/api/v1/reports",   require("./src/routes/reports"));
app.use("/api/v1/maps",      require("./src/routes/maps"));
app.use("/api/v1/stock",     require("./src/routes/stock"));
app.use("/api/v1/settings",  require("./src/routes/settings"));
app.use("/api/v1/debts",     require("./src/routes/debts"));
app.use("/api/v1/expenses",  require("./src/routes/expenses"));
app.use("/api/v1/payroll",    require("./src/routes/payroll"));
app.use("/api/v1/cash-float", require("./src/routes/cashFloat"));
app.use("/api/v1/customer-refills", require("./src/routes/customerRefills"));
app.use("/api/v1/damaged-tanks",   require("./src/routes/damagedTanks"));
app.use("/api/v1/maintenance-costs", require("./src/routes/maintenanceCosts"));

// ── Health ────────────────────────────────────────────────────────────────────
app.get("/health", (_req, res) => res.json({ status: "ok", ts: new Date() }));

// ── 404 ───────────────────────────────────────────────────────────────────────
app.use((_req, res) => res.status(404).json({ error: "Not found" }));

// ── Global Error Handler ──────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  logger.error(err.message, { stack: err.stack });
  res.status(err.status || 500).json({ error: err.message || "Internal server error" });
});

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;

(async () => {
  try {
    await sequelize.authenticate();
    logger.info("Database connected");
    // sync({ alter }) ถูกปิดใน production เพราะช้าและล็อก table ระหว่าง startup
    if (process.env.NODE_ENV === "development") {
      await sequelize.sync({ alter: true });
    }

    // ── Manual migrations (idempotent) ─────────────────────────────────────────
    await sequelize.query(`ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS force_open BOOLEAN NOT NULL DEFAULT false;`).catch(() => {});
    await sequelize.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;`).catch(() => {});
    await sequelize.query(`
      DO $$ BEGIN
        BEGIN ALTER TYPE enum_users_role ADD VALUE IF NOT EXISTS 'both';
        EXCEPTION WHEN duplicate_object THEN NULL; END;
        BEGIN ALTER TYPE enum_users_role ADD VALUE IF NOT EXISTS 'finance';
        EXCEPTION WHEN duplicate_object THEN NULL; END;
      END $$;
    `).catch(() => {});
    // Convert role column from ENUM to VARCHAR so new roles can be added freely
    await sequelize.query(`ALTER TABLE users ALTER COLUMN role TYPE VARCHAR(20);`).catch(() => {});
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS debts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_name VARCHAR(100) NOT NULL,
        customer_phone VARCHAR(20),
        type VARCHAR(10) NOT NULL DEFAULT 'money',
        amount NUMERIC(10,2) DEFAULT 0,
        tank_qty INTEGER DEFAULT 0,
        tank_desc VARCHAR(100),
        note TEXT,
        is_paid BOOLEAN DEFAULT false,
        paid_at TIMESTAMPTZ,
        tank_returned BOOLEAN DEFAULT false,
        tank_returned_at TIMESTAMPTZ,
        order_id UUID,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `).catch(() => {});
    await sequelize.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_paid BOOLEAN NOT NULL DEFAULT false;`).catch(() => {});
    await sequelize.query(`ALTER TABLE delivery_zones ADD COLUMN IF NOT EXISTS center_lat DECIMAL(10,7);`).catch(() => {});
    await sequelize.query(`ALTER TABLE delivery_zones ADD COLUMN IF NOT EXISTS center_lng DECIMAL(10,7);`).catch(() => {});
    await sequelize.query(`ALTER TABLE delivery_zones ADD COLUMN IF NOT EXISTS radius_km DECIMAL(6,2);`).catch(() => {});
    await sequelize.query(`ALTER TABLE delivery_zones ALTER COLUMN max_km DROP NOT NULL;`).catch(() => {});
    await sequelize.query(`ALTER TABLE delivery_zones ADD COLUMN IF NOT EXISTS min_lat DECIMAL(10,7);`).catch(() => {});
    await sequelize.query(`ALTER TABLE delivery_zones ADD COLUMN IF NOT EXISTS min_lng DECIMAL(10,7);`).catch(() => {});
    await sequelize.query(`ALTER TABLE delivery_zones ADD COLUMN IF NOT EXISTS polygon_coords TEXT;`).catch(() => {});
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS expenses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        type VARCHAR(20) NOT NULL DEFAULT 'other',
        amount NUMERIC(10,2) NOT NULL,
        description TEXT,
        slip_url TEXT,
        created_by UUID,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `).catch(() => {});
    await sequelize.query(`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(100);`).catch(() => {});
    // Convert expenses.type from ENUM to VARCHAR so new types (lift, parcel, collect) work without migration
    await sequelize.query(`ALTER TABLE expenses ALTER COLUMN type TYPE VARCHAR(30);`).catch(() => {});
    // Fix payment_method ENUM to include 'cod'
    await sequelize.query(`ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_method_check;`).catch(() => {});
    await sequelize.query(`ALTER TABLE orders ADD CONSTRAINT orders_payment_method_check CHECK (payment_method IN ('cash','qr','cod'));`).catch(() => {});
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS staff_payments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        staff_name VARCHAR(100) NOT NULL,
        amount NUMERIC(10,2) NOT NULL,
        type VARCHAR(30) NOT NULL DEFAULT 'salary',
        note TEXT,
        slip_url TEXT,
        created_by UUID,
        created_by_name VARCHAR(100),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `).catch(() => {});
    await sequelize.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS scheduled_date DATE;`).catch(() => {});
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS customer_notes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        address_key TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(address_key, phone)
      );
    `).catch(() => {});
    await sequelize.query(`ALTER TABLE gas_stocks ADD COLUMN IF NOT EXISTS new_tank_price DECIMAL(10,2);`).catch(() => {});
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS customer_locations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_id UUID,
        customer_phone VARCHAR(20),
        customer_address TEXT,
        location_name VARCHAR(200),
        latitude DECIMAL(11,8) NOT NULL,
        longitude DECIMAL(11,8) NOT NULL,
        address_text TEXT,
        location_note TEXT,
        location_accuracy VARCHAR(20) DEFAULT 'EXACT',
        source VARCHAR(30) DEFAULT 'STAFF_LOCATION',
        created_by UUID,
        created_by_name VARCHAR(100),
        is_default BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `).catch(() => {});
    // ── New fields: channel, createdById/Name, deliveredAt on orders ──────────
    await sequelize.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS channel VARCHAR(20);`).catch(() => {});
    await sequelize.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by_id UUID;`).catch(() => {});
    await sequelize.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS created_by_name VARCHAR(100);`).catch(() => {});
    await sequelize.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;`).catch(() => {});
    // Backfill delivered_at from updated_at for existing delivered orders
    await sequelize.query(`UPDATE orders SET delivered_at = updated_at WHERE status = 'delivered' AND delivered_at IS NULL;`).catch(() => {});
    // ── customerNumber on customers ───────────────────────────────────────────
    await sequelize.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_number VARCHAR(10);`).catch(() => {});
    // Backfill customerNumber for existing customers that don't have one
    await sequelize.query(`
      UPDATE customers SET customer_number = 'C' || LPAD(row_num::text, 3, '0')
      FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY created_at) AS row_num FROM customers WHERE customer_number IS NULL) sub
      WHERE customers.id = sub.id;
    `).catch(() => {});
    // ── Performance indexes — idempotent
    await sequelize.query(`CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);`).catch(() => {});
    await sequelize.query(`CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);`).catch(() => {});
    await sequelize.query(`CREATE INDEX IF NOT EXISTS idx_orders_payment ON orders(payment_method, is_paid);`).catch(() => {});
    await sequelize.query(`CREATE INDEX IF NOT EXISTS idx_expenses_created_at ON expenses(created_at DESC);`).catch(() => {});
    // ── Customer refills (ฝากเติมแก๊ส) ──────────────────────────────────────────
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS customer_refills (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        ref_number VARCHAR(20) UNIQUE,
        customer_name VARCHAR(100) NOT NULL,
        customer_phone VARCHAR(20),
        brand_name VARCHAR(100) NOT NULL,
        weight_kg DECIMAL(6,2) NOT NULL,
        qty INTEGER NOT NULL DEFAULT 1,
        price_per_tank DECIMAL(10,2) NOT NULL,
        total_amount DECIMAL(10,2) NOT NULL,
        paid_amount DECIMAL(10,2) DEFAULT 0,
        work_status VARCHAR(30) DEFAULT 'waiting_send',
        pay_status VARCHAR(20) DEFAULT 'unpaid',
        received_at DATE,
        sent_at DATE,
        returned_at DATE,
        picked_at DATE,
        note TEXT,
        created_by_id UUID,
        created_by_name VARCHAR(100),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `).catch(() => {});
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS customer_refill_payments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        refill_id UUID NOT NULL REFERENCES customer_refills(id) ON DELETE CASCADE,
        amount DECIMAL(10,2) NOT NULL,
        method VARCHAR(10) DEFAULT 'cash',
        paid_at TIMESTAMPTZ DEFAULT NOW(),
        note TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `).catch(() => {});
    await sequelize.query(`CREATE SEQUENCE IF NOT EXISTS customer_refill_seq START 1;`).catch(() => {});
    // ── Customer history hidden list ──────────────────────────────────────────
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS customer_history_hidden (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_phone VARCHAR(20),
        customer_name VARCHAR(100),
        history_key VARCHAR(255) NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `).catch(() => {});
    // ── Split order & stock tracking ──────────────────────────────────────────
    await sequelize.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS stock_deducted BOOLEAN NOT NULL DEFAULT false;`).catch(() => {});
    await sequelize.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS parent_order_id UUID;`).catch(() => {});
    await sequelize.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_split BOOLEAN NOT NULL DEFAULT false;`).catch(() => {});
    // Backfill: existing non-cancelled orders already had stock deducted at creation
    await sequelize.query(`UPDATE orders SET stock_deducted = true WHERE status != 'cancelled' AND stock_deducted = false AND parent_order_id IS NULL;`).catch(() => {});
    // Add paid_method column to debts
    await sequelize.query(`ALTER TABLE debts ADD COLUMN IF NOT EXISTS paid_method VARCHAR(20);`).catch(() => {});
    // Backfill: create debt records for delivered+unpaid orders that have no debt yet
    await sequelize.query(`
      INSERT INTO debts (id, customer_name, customer_phone, type, amount, note, is_paid, order_id, created_at, updated_at)
      SELECT gen_random_uuid(), o.customer_name, o.customer_phone, 'money', o.total,
             CONCAT('ออเดอร์ ', o.order_number), false, o.id, NOW(), NOW()
      FROM orders o
      WHERE o.status = 'delivered'
        AND o.is_paid = false
        AND o.parent_order_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM debts d WHERE d.order_id = o.id);
    `).catch(() => {});
    // ── Damaged tanks & maintenance costs ────────────────────────────────────
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS damaged_tanks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_name VARCHAR(100),
        weight_kg DECIMAL(5,1),
        tank_number VARCHAR(50),
        issue TEXT,
        repair TEXT,
        status VARCHAR(20) DEFAULT 'waiting',
        note TEXT,
        reported_at TIMESTAMPTZ DEFAULT NOW(),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `).catch(() => {});
    await sequelize.query(`
      CREATE TABLE IF NOT EXISTS maintenance_costs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        category VARCHAR(50),
        description TEXT,
        qty DECIMAL(10,2) DEFAULT 1,
        unit VARCHAR(20),
        unit_price DECIMAL(10,2) DEFAULT 0,
        total DECIMAL(10,2) DEFAULT 0,
        stock_qty DECIMAL(10,2) DEFAULT 0,
        note TEXT,
        cost_date DATE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `).catch(() => {});
    logger.info("Migrations done");

    app.listen(PORT, () => logger.info(`API running on port ${PORT}`));
  } catch (err) {
    logger.error("Startup failed", err);
    process.exit(1);
  }
})();

// ป้องกัน server crash จาก unhandled promise rejection
process.on("unhandledRejection", (err) => {
  logger.error("Unhandled rejection (non-fatal):", { message: err?.message, stack: err?.stack });
});

module.exports = app;
