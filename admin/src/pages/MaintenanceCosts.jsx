import { useState, useEffect, useCallback } from "react";
import axios from "axios";

const API = import.meta.env.VITE_API_URL;
const CAT_LABEL = { oil: "🛢️ น้ำมันเครื่อง", parts: "🔩 อะไหล่มอเตอร์ไซต์", detergent: "🧴 ผงซักฟอก", sponge: "🧽 ฟองน้ำ", other: "📦 อื่นๆ" };
const CAT_COLOR = { oil: "#78350f", parts: "#1e3a5f", detergent: "#065f46", sponge: "#6b21a8", other: "#374151" };
const CAT_BG = { oil: "#fef3c7", parts: "#dbeafe", detergent: "#d1fae5", sponge: "#f3e8ff", other: "#f3f4f6" };

const EMPTY = { category: "oil", description: "", qty: 1, unit: "ลิตร", unitPrice: "", stockQty: "", note: "", costDate: new Date().toISOString().slice(0, 10) };

export default function MaintenanceCosts() {
  const [rows, setRows] = useState([]);
  const [filterCat, setFilterCat] = useState("");
  const [q, setQ] = useState("");
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  const token = localStorage.getItem("token");
  const headers = { Authorization: `Bearer ${token}` };

  const load = useCallback(async () => {
    const params = {};
    if (filterCat) params.category = filterCat;
    if (q) params.q = q;
    const { data } = await axios.get(`${API}/maintenance-costs`, { headers, params });
    setRows(data);
  }, [filterCat, q]);

  useEffect(() => { load(); }, [load]);

  async function save() {
    setSaving(true);
    try {
      const body = { ...form, qty: Number(form.qty) || 1, unitPrice: Number(form.unitPrice) || 0, stockQty: Number(form.stockQty) || 0 };
      if (form.id) await axios.put(`${API}/maintenance-costs/${form.id}`, body, { headers });
      else await axios.post(`${API}/maintenance-costs`, body, { headers });
      setForm(null);
      load();
    } catch (e) { alert(e.response?.data?.error || e.message); }
    setSaving(false);
  }

  async function del(id) {
    if (!confirm("ลบรายการนี้?")) return;
    await axios.delete(`${API}/maintenance-costs/${id}`, { headers });
    load();
  }

  // Summary by category
  const summary = {};
  rows.forEach(r => {
    if (!summary[r.category]) summary[r.category] = { total: 0, count: 0 };
    summary[r.category].total += Number(r.total) || 0;
    summary[r.category].count++;
  });

  const grandTotal = rows.reduce((s, r) => s + (Number(r.total) || 0), 0);

  return (
    <div style={{ padding: "16px", maxWidth: 960, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>💰 ต้นทุนอื่นๆ / บำรุงรักษา</h2>
          <div style={{ fontSize: 13, color: "#6b7280", marginTop: 2 }}>ยอดรวมทั้งหมด: <strong style={{ color: "#111" }}>฿{grandTotal.toLocaleString()}</strong></div>
        </div>
        <button onClick={() => setForm({ ...EMPTY })} style={{ background: "#2563eb", color: "#fff", border: "none", borderRadius: 8, padding: "8px 16px", cursor: "pointer", fontWeight: 600 }}>
          + เพิ่มรายการ
        </button>
      </div>

      {/* Category summary */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        {Object.entries(summary).map(([cat, s]) => (
          <div key={cat} onClick={() => setFilterCat(filterCat === cat ? "" : cat)} style={{ padding: "6px 14px", borderRadius: 20, background: filterCat === cat ? CAT_BG[cat] : "#f9fafb", border: `1.5px solid ${filterCat === cat ? CAT_COLOR[cat] : "#e5e7eb"}`, cursor: "pointer", fontSize: 13 }}>
            <span style={{ color: CAT_COLOR[cat], fontWeight: 600 }}>{CAT_LABEL[cat] || cat}</span>
            <span style={{ marginLeft: 6, color: "#6b7280" }}>฿{Number(s.total).toLocaleString()} ({s.count})</span>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="ค้นหา" style={{ flex: 1, padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14 }} />
        <select value={filterCat} onChange={e => setFilterCat(e.target.value)} style={{ padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14 }}>
          <option value="">ทุกหมวด</option>
          {Object.entries(CAT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>

      {/* List */}
      <div style={{ background: "#fff", borderRadius: 12, border: "1px solid #e5e7eb", overflow: "hidden" }}>
        {rows.length === 0 ? (
          <div style={{ padding: 40, textAlign: "center", color: "#9ca3af" }}>ไม่มีรายการ</div>
        ) : rows.map(r => (
          <div key={r.id} style={{ padding: "12px 16px", borderBottom: "1px solid #f3f4f6", display: "flex", gap: 12, alignItems: "flex-start" }}>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: CAT_BG[r.category] || "#f3f4f6", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>
              {(CAT_LABEL[r.category] || "📦").split(" ")[0]}
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontWeight: 600, fontSize: 14 }}>{r.description || CAT_LABEL[r.category] || r.category}</span>
                <span style={{ fontSize: 12, color: CAT_COLOR[r.category], background: CAT_BG[r.category] || "#f3f4f6", padding: "1px 8px", borderRadius: 10 }}>
                  {(CAT_LABEL[r.category] || r.category).replace(/^.\s/, "")}
                </span>
                <span style={{ fontSize: 12, color: "#9ca3af" }}>{r.costDate ? new Date(r.costDate).toLocaleDateString("th-TH") : ""}</span>
              </div>
              <div style={{ fontSize: 13, color: "#6b7280", marginTop: 2 }}>
                {Number(r.qty)} {r.unit} × ฿{Number(r.unitPrice).toLocaleString()} = <strong style={{ color: "#111" }}>฿{Number(r.total).toLocaleString()}</strong>
                {r.stockQty != null && Number(r.stockQty) > 0 && <span style={{ marginLeft: 8, color: "#059669", fontSize: 12 }}>คงเหลือ: {Number(r.stockQty)} {r.unit}</span>}
              </div>
              {r.note && <div style={{ fontSize: 12, color: "#9ca3af", marginTop: 2 }}>{r.note}</div>}
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
              <button onClick={() => setForm({ ...r, costDate: r.costDate || "" })} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid #e5e7eb", background: "#fff", cursor: "pointer" }}>แก้ไข</button>
              <button onClick={() => del(r.id)} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid #fee2e2", color: "#ef4444", background: "#fff", cursor: "pointer" }}>ลบ</button>
            </div>
          </div>
        ))}
      </div>

      {/* Modal */}
      {form && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
          <div style={{ background: "#fff", borderRadius: 16, padding: 24, width: "100%", maxWidth: 480, maxHeight: "90vh", overflowY: "auto" }}>
            <h3 style={{ margin: "0 0 16px", fontSize: 17, fontWeight: 700 }}>{form.id ? "แก้ไขรายการ" : "เพิ่มต้นทุน"}</h3>
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>หมวดหมู่</label>
              <select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14 }}>
                {Object.entries(CAT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>รายละเอียด</label>
              <input value={form.description || ""} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder="เช่น เปลี่ยนถ่ายน้ำมันเครื่อง, ซื้อผ้าขี้ริ้ว"
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box" }} />
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>จำนวน</label>
                <input type="number" value={form.qty} onChange={e => setForm(f => ({ ...f, qty: e.target.value }))}
                  style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box" }} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>หน่วย</label>
                <input value={form.unit || ""} onChange={e => setForm(f => ({ ...f, unit: e.target.value }))} placeholder="ลิตร / ชิ้น / แพ็ค"
                  style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box" }} />
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>ราคา/หน่วย (฿)</label>
                <input type="number" value={form.unitPrice || ""} onChange={e => setForm(f => ({ ...f, unitPrice: e.target.value }))}
                  style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box" }} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>ยอดรวม</label>
                <div style={{ padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, background: "#f9fafb", fontWeight: 700 }}>
                  ฿{((Number(form.qty) || 1) * (Number(form.unitPrice) || 0)).toLocaleString()}
                </div>
              </div>
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>คงเหลือในสต็อก (ถ้ามี)</label>
              <input type="number" value={form.stockQty || ""} onChange={e => setForm(f => ({ ...f, stockQty: e.target.value }))} placeholder="จำนวนที่เหลืออยู่"
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box" }} />
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>วันที่</label>
              <input type="date" value={form.costDate || ""} onChange={e => setForm(f => ({ ...f, costDate: e.target.value }))}
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box" }} />
            </div>
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>หมายเหตุ</label>
              <textarea rows={2} value={form.note || ""} onChange={e => setForm(f => ({ ...f, note: e.target.value }))}
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box", resize: "vertical" }} />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setForm(null)} style={{ flex: 1, padding: "10px", borderRadius: 8, border: "1px solid #e5e7eb", background: "#fff", cursor: "pointer" }}>ยกเลิก</button>
              <button onClick={save} disabled={saving} style={{ flex: 1, padding: "10px", borderRadius: 8, border: "none", background: "#2563eb", color: "#fff", cursor: "pointer", fontWeight: 600 }}>
                {saving ? "กำลังบันทึก..." : "บันทึก"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
