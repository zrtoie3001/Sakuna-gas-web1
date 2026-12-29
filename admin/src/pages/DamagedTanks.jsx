import { useState, useEffect, useCallback } from "react";
import axios from "axios";

const API = import.meta.env.VITE_API_URL;
const STATUS_LABEL = { waiting: "รอซ่อม", sent: "ส่งซ่อมแล้ว", repaired: "ซ่อมเสร็จ" };
const STATUS_COLOR = { waiting: "#ef4444", sent: "#f97316", repaired: "#22c55e" };

const EMPTY = { brandName: "", weightKg: "", tankNumber: "", issue: "", repair: "", status: "waiting", note: "", reportedAt: "" };

export default function DamagedTanks() {
  const [rows, setRows] = useState([]);
  const [filterStatus, setFilterStatus] = useState("");
  const [q, setQ] = useState("");
  const [form, setForm] = useState(null); // null = closed, {} = new, {id,...} = edit
  const [saving, setSaving] = useState(false);

  const token = localStorage.getItem("token");
  const headers = { Authorization: `Bearer ${token}` };

  const load = useCallback(async () => {
    const params = {};
    if (filterStatus) params.status = filterStatus;
    if (q) params.q = q;
    const { data } = await axios.get(`${API}/damaged-tanks`, { headers, params });
    setRows(data);
  }, [filterStatus, q]);

  useEffect(() => { load(); }, [load]);

  async function save() {
    setSaving(true);
    try {
      const body = { ...form };
      if (!body.reportedAt) delete body.reportedAt;
      if (form.id) await axios.put(`${API}/damaged-tanks/${form.id}`, body, { headers });
      else await axios.post(`${API}/damaged-tanks`, body, { headers });
      setForm(null);
      load();
    } catch (e) { alert(e.response?.data?.error || e.message); }
    setSaving(false);
  }

  async function del(id) {
    if (!confirm("ลบรายการนี้?")) return;
    await axios.delete(`${API}/damaged-tanks/${id}`, { headers });
    load();
  }

  async function quickStatus(row, status) {
    await axios.put(`${API}/damaged-tanks/${row.id}`, { ...row, status }, { headers });
    load();
  }

  const counts = { waiting: 0, sent: 0, repaired: 0 };
  rows.forEach(r => counts[r.status] = (counts[r.status] || 0) + 1);

  return (
    <div style={{ padding: "16px", maxWidth: 900, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>🔧 ถังแก๊สเสีย</h2>
          <div style={{ display: "flex", gap: 12, marginTop: 6 }}>
            {Object.entries(counts).map(([s, c]) => (
              <span key={s} style={{ fontSize: 13, padding: "2px 10px", borderRadius: 20, background: STATUS_COLOR[s] + "22", color: STATUS_COLOR[s], fontWeight: 600 }}>
                {STATUS_LABEL[s]} {c}
              </span>
            ))}
          </div>
        </div>
        <button onClick={() => setForm({ ...EMPTY })} style={{ background: "#2563eb", color: "#fff", border: "none", borderRadius: 8, padding: "8px 16px", cursor: "pointer", fontWeight: 600 }}>
          + เพิ่มถังเสีย
        </button>
      </div>

      {/* Filters */}
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="ค้นหา ยี่ห้อ / ปัญหา / เลขถัง" style={{ flex: 1, padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14 }} />
        <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} style={{ padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14 }}>
          <option value="">ทุกสถานะ</option>
          {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>

      {/* Table */}
      <div style={{ background: "#fff", borderRadius: 12, border: "1px solid #e5e7eb", overflow: "hidden" }}>
        {rows.length === 0 ? (
          <div style={{ padding: 40, textAlign: "center", color: "#9ca3af" }}>ไม่มีรายการ</div>
        ) : rows.map(r => (
          <div key={r.id} style={{ padding: "12px 16px", borderBottom: "1px solid #f3f4f6", display: "flex", gap: 12, alignItems: "flex-start" }}>
            <div style={{ flex: 1 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700, fontSize: 15 }}>{r.brandName || "—"} {r.weightKg ? `${r.weightKg} kg` : ""}</span>
                {r.tankNumber && <span style={{ fontSize: 12, color: "#6b7280", background: "#f3f4f6", padding: "1px 8px", borderRadius: 10 }}>#{r.tankNumber}</span>}
                <span style={{ fontSize: 12, padding: "2px 10px", borderRadius: 20, background: STATUS_COLOR[r.status] + "22", color: STATUS_COLOR[r.status], fontWeight: 600 }}>
                  {STATUS_LABEL[r.status]}
                </span>
                <span style={{ fontSize: 12, color: "#9ca3af" }}>{r.reportedAt ? new Date(r.reportedAt).toLocaleDateString("th-TH") : ""}</span>
              </div>
              {r.issue && <div style={{ marginTop: 4, fontSize: 13, color: "#374151" }}>⚠️ {r.issue}</div>}
              {r.repair && <div style={{ fontSize: 13, color: "#6b7280" }}>🔧 {r.repair}</div>}
              {r.note && <div style={{ fontSize: 12, color: "#9ca3af" }}>{r.note}</div>}
            </div>
            <div style={{ display: "flex", gap: 6, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
              {r.status === "waiting" && <button onClick={() => quickStatus(r, "sent")} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid #f97316", color: "#f97316", background: "#fff", cursor: "pointer" }}>ส่งซ่อม</button>}
              {r.status === "sent" && <button onClick={() => quickStatus(r, "repaired")} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid #22c55e", color: "#22c55e", background: "#fff", cursor: "pointer" }}>ซ่อมเสร็จ</button>}
              <button onClick={() => setForm({ ...r })} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid #e5e7eb", background: "#fff", cursor: "pointer" }}>แก้ไข</button>
              <button onClick={() => del(r.id)} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid #fee2e2", color: "#ef4444", background: "#fff", cursor: "pointer" }}>ลบ</button>
            </div>
          </div>
        ))}
      </div>

      {/* Modal */}
      {form && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
          <div style={{ background: "#fff", borderRadius: 16, padding: 24, width: "100%", maxWidth: 480, maxHeight: "90vh", overflowY: "auto" }}>
            <h3 style={{ margin: "0 0 16px", fontSize: 17, fontWeight: 700 }}>{form.id ? "แก้ไขถังเสีย" : "เพิ่มถังเสีย"}</h3>
            {[
              { label: "ยี่ห้อ", key: "brandName", placeholder: "เช่น ปตท., สยาม" },
              { label: "ขนาด (kg)", key: "weightKg", placeholder: "เช่น 15, 48", type: "number" },
              { label: "หมายเลขถัง", key: "tankNumber", placeholder: "ถ้ามี" },
            ].map(({ label, key, placeholder, type }) => (
              <div key={key} style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>{label}</label>
                <input type={type || "text"} value={form[key] || ""} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))} placeholder={placeholder}
                  style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box" }} />
              </div>
            ))}
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>ปัญหา / เสียตรงจุดไหน</label>
              <textarea rows={2} value={form.issue || ""} onChange={e => setForm(f => ({ ...f, issue: e.target.value }))} placeholder="เช่น วาล์วรั่ว, ถังบุบ"
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box", resize: "vertical" }} />
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>ซ่อมอะไร</label>
              <textarea rows={2} value={form.repair || ""} onChange={e => setForm(f => ({ ...f, repair: e.target.value }))} placeholder="เช่น เปลี่ยนวาล์ว, พ่นสี"
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14, boxSizing: "border-box", resize: "vertical" }} />
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>สถานะ</label>
              <select value={form.status || "waiting"} onChange={e => setForm(f => ({ ...f, status: e.target.value }))}
                style={{ width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 14 }}>
                {Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 4 }}>วันที่แจ้ง</label>
              <input type="date" value={form.reportedAt ? form.reportedAt.slice(0, 10) : ""} onChange={e => setForm(f => ({ ...f, reportedAt: e.target.value }))}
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
