const { google } = require("googleapis");

const SHEET_ID = process.env.GOOGLE_SHEET_ID;

function getClient() {
  const creds = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "{}");
  const auth = new google.auth.GoogleAuth({
    credentials: creds,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  return google.sheets({ version: "v4", auth });
}

function monthSheetName(date) {
  const d = date || new Date();
  return d.toLocaleDateString("th-TH", { month: "short", year: "numeric", timeZone: "Asia/Bangkok" });
}

async function ensureHeader(sheets, sheetName) {
  await ensureSheet(sheets, sheetName);
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: `'${sheetName}'!A1:O1`,
  });
  const row = res.data.values?.[0];
  if (!row || row[0] !== "วันที่" || row[14] !== "คนส่ง") {
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID,
      range: `'${sheetName}'!A1`,
      valueInputOption: "RAW",
      requestBody: {
        values: [["วันที่", "เวลา", "เลขออเดอร์", "ลูกค้า", "เบอร์โทร", "ยี่ห้อ", "สินค้า", "จำนวน", "ยอดรวม", "ชำระ", "สถานะ", "ที่อยู่", "ช่องทาง", "พนักงาน", "คนส่ง"]],
      },
    });
  }
}

const STATUS_LABEL = {
  pending: "รอดำเนินการ",
  preparing: "กำลังเตรียม",
  out_for_delivery: "กำลังจัดส่ง",
  delivered: "ส่งแล้ว",
  cancelled: "ยกเลิก",
};

async function appendOrder(order, walkinNoteOverride) {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  try {
    const sheets = getClient();
    const orderDate = new Date(order.scheduledDate || order.createdAt || new Date());
    const sheetName = monthSheetName(orderDate);
    await ensureHeader(sheets, sheetName);
    const dateStr = orderDate.toLocaleDateString("th-TH", { dateStyle: "short", timeZone: "Asia/Bangkok" });
    const timeStr = new Date(order.createdAt || new Date()).toLocaleTimeString("th-TH", { timeStyle: "short", timeZone: "Asia/Bangkok" });
    const payLabel = order.paymentMethod === "cash" ? "เงินสด" : order.paymentMethod === "cod" ? "เก็บปลายทาง" : "QR โอน";
    const status = STATUS_LABEL[order.status] || order.status || "รอดำเนินการ";
    const addr = order.deliveryAddress || "หน้าร้าน";
    const orderNum = order.orderNumber || "";
    const custName = order.customerName || "หน้าร้าน";
    const custPhone = order.customerPhone || "";

    // parse walkin note
    const rawNote = walkinNoteOverride || order.note || "";
    let walkin = null;
    if (rawNote.startsWith("__walkin:") || rawNote.startsWith("__phone_walkin:")) {
      try { walkin = JSON.parse(rawNote.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]); } catch {}
    }

    let rows = [];
    const channelLabel = order.channel === "phone" ? "โทรสั่ง" : order.channel === "walk-in" ? "หน้าร้าน" : order.channel === "line" ? "LINE" : order.channel || "";
    const staffName = order.createdByName || "";
    const driverName = order.driver?.name || "";
    if (walkin?.type === "mixed" && Array.isArray(walkin.items)) {
      for (const it of walkin.items) {
        const label = it.type === "equipment" ? (it.name || "อุปกรณ์") : `${it.brandName || ""} ${it.weightKg || ""}กก.`;
        rows.push([dateStr, timeStr, orderNum, custName, custPhone, label, "", Number(it.qty) || 1, Number(it.price || it.unitPrice) * (Number(it.qty) || 1), payLabel, status, addr, channelLabel, staffName, driverName]);
      }
    } else if (walkin) {
      const label = walkin.type === "equipment" ? "อุปกรณ์" : `${walkin.brandName || ""} ${walkin.weightKg || ""}กก.`;
      rows.push([dateStr, timeStr, orderNum, custName, custPhone, label, "", Number(walkin.qty) || 1, Number(order.total) || 0, payLabel, status, addr, channelLabel, staffName, driverName]);
    } else {
      rows.push([dateStr, timeStr, orderNum, custName, custPhone, order.brand?.name || "", order.product?.name || "", order.qty || 0, Number(order.total) || 0, payLabel, status, addr, channelLabel, staffName, driverName]);
    }

    await sheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID,
      range: `'${sheetName}'!A:O`,
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: rows },
    });
  } catch (e) {
    console.error("Sheets append error:", e.message);
  }
}

async function findOrderInSheets(sheets, orderNumber, scheduledDate) {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const names = [monthSheetName(now), monthSheetName(prev), "Sheet1"];
  if (scheduledDate) {
    const s = monthSheetName(new Date(scheduledDate));
    if (!names.includes(s)) names.unshift(s);
  }
  for (const sheetName of names) {
    try {
      const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${sheetName}'!C:C` });
      const rows = res.data.values || [];
      const rowIndex = rows.findIndex(r => r[0] === orderNumber);
      if (rowIndex >= 0) return { sheetName, rowIndex };
    } catch {}
  }
  return null;
}

async function updateOrderStatus(order) {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  try {
    const sheets = getClient();
    const found = await findOrderInSheets(sheets, order.orderNumber, order.scheduledDate);
    if (!found) return;
    const { sheetName, rowIndex } = found;
    const sheetRow = rowIndex + 1;
    const label = STATUS_LABEL[order.status] || order.status;
    const driverName = order.driver?.name || "";
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SHEET_ID,
      requestBody: {
        valueInputOption: "RAW",
        data: [
          { range: `'${sheetName}'!K${sheetRow}`, values: [[label]] },
          { range: `'${sheetName}'!O${sheetRow}`, values: [[driverName]] },
        ],
      },
    });
  } catch (e) {
    console.error("Sheets update error:", e.message);
  }
}

const FIELD_LABEL = { hasGas: "ถังมีแก๊ส", newTank: "ถังใหม่", emptyTank: "ถังเปล่า", damagedTank: "ถังเสีย", heldTank: "ค้างถัง" };

async function appendStockLog(log) {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  try {
    const sheets = getClient();
    await ensureSheet(sheets, "ประวัติสต็อก");
    // ensure header
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: "'ประวัติสต็อก'!A1:A1" });
    if (!res.data.values?.[0]) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID, range: "'ประวัติสต็อก'!A1", valueInputOption: "RAW",
        requestBody: { values: [["วันที่", "เวลา", "ยี่ห้อ", "น้ำหนัก (kg)", "ประเภทถัง", "ก่อน", "หลัง", "เปลี่ยน", "การกระทำ", "หมายเหตุ"]] },
      });
    }
    const now = new Date();
    await sheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID, range: "'ประวัติสต็อก'!A:J",
      valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
      requestBody: { values: [[
        now.toLocaleDateString("th-TH", { dateStyle: "short", timeZone: "Asia/Bangkok" }),
        now.toLocaleTimeString("th-TH", { timeStyle: "short", timeZone: "Asia/Bangkok" }),
        log.brandName, Number(log.weightKg),
        FIELD_LABEL[log.field] || log.field,
        log.oldValue, log.newValue, log.delta > 0 ? `+${log.delta}` : log.delta,
        log.action === "refill" ? "เติมแก๊ส" : log.action === "adjust" ? "ปรับสต็อก" : "แก้ไขด้วยตัวเอง",
        log.note || "",
      ]] },
    });
  } catch (e) {
    console.error("Sheets stock log error:", e.message);
  }
}

function rgb(r, g, b) { return { red: r/255, green: g/255, blue: b/255 }; }

async function getSheetId(sheets, sheetName) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
  const sheet = meta.data.sheets.find(s => s.properties.title === sheetName);
  return sheet?.properties?.sheetId ?? null;
}

async function ensureSheet(sheets, sheetName) {
  const existing = await getSheetId(sheets, sheetName);
  if (existing !== null) return;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: { requests: [{ addSheet: { properties: { title: sheetName } } }] },
  });
}

async function syncStockToSheet() {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  try {
    const { GasStock } = require("../models");
    const sheets = getClient();
    await ensureSheet(sheets, "Stock");
    const rows = await GasStock.findAll({ order: [["brandName", "ASC"], ["weightKg", "ASC"]] });

    const SHARED_B = ["สยาม", "ยูนิค"];
    const wMap = {};
    const others = [];
    for (const r of rows) {
      if (SHARED_B.includes(r.brandName)) {
        const key = Number(r.weightKg);
        if (!wMap[key]) wMap[key] = { hasGas: 0, newTank: 0, emptyTank: 0, damagedTank: 0, heldTank: 0, weightKg: key };
        wMap[key].hasGas      += Number(r.hasGas || 0);
        wMap[key].newTank     += Number(r.newTank || 0);
        wMap[key].emptyTank   += Number(r.emptyTank || 0);
        wMap[key].damagedTank += Number(r.damagedTank || 0);
        wMap[key].heldTank    += Number(r.heldTank || 0);
      } else { others.push(r); }
    }
    const merged = Object.values(wMap).sort((a, b) => a.weightKg - b.weightKg)
      .map(m => ({ brandName: "ยูนิค/สยาม", ...m }));
    const allRows = [...others, ...merged].sort((a, b) =>
      a.brandName.localeCompare(b.brandName, "th") || a.weightKg - b.weightKg
    );

    const header = ["ยี่ห้อ", "น้ำหนัก (kg)", "ถังมีแก๊ส", "ถังใหม่", "ถังเปล่า", "ถังเสีย", "ค้างถัง", "รวม"];
    const data = allRows.map(r => {
      const total = Number(r.hasGas) + Number(r.newTank) + Number(r.emptyTank) + Number(r.damagedTank) + Number(r.heldTank);
      return [r.brandName, Number(r.weightKg), Number(r.hasGas), Number(r.newTank), Number(r.emptyTank), Number(r.damagedTank), Number(r.heldTank), total];
    });

    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID, range: "Stock!A1",
      valueInputOption: "RAW",
      requestBody: { values: [header, ...data] },
    });
  } catch (e) {
    console.error("Sheets stock sync error:", e.message);
  }
}

async function deleteOrderFromSheet(orderNumber) {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  try {
    const sheets = getClient();
    const found = await findOrderInSheets(sheets, orderNumber, null);
    if (!found) return;
    const { sheetName } = found;

    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${sheetName}'!C:C` });
    const rows = res.data.values || [];
    const sheetIds = rows.reduce((acc, r, i) => { if (r[0] === orderNumber) acc.push(i + 1); return acc; }, []);
    if (!sheetIds.length) return;

    const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID });
    const sheet = meta.data.sheets.find(s => s.properties.title === sheetName);
    const sheetId = sheet?.properties?.sheetId ?? 0;

    const requests = sheetIds.reverse().map(rowIdx => ({
      deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: rowIdx - 1, endIndex: rowIdx } },
    }));
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SHEET_ID, requestBody: { requests } });
  } catch (e) {
    console.error("Sheets delete error:", e.message);
  }
}

async function appendDayEndGasSnapshot() {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  const { GasStock } = require("../models");
  const sheets = getClient();
  const sheetName = "สต็อกจบวัน";

  await ensureSheet(sheets, sheetName);
  // Ensure header
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${sheetName}'!A1:A1` });
  if (!res.data.values?.[0]) {
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID, range: `'${sheetName}'!A1`, valueInputOption: "RAW",
      requestBody: { values: [["วันที่", "เวลา", "ยี่ห้อ", "น้ำหนัก (kg)", "ถังมีแก๊ส", "ถังใหม่", "ถังเปล่า", "ถังเสีย", "ค้างถัง", "รวม"]] },
    });
  }

  const rows = await GasStock.findAll({ order: [["brandName", "ASC"], ["weightKg", "ASC"]] });
  const now = new Date();
  const dateStr = now.toLocaleDateString("th-TH", { dateStyle: "short", timeZone: "Asia/Bangkok" });
  const timeStr = now.toLocaleTimeString("th-TH", { timeStyle: "short", timeZone: "Asia/Bangkok" });

  // รวมสยาม+ยูนิคเป็นแถวเดียว "ยูนิค/สยาม"
  const SHARED = ["สยาม", "ยูนิค"];
  const weightMap = {};
  const otherRows = [];
  for (const r of rows) {
    if (SHARED.includes(r.brandName)) {
      const key = Number(r.weightKg);
      if (!weightMap[key]) weightMap[key] = { hasGas: 0, newTank: 0, emptyTank: 0, damagedTank: 0, heldTank: 0, weightKg: key };
      weightMap[key].hasGas      += Number(r.hasGas || 0);
      weightMap[key].newTank     += Number(r.newTank || 0);
      weightMap[key].emptyTank   += Number(r.emptyTank || 0);
      weightMap[key].damagedTank += Number(r.damagedTank || 0);
      weightMap[key].heldTank    += Number(r.heldTank || 0);
    } else {
      otherRows.push(r);
    }
  }
  const sharedRows = Object.values(weightMap).sort((a, b) => a.weightKg - b.weightKg)
    .map(m => ({ brandName: "ยูนิค/สยาม", ...m }));

  const allRows = [...otherRows, ...sharedRows].sort((a, b) =>
    a.brandName.localeCompare(b.brandName, "th") || a.weightKg - b.weightKg
  );

  const data = allRows.map(r => {
    const total = Number(r.hasGas) + Number(r.newTank) + Number(r.emptyTank) + Number(r.damagedTank) + Number(r.heldTank);
    return [dateStr, timeStr, r.brandName, Number(r.weightKg), Number(r.hasGas), Number(r.newTank), Number(r.emptyTank), Number(r.damagedTank), Number(r.heldTank), total];
  });

  await sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID, range: `'${sheetName}'!A:J`,
    valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
    requestBody: { values: data },
  });
}

async function syncEquipmentToSheet() {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  const { Equipment } = require("../models");
  const sheets = getClient();
  const sheetName = "อุปกรณ์";
  await ensureSheet(sheets, sheetName);

  const items = await Equipment.findAll({ order: [["category", "ASC"], ["name", "ASC"]] });
  const now = new Date();
  const dateStr = now.toLocaleDateString("th-TH", { dateStyle: "short", timeZone: "Asia/Bangkok" });
  const timeStr = now.toLocaleTimeString("th-TH", { timeStyle: "short", timeZone: "Asia/Bangkok" });
  const header = ["อัปเดตล่าสุด", "เวลา", "ชื่อสินค้า", "ประเภท", "ราคา (บาท)", "คงเหลือ (ชิ้น)", "คำอธิบาย"];
  const data = items.map(i => [dateStr, timeStr, i.name, i.category === "stove" ? "เตา" : "อุปกรณ์", Number(i.price) || 0, Number(i.qty) || 0, i.description || ""]);

  await sheets.spreadsheets.values.update({
    spreadsheetId: SHEET_ID, range: `'${sheetName}'!A1`,
    valueInputOption: "RAW",
    requestBody: { values: [header, ...data] },
  });
}

async function appendRefillLog(refill) {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  try {
    const sheets = getClient();
    const sheetName = "รับแก๊ส";
    await ensureSheet(sheets, sheetName);
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${sheetName}'!A1:A1` });
    if (!res.data.values?.[0]) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID, range: `'${sheetName}'!A1`, valueInputOption: "RAW",
        requestBody: { values: [["วันที่", "เวลา", "ยี่ห้อ", "น้ำหนัก (kg)", "จำนวน (ถัง)", "ราคาต้นทุน/ถัง (฿)", "VAT 7% (฿)", "รวมต้นทุน (฿)", "หมายเหตุ"]] },
      });
    }
    const now = new Date();
    const costPerUnit = Number(refill.costPerUnit || 0);
    const qty = Number(refill.qty || 0);
    const subtotal = costPerUnit * qty;
    const vat = refill.includeVat ? Math.round(subtotal * 0.07) : 0;
    const total = subtotal + vat;
    await sheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID, range: `'${sheetName}'!A:I`,
      valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
      requestBody: { values: [[
        now.toLocaleDateString("th-TH", { dateStyle: "short", timeZone: "Asia/Bangkok" }),
        now.toLocaleTimeString("th-TH", { timeStyle: "short", timeZone: "Asia/Bangkok" }),
        refill.brandName, Number(refill.weightKg),
        qty, costPerUnit, vat, total,
        refill.note || "",
      ]] },
    });
  } catch (e) {
    console.error("Sheets refill log error:", e.message);
  }
}

const DAMAGED_SHEET = "ถังเสีย";
const STATUS_TH = { waiting: "รอซ่อม", sent: "ส่งซ่อมแล้ว", repaired: "ซ่อมเสร็จ" };

async function ensureDamagedHeader(sheets) {
  await ensureSheet(sheets, DAMAGED_SHEET);
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${DAMAGED_SHEET}'!A1:A1` });
  if (!res.data.values?.[0]) {
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID, range: `'${DAMAGED_SHEET}'!A1`, valueInputOption: "RAW",
      requestBody: { values: [["วันที่แจ้ง", "ยี่ห้อ", "ขนาด (kg)", "หมายเลขถัง", "ปัญหา/เสียตรงจุดไหน", "ซ่อมอะไร", "สถานะ", "หมายเหตุ"]] },
    });
  }
}

async function appendDamagedTank(tank) {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  try {
    const sheets = getClient();
    await ensureDamagedHeader(sheets);
    const d = new Date(tank.reportedAt || tank.createdAt || new Date());
    const dateStr = d.toLocaleDateString("th-TH", { dateStyle: "short", timeZone: "Asia/Bangkok" });
    await sheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID, range: `'${DAMAGED_SHEET}'!A:H`,
      valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
      requestBody: { values: [[dateStr, tank.brandName || "", Number(tank.weightKg) || "", tank.tankNumber || "", tank.issue || "", tank.repair || "", STATUS_TH[tank.status] || tank.status, tank.note || ""]] },
    });
  } catch (e) { console.error("Sheets damaged tank error:", e.message); }
}

async function updateDamagedTankSheet(tank) {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  try {
    const sheets = getClient();
    await ensureDamagedHeader(sheets);
    // find row by tankNumber or brand+weightKg match — search column D (tankNumber)
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${DAMAGED_SHEET}'!A:H` });
    const rows = res.data.values || [];
    const d = new Date(tank.reportedAt || tank.createdAt || new Date());
    const dateStr = d.toLocaleDateString("th-TH", { dateStyle: "short", timeZone: "Asia/Bangkok" });
    // match by tankNumber if exists, else by date+brand+weight
    let rowIdx = -1;
    if (tank.tankNumber) rowIdx = rows.findIndex((r, i) => i > 0 && r[3] === tank.tankNumber);
    if (rowIdx < 0) rowIdx = rows.findIndex((r, i) => i > 0 && r[0] === dateStr && r[1] === (tank.brandName || "") && String(r[2]) === String(Number(tank.weightKg) || ""));
    if (rowIdx < 0) { await appendDamagedTank(tank); return; }
    const sheetRow = rowIdx + 1;
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID, range: `'${DAMAGED_SHEET}'!A${sheetRow}`,
      valueInputOption: "RAW",
      requestBody: { values: [[dateStr, tank.brandName || "", Number(tank.weightKg) || "", tank.tankNumber || "", tank.issue || "", tank.repair || "", STATUS_TH[tank.status] || tank.status, tank.note || ""]] },
    });
  } catch (e) { console.error("Sheets damaged tank update error:", e.message); }
}

const MAINTENANCE_SHEET = "ต้นทุนอื่นๆ";
const CAT_TH = { oil: "น้ำมันเครื่อง", parts: "อะไหล่มอเตอร์ไซต์", detergent: "ผงซักฟอก", sponge: "ฟองน้ำ", other: "อื่นๆ" };

async function appendMaintenanceCost(cost) {
  if (!SHEET_ID || !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return;
  try {
    const sheets = getClient();
    await ensureSheet(sheets, MAINTENANCE_SHEET);
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${MAINTENANCE_SHEET}'!A1:A1` });
    if (!res.data.values?.[0]) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: SHEET_ID, range: `'${MAINTENANCE_SHEET}'!A1`, valueInputOption: "RAW",
        requestBody: { values: [["วันที่", "หมวดหมู่", "รายละเอียด", "จำนวน", "หน่วย", "ราคา/หน่วย (฿)", "ยอดรวม (฿)", "คงเหลือในสต็อก", "หมายเหตุ"]] },
      });
    }
    const dateStr = cost.costDate ? new Date(cost.costDate).toLocaleDateString("th-TH", { dateStyle: "short", timeZone: "Asia/Bangkok" }) : new Date().toLocaleDateString("th-TH", { dateStyle: "short", timeZone: "Asia/Bangkok" });
    await sheets.spreadsheets.values.append({
      spreadsheetId: SHEET_ID, range: `'${MAINTENANCE_SHEET}'!A:I`,
      valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
      requestBody: { values: [[dateStr, CAT_TH[cost.category] || cost.category || "", cost.description || "", Number(cost.qty) || 1, cost.unit || "", Number(cost.unitPrice) || 0, Number(cost.total) || 0, Number(cost.stockQty) || 0, cost.note || ""]] },
    });
  } catch (e) { console.error("Sheets maintenance cost error:", e.message); }
}

module.exports = { appendOrder, updateOrderStatus, syncStockToSheet, appendStockLog, deleteOrderFromSheet, appendDayEndGasSnapshot, syncEquipmentToSheet, appendRefillLog, appendDamagedTank, updateDamagedTankSheet, appendMaintenanceCost };
