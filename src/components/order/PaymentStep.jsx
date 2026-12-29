const NAVY  = "#1A2B6B";
const GRAY  = "#6B7280";
const WHITE = "#FFFFFF";

export default function PaymentStep({ selected, onSelect }) {
  return (
    <div>
      <p style={{ fontSize: 13, fontWeight: 700, color: NAVY, marginBottom: 10 }}>💳 เลือกวิธีชำระเงิน</p>
      <div style={{ display: "flex", gap: 10, marginBottom: 12 }}>
        {[
          { id: "cash", icon: "💵", label: "เงินสด", desc: "ชำระตอนรับของ" },
          { id: "qr",   icon: "📱", label: "โอนเงิน", desc: "ทางร้านจะส่ง QR ผ่าน LINE" },
        ].map(m => (
          <div key={m.id} onClick={() => onSelect(m.id)} style={{
            flex: 1, padding: "12px 10px", borderRadius: 12,
            border: `2px solid ${selected === m.id ? NAVY : "#E5E7EB"}`,
            background: selected === m.id ? "#EEF2FF" : WHITE,
            cursor: "pointer", textAlign: "center",
          }}>
            <div style={{ fontSize: 24 }}>{m.icon}</div>
            <div style={{ fontSize: 13, fontWeight: 800, color: NAVY }}>{m.label}</div>
            <div style={{ fontSize: 10, color: GRAY }}>{m.desc}</div>
          </div>
        ))}
      </div>

      {selected === "qr" && (
        <div style={{ background: "#EEF2FF", borderRadius: 12, padding: "14px 16px", display: "flex", gap: 10, alignItems: "flex-start" }}>
          <div style={{ fontSize: 22, flexShrink: 0 }}>📲</div>
          <div>
            <p style={{ fontSize: 13, fontWeight: 700, color: NAVY, marginBottom: 4 }}>ทางร้านจะส่ง QR Code ให้ทาง LINE</p>
            <p style={{ fontSize: 12, color: GRAY, lineHeight: 1.6 }}>
              หลังจากร้านได้รับออเดอร์แล้ว ทางร้านจะส่ง QR Code สำหรับชำระเงินผ่านทาง LINE ให้นะคะ
            </p>
          </div>
        </div>
      )}

      {selected === "cash" && (
        <div style={{ background: "#F0FDF4", borderRadius: 12, padding: "14px 16px", display: "flex", gap: 10, alignItems: "flex-start" }}>
          <div style={{ fontSize: 22, flexShrink: 0 }}>💵</div>
          <div>
            <p style={{ fontSize: 13, fontWeight: 700, color: "#065F46", marginBottom: 4 }}>ชำระเงินสดตอนรับของ</p>
            <p style={{ fontSize: 12, color: GRAY, lineHeight: 1.6 }}>
              เตรียมเงินสดให้พร้อมเมื่อพนักงานมาส่งสินค้านะคะ
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
