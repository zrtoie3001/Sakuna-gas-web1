import { useState, useEffect, useCallback } from "react";
import api from "../api";

const NAVY  = "#1E3A5F";
const GRAY  = "#6B7280";
const WHITE = "#FFFFFF";

const WORK_STATUS = [
  { key: "waiting_send",   label: "รอส่งเติม",         bg: "#FEF3C7", color: "#92400E" },
  { key: "sent_refill",    label: "ส่งเติมแล้ว",        bg: "#DBEAFE", color: "#1D4ED8" },
  { key: "tank_returned",  label: "รอลูกค้ามารับ",      bg: "#D1FAE5", color: "#065F46" },
  { key: "customer_picked",label: "ลูกค้ารับถังแล้ว",   bg: "#F3F4F6", color: "#374151" },
];
const PAY_STATUS = [
  { key: "unpaid",  label: "ยังไม่ชำระ",    bg: "#FEE2E2", color: "#991B1B" },
  { key: "partial", label: "ชำระบางส่วน",   bg: "#FEF3C7", color: "#92400E" },
  { key: "paid",    label: "ชำระครบแล้ว",   bg: "#D1FAE5", color: "#065F46" },
];

const ws = k => WORK_STATUS.find(s => s.key === k) || WORK_STATUS[0];
const ps = k => PAY_STATUS.find(s => s.key === k)  || PAY_STATUS[0];

const BRANDS  = ["ปตท","เชลล์","PT","เพอร์เฟค","แกรนด์ฟลาม"];
const WEIGHTS = [4, 7, 11.5, 13.5, 15, 48];

const EMPTY_FORM = { customerName:"", customerPhone:"", brandName:"", weightKg:"", qty:1, pricePerTank:"", note:"", receivedAt: new Date().toISOString().split("T")[0], paidNow:"", payMethod:"cash" };

export default function CustomerRefills() {
  const [tab, setTab]           = useState("active");
  const [rows, setRows]         = useState([]);
  const [stats, setStats]       = useState({});
  const [search, setSearch]     = useState("");
  const [date, setDate]         = useState("");
  const [loading, setLoading]   = useState(false);
  const [selected, setSelected] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm]         = useState(EMPTY_FORM);
  const [saving, setSaving]     = useState(false);
  const [payModal, setPayModal] = useState(null);
  const [payForm, setPayForm]   = useState({ amount:"", method:"cash", note:"" });

  const fetchStats = useCallback(() => {
    api.get("/api/v1/customer-refills/stats").then(r => setStats(r.data)).catch(() => {});
  }, []);

  const fetchRows = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams({ tab, limit: 100 });
    if (search) params.set("search", search);
    if (date) params.set("date", date);
    api.get(`/api/v1/customer-refills?${params}`).then(r => setRows(r.data.rows)).catch(() => {}).finally(() => setLoading(false));
  }, [tab, search, date]);

  useEffect(() => { fetchStats(); fetchRows(); }, [fetchStats, fetchRows]);

  const refresh = () => { fetchStats(); fetchRows(); };

  async function saveNew() {
    if (!form.customerName || !form.brandName || !form.weightKg || !form.qty || !form.pricePerTank)
      return alert("กรุณากรอกข้อมูลให้ครบ");
    setSaving(true);
    try {
      await api.post("/api/v1/customer-refills", form);
      setShowForm(false); setForm(EMPTY_FORM); refresh();
    } catch (e) { alert(e.response?.data?.error || "เกิดข้อผิดพลาด"); }
    finally { setSaving(false); }
  }

  async function updateStatus(id, field, value) {
    try {
      const r = await api.put(`/api/v1/customer-refills/${id}`, { [field]: value });
      setRows(prev => prev.map(x => x.id === id ? r.data : x));
      if (selected?.id === id) setSelected(r.data);
      fetchStats();
    } catch (e) { alert(e.response?.data?.error || "เกิดข้อผิดพลาด"); }
  }

  async function addPayment() {
    if (!payForm.amount || Number(payForm.amount) <= 0) return alert("กรุณากรอกจำนวนเงิน");
    try {
      const r = await api.post(`/api/v1/customer-refills/${payModal.id}/payment`, payForm);
      setRows(prev => prev.map(x => x.id === payModal.id ? r.data : x));
      if (selected?.id === payModal.id) setSelected(r.data);
      setPayModal(null); setPayForm({ amount:"", method:"cash", note:"" }); fetchStats();
    } catch (e) { alert(e.response?.data?.error || "เกิดข้อผิดพลาด"); }
  }

  async function deleteRow(id) {
    if (!window.confirm("ลบรายการนี้?")) return;
    await api.delete(`/api/v1/customer-refills/${id}`);
    setRows(prev => prev.filter(x => x.id !== id));
    if (selected?.id === id) setSelected(null);
    fetchStats();
  }

  const totalAmt = form.pricePerTank && form.qty ? Number(form.pricePerTank) * Number(form.qty) : 0;

  const TABS = [
    { key:"active",  label:`กำลังดำเนินการ (${stats.active||0})` },
    { key:"ready",   label:`รอลูกค้ามารับ (${stats.ready||0})` },
    { key:"done",    label:"ปิดรายการแล้ว" },
    { key:"all",     label:"ทั้งหมด" },
  ];

  return (
    <div style={{ display:"flex", gap:16, alignItems:"flex-start" }}>
      {/* Left: list */}
      <div style={{ flex:1, minWidth:0, paddingRight: selected ? 340 : 0, transition:"padding-right .2s" }}>
        {/* Stats */}
        <div style={{ display:"flex", gap:10, marginBottom:14, flexWrap:"wrap" }}>
          {[
            { label:"กำลังดำเนินการ", val:stats.active||0, bg:"#DBEAFE", color:"#1D4ED8" },
            { label:"รอลูกค้ามารับ",  val:stats.ready||0,  bg:"#D1FAE5", color:"#065F46" },
            { label:"ค้างชำระ", val:`฿${Number(stats.unpaidAmt||0).toLocaleString()}`, bg:"#FEE2E2", color:"#991B1B" },
            { label:"ปิดรายการ", val:stats.done||0, bg:"#F3F4F6", color:GRAY },
          ].map(s => (
            <div key={s.label} style={{ flex:"1 1 120px", background:s.bg, borderRadius:10, padding:"10px 14px" }}>
              <div style={{ fontSize:11, color:s.color, fontWeight:700 }}>{s.label}</div>
              <div style={{ fontSize:20, fontWeight:900, color:s.color }}>{s.val}</div>
            </div>
          ))}
        </div>

        {/* Header */}
        <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:10, flexWrap:"wrap" }}>
          <h1 style={{ fontSize:20, fontWeight:900, color:NAVY }}>🔄 ฝากเติมแก๊ส</h1>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="ค้นหาชื่อ/เบอร์/เลขที่" style={{ flex:1, minWidth:140, padding:"7px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:13 }} />
          <input type="date" value={date} onChange={e => setDate(e.target.value)} style={{ padding:"7px 10px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:13 }} />
          {date && <button onClick={() => setDate("")} style={{ fontSize:12, padding:"4px 10px", borderRadius:6, border:"1px solid #EF4444", background:"white", color:"#991B1B", cursor:"pointer", fontWeight:700 }}>✕</button>}
          <button onClick={() => setShowForm(true)} style={{ padding:"8px 16px", borderRadius:8, border:"none", background:NAVY, color:WHITE, fontSize:13, fontWeight:800, cursor:"pointer" }}>+ รับฝาก</button>
        </div>

        {/* Tabs */}
        <div style={{ display:"flex", gap:4, marginBottom:12, borderBottom:"2px solid #E5E7EB" }}>
          {TABS.map(t => (
            <button key={t.key} onClick={() => setTab(t.key)} style={{ padding:"7px 14px", border:"none", background:"none", fontSize:12, fontWeight:700, cursor:"pointer", color: tab===t.key ? NAVY : GRAY, borderBottom: tab===t.key ? `2px solid ${NAVY}` : "2px solid transparent", marginBottom:-2 }}>{t.label}</button>
          ))}
        </div>

        {/* List */}
        {loading ? <p style={{ textAlign:"center", color:GRAY, padding:30 }}>กำลังโหลด...</p> : rows.length === 0 ? <p style={{ textAlign:"center", color:GRAY, padding:30 }}>ไม่พบรายการ</p> : rows.map(r => {
          const wst = ws(r.workStatus); const pst = ps(r.payStatus);
          const remaining = Number(r.totalAmount) - Number(r.paidAmount);
          return (
            <div key={r.id} onClick={() => setSelected(r)} style={{ background: selected?.id===r.id ? "#EEF2FF" : WHITE, borderRadius:12, padding:"12px 14px", marginBottom:8, boxShadow:"0 1px 4px rgba(0,0,0,.07)", cursor:"pointer", border: selected?.id===r.id ? `2px solid ${NAVY}` : "2px solid transparent" }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start" }}>
                <div>
                  <div style={{ display:"flex", gap:6, alignItems:"center", flexWrap:"wrap", marginBottom:4 }}>
                    <span style={{ fontSize:12, fontWeight:700, color:NAVY }}>{r.refNumber}</span>
                    <span style={{ fontSize:11, padding:"2px 8px", borderRadius:6, fontWeight:700, background:wst.bg, color:wst.color }}>{wst.label}</span>
                    <span style={{ fontSize:11, padding:"2px 8px", borderRadius:6, fontWeight:700, background:pst.bg, color:pst.color }}>{pst.label}</span>
                  </div>
                  <p style={{ fontSize:13, fontWeight:700, color:NAVY, marginBottom:2 }}>{r.customerName} · {r.customerPhone}</p>
                  <p style={{ fontSize:12, color:GRAY }}>{r.brandName} {r.weightKg}กก. × {r.qty} ถัง · ฿{Number(r.totalAmount).toLocaleString()}</p>
                  {remaining > 0 && <p style={{ fontSize:11, color:"#DC2626", fontWeight:700 }}>ค้างชำระ ฿{remaining.toLocaleString()}</p>}
                  <p style={{ fontSize:11, color:GRAY, marginTop:2 }}>รับฝาก {r.receivedAt}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Right: detail panel */}
      {selected && (() => {
        const wst = ws(selected.workStatus); const pst = ps(selected.payStatus);
        const remaining = Number(selected.totalAmount) - Number(selected.paidAmount);
        return (
          <div style={{ position:"fixed", top:60, right:16, width:320, background:WHITE, borderRadius:14, padding:20, boxShadow:"0 4px 24px rgba(0,0,0,.12)", maxHeight:"calc(100vh - 76px)", overflowY:"auto", zIndex:999 }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
              <h2 style={{ fontSize:15, fontWeight:900, color:NAVY }}>{selected.refNumber}</h2>
              <button onClick={() => setSelected(null)} style={{ background:"none", border:"none", fontSize:20, color:GRAY, cursor:"pointer" }}>✕</button>
            </div>

            {[
              ["👤 ลูกค้า",   `${selected.customerName} · ${selected.customerPhone||"-"}`],
              ["🛢 ถัง",      `${selected.brandName} ${selected.weightKg}กก. × ${selected.qty} ถัง`],
              ["💰 ยอดรวม",  `฿${Number(selected.totalAmount).toLocaleString()}`],
              ["✅ จ่ายแล้ว", `฿${Number(selected.paidAmount).toLocaleString()}`],
              ["⏳ ค้างชำระ", remaining > 0 ? `฿${remaining.toLocaleString()}` : "-"],
              ["📅 รับฝาก",  selected.receivedAt || "-"],
              ["📅 ส่งเติม",  selected.sentAt || "-"],
              ["📅 ถังกลับ",  selected.returnedAt || "-"],
              ["📅 ลูกค้ารับ",selected.pickedAt || "-"],
            ].map(([k,v]) => (
              <div key={k} style={{ display:"flex", gap:8, padding:"6px 0", borderBottom:"1px solid #F3F4F6", fontSize:12 }}>
                <span style={{ color:GRAY, flexShrink:0, width:80 }}>{k}</span>
                <span style={{ color:NAVY, wordBreak:"break-word" }}>{v||"-"}</span>
              </div>
            ))}

            {selected.note && <div style={{ marginTop:8, background:"#FFF7ED", borderRadius:8, padding:"8px 10px", fontSize:12, color:"#92400E" }}>💬 {selected.note}</div>}

            {/* สถานะการดำเนินงาน */}
            <div style={{ marginTop:14 }}>
              <p style={{ fontSize:12, fontWeight:700, color:NAVY, marginBottom:6 }}>สถานะการดำเนินงาน</p>
              <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
                {WORK_STATUS.map(s => (
                  <button key={s.key} onClick={() => updateStatus(selected.id, "workStatus", s.key)} style={{ padding:"7px 10px", borderRadius:8, border:"none", fontSize:12, fontWeight:700, cursor:"pointer", textAlign:"left", background: selected.workStatus===s.key ? s.bg : "#F9FAFB", color: selected.workStatus===s.key ? s.color : GRAY }}>
                    {selected.workStatus===s.key ? "▶ " : "   "}{s.label}
                  </button>
                ))}
              </div>
            </div>

            {/* ชำระเงิน */}
            <div style={{ marginTop:14 }}>
              <p style={{ fontSize:12, fontWeight:700, color:NAVY, marginBottom:6 }}>ประวัติการชำระเงิน</p>
              {(selected.payments||[]).length === 0 ? <p style={{ fontSize:12, color:GRAY }}>ยังไม่มีการชำระ</p> : (selected.payments||[]).map((p,i) => (
                <div key={i} style={{ fontSize:12, padding:"4px 0", borderBottom:"1px solid #F3F4F6" }}>
                  <span style={{ color:NAVY, fontWeight:700 }}>฿{Number(p.amount).toLocaleString()}</span>
                  <span style={{ color:GRAY }}> · {p.method==="cash" ? "เงินสด" : "โอน"} · {new Date(p.paidAt).toLocaleDateString("th-TH",{day:"numeric",month:"short"})}</span>
                </div>
              ))}
              {remaining > 0 && (
                <button onClick={() => { setPayModal(selected); setPayForm({ amount: String(remaining), method:"cash", note:"" }); }} style={{ marginTop:8, width:"100%", padding:"8px", borderRadius:8, border:"none", background:"#1D4ED8", color:WHITE, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                  💳 รับชำระเงิน ฿{remaining.toLocaleString()}
                </button>
              )}
            </div>

            <button onClick={() => deleteRow(selected.id)} style={{ marginTop:14, width:"100%", padding:"7px", borderRadius:8, border:"1.5px solid #EF4444", background:WHITE, color:"#DC2626", fontSize:12, fontWeight:700, cursor:"pointer" }}>🗑 ลบรายการ</button>
          </div>
        );
      })()}

      {/* Create form modal */}
      {showForm && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.5)", zIndex:9999, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:WHITE, borderRadius:16, padding:24, width:"100%", maxWidth:420, maxHeight:"90vh", overflowY:"auto" }}>
            <h3 style={{ margin:"0 0 16px", color:NAVY }}>🔄 บันทึกรับฝากถัง</h3>
            {[
              ["ชื่อลูกค้า *", <input value={form.customerName} onChange={e => setForm(f=>({...f,customerName:e.target.value}))} style={INP} placeholder="ชื่อลูกค้า" />],
              ["เบอร์โทร", <input value={form.customerPhone} onChange={e => setForm(f=>({...f,customerPhone:e.target.value}))} style={INP} placeholder="เบอร์โทร" />],
              ["ยี่ห้อแก๊ส *", <select value={form.brandName} onChange={e => setForm(f=>({...f,brandName:e.target.value}))} style={INP}>
                <option value="">-- เลือกยี่ห้อ --</option>
                {BRANDS.map(b => <option key={b} value={b}>{b}</option>)}
              </select>],
              ["ขนาดถัง (กก.) *", <select value={form.weightKg} onChange={e => setForm(f=>({...f,weightKg:e.target.value}))} style={INP}>
                <option value="">-- เลือกขนาด --</option>
                {WEIGHTS.map(w => <option key={w} value={w}>{w} กก.</option>)}
              </select>],
              ["จำนวนถัง *", <input type="number" min={1} value={form.qty} onChange={e => setForm(f=>({...f,qty:e.target.value}))} style={INP} />],
              ["ราคาต่อถัง (บาท) *", <input type="number" min={0} value={form.pricePerTank} onChange={e => setForm(f=>({...f,pricePerTank:e.target.value}))} style={INP} placeholder="0" />],
              ["วันที่รับฝาก", <input type="date" value={form.receivedAt} onChange={e => setForm(f=>({...f,receivedAt:e.target.value}))} style={INP} />],
              ["หมายเหตุ", <input value={form.note} onChange={e => setForm(f=>({...f,note:e.target.value}))} style={INP} placeholder="หมายเหตุ (ถ้ามี)" />],
            ].map(([label, el]) => (
              <div key={label} style={{ marginBottom:10 }}>
                <p style={{ fontSize:12, color:GRAY, marginBottom:4 }}>{label}</p>
                {el}
              </div>
            ))}

            {totalAmt > 0 && <div style={{ background:"#EFF6FF", borderRadius:8, padding:"8px 12px", marginBottom:10, fontSize:13, fontWeight:700, color:NAVY }}>
              ยอดรวม: ฿{totalAmt.toLocaleString()}
            </div>}

            <div style={{ marginBottom:14 }}>
              <p style={{ fontSize:12, color:GRAY, marginBottom:4 }}>รับชำระทันที (ถ้ามี)</p>
              <div style={{ display:"flex", gap:8 }}>
                <input type="number" min={0} value={form.paidNow} onChange={e => setForm(f=>({...f,paidNow:e.target.value}))} style={{...INP, flex:1}} placeholder="0" />
                <select value={form.payMethod} onChange={e => setForm(f=>({...f,payMethod:e.target.value}))} style={{...INP, flex:1}}>
                  <option value="cash">เงินสด</option>
                  <option value="qr">โอน</option>
                </select>
              </div>
            </div>

            <div style={{ display:"flex", gap:8 }}>
              <button onClick={() => { setShowForm(false); setForm(EMPTY_FORM); }} style={{ flex:1, padding:"10px", borderRadius:10, border:"1.5px solid #E5E7EB", background:"#F9FAFB", color:GRAY, fontWeight:700, cursor:"pointer" }}>ยกเลิก</button>
              <button onClick={saveNew} disabled={saving} style={{ flex:2, padding:"10px", borderRadius:10, border:"none", background:NAVY, color:WHITE, fontWeight:700, cursor:"pointer", opacity:saving?0.6:1 }}>
                {saving ? "กำลังบันทึก..." : "✅ บันทึกรายการ"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment modal */}
      {payModal && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.5)", zIndex:9999, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div style={{ background:WHITE, borderRadius:16, padding:24, width:"100%", maxWidth:360 }}>
            <h3 style={{ margin:"0 0 4px", color:NAVY }}>💳 รับชำระเงิน</h3>
            <p style={{ fontSize:12, color:GRAY, margin:"0 0 16px" }}>{payModal.refNumber} · ค้างชำระ ฿{(Number(payModal.totalAmount)-Number(payModal.paidAmount)).toLocaleString()}</p>
            <div style={{ marginBottom:10 }}>
              <p style={{ fontSize:12, color:GRAY, marginBottom:4 }}>จำนวนเงิน</p>
              <input type="number" min={1} value={payForm.amount} onChange={e => setPayForm(f=>({...f,amount:e.target.value}))} style={INP} />
            </div>
            <div style={{ marginBottom:10 }}>
              <p style={{ fontSize:12, color:GRAY, marginBottom:4 }}>ช่องทาง</p>
              <div style={{ display:"flex", gap:6 }}>
                {[["cash","เงินสด"],["qr","โอน"]].map(([v,l]) => (
                  <button key={v} onClick={() => setPayForm(f=>({...f,method:v}))} style={{ flex:1, padding:"8px", borderRadius:8, border:`2px solid ${payForm.method===v?NAVY:"#E5E7EB"}`, background:payForm.method===v?"#EEF2FF":WHITE, color:payForm.method===v?NAVY:GRAY, fontWeight:700, fontSize:13, cursor:"pointer" }}>{l}</button>
                ))}
              </div>
            </div>
            <div style={{ display:"flex", gap:8, marginTop:16 }}>
              <button onClick={() => setPayModal(null)} style={{ flex:1, padding:"10px", borderRadius:10, border:"1.5px solid #E5E7EB", background:"#F9FAFB", color:GRAY, fontWeight:700, cursor:"pointer" }}>ยกเลิก</button>
              <button onClick={addPayment} style={{ flex:2, padding:"10px", borderRadius:10, border:"none", background:"#1D4ED8", color:WHITE, fontWeight:700, cursor:"pointer" }}>✅ บันทึก</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const INP = { width:"100%", padding:"8px 12px", borderRadius:8, border:"1.5px solid #E5E7EB", fontSize:13, boxSizing:"border-box" };
