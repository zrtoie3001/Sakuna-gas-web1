import { useState, useEffect, useCallback, useRef } from "react";
import qrBase64 from "../assets/qrBase64.js";
import { useNavigate, useSearchParams } from "react-router-dom";
import api from "../utils/api.js";

const NAVY   = "#1A2B6B";
const ORANGE = "#F47B20";
const WHITE  = "#FFFFFF";
const GRAY   = "#6B7280";

// สยาม and ยูนิค share the same stock pool — find stock from either brand
const SHARED_BRANDS = ["ยูนิค", "สยาม"];
const ALL_WEIGHTS = [4, 7, 8, 11.5, 13.5, 15, 48];
const DEFAULT_PRICE = { 4: 200, 7: 305, 8: 320, 11.5: 420, 13.5: 435, 15: 450, 48: 1485 };

function findStockByBrand(gasStocks, brandName, weight) {
  // Try exact match first, then partner brand if empty
  const exact = gasStocks.find(s => s.brandName === brandName && Number(s.weightKg) === Number(weight));
  if (exact) return exact;
  if (SHARED_BRANDS.includes(brandName)) {
    return gasStocks.find(s => SHARED_BRANDS.includes(s.brandName) && Number(s.weightKg) === Number(weight)) || null;
  }
  return null;
}

function sharedStockQty(gasStocks, brandName, weight, field) {
  if (SHARED_BRANDS.includes(brandName)) {
    return SHARED_BRANDS.reduce((sum, bn) => {
      const s = gasStocks.find(x => x.brandName === bn && Number(x.weightKg) === Number(weight));
      return sum + (Number(s?.[field]) || 0);
    }, 0);
  }
  const s = gasStocks.find(x => x.brandName === brandName && Number(x.weightKg) === Number(weight));
  return Number(s?.[field]) || 0;
}

const STATUSES = [
  { key: "",                  label: "ทั้งหมด" },
  { key: "pending",           label: "รอรับงาน",       bg: "#FEF3C7", color: "#92400E" },
  { key: "preparing",         label: "เตรียมสินค้า",   bg: "#DBEAFE", color: "#1E40AF" },
  { key: "out_for_delivery",  label: "กำลังส่ง",       bg: "#E0F2FE", color: "#075985" },
  { key: "near_destination",  label: "ใกล้ถึง",        bg: "#D1FAE5", color: "#065F46" },
  { key: "delivered",         label: "ส่งสำเร็จ",      bg: "#D1FAE5", color: "#065F46" },
  { key: "cancelled",         label: "ยกเลิก",         bg: "#FEE2E2", color: "#991B1B" },
];

const todayStr = () => new Date().toISOString().slice(0, 10);
// Cross-platform select style — appearance:none prevents Windows OS popup
// that closes on React re-renders; custom arrow via backgroundImage
const SEL = (extra = {}) => ({
  width: "100%", padding: "9px 12px", paddingRight: 32, borderRadius: 8,
  border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box",
  WebkitAppearance: "none", appearance: "none",
  backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%236B7280' d='M6 8L1 3h10z'/%3E%3C/svg%3E\")",
  backgroundRepeat: "no-repeat", backgroundPosition: "right 10px center",
  ...extra,
});
const EMPTY_ORDER = () => ({ customerName: "", customerPhone: "", brandId: "", productId: "", qty: 1, unitPrice: "", paymentMethod: "cash", deliveryAddress: "", note: "", orderType: "gas", liftingFloors: "", scheduledDate: "", orderDate: todayStr(), equipId: "", equipName: "" });
const LIFTING_RATE = (weightKg) => { const w = Number(weightKg); if (w <= 4) return 5; if ([7, 8, 11.5, 13.5, 15].includes(w) || w >= 15) return 10; return 0; };

// ── Leaflet singleton loader ────────────────────────────────────────────────
let _leafletLoaded = false;
function ensureLeaflet(cb) {
  if (window.L) { cb(); return; }
  if (_leafletLoaded) { const iv = setInterval(() => { if (window.L) { clearInterval(iv); cb(); } }, 100); return; }
  _leafletLoaded = true;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css";
  document.head.appendChild(link);
  const s = document.createElement("script");
  s.src = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js";
  s.onload = cb;
  document.head.appendChild(s);
}

// ── MapPinModal — module-level to prevent remount on zoom ──────────────────
function MapPinModal({ customerPhone, customerAddress, savedLoc: initLoc, onClose, onSaved }) {
  const mapRef       = useRef(null);
  const mapObjRef    = useRef(null);
  const pinMarkerRef = useRef(null);
  const gpsMarkerRef = useRef(null);
  const [pinLat, setPinLat]   = useState(null);
  const [pinLng, setPinLng]   = useState(null);
  const [gpsStatus, setGpsStatus] = useState("loading");
  const [mapReady, setMapReady]   = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved]   = useState(false);
  const [saveError, setSaveError] = useState("");
  const [searchQ, setSearchQ]     = useState("");
  const [searchRes, setSearchRes] = useState([]);
  const [searching, setSearching] = useState(false);
  const searchTimer = useRef(null);
  const [nearbySuggestions, setNearbySuggestions] = useState([]);
  const [dismissedNearby, setDismissedNearby] = useState(false);

  function placePinMarker(map, lat, lng, label) {
    if (pinMarkerRef.current) pinMarkerRef.current.remove();
    const icon = window.L.divIcon({
      className: "",
      html: `<div style="font-size:30px;line-height:1;filter:drop-shadow(0 2px 4px rgba(0,0,0,.5))">📍</div>`,
      iconSize: [30, 30], iconAnchor: [15, 30],
    });
    pinMarkerRef.current = window.L.marker([lat, lng], { icon, draggable: true })
      .addTo(map).bindPopup(label || "📍 ตำแหน่งลูกค้า").openPopup();
    pinMarkerRef.current.on("dragend", e => { const p = e.target.getLatLng(); setPinLat(p.lat); setPinLng(p.lng); });
    setPinLat(lat); setPinLng(lng);
  }

  function placeGpsMarker(map, lat, lng) {
    if (gpsMarkerRef.current) gpsMarkerRef.current.remove();
    const icon = window.L.divIcon({
      className: "",
      html: `<div style="width:18px;height:18px;border-radius:50%;background:#1D4ED8;border:3px solid #fff;box-shadow:0 2px 10px rgba(29,78,216,.7)"></div>`,
      iconSize: [18, 18], iconAnchor: [9, 9],
    });
    gpsMarkerRef.current = window.L.marker([lat, lng], { icon, zIndexOffset: -100 })
      .addTo(map).bindPopup("📡 ตำแหน่งของคุณ");
  }

  function initMap(lat, lng, zoom = 17) {
    if (mapObjRef.current || !mapRef.current || !window.L) return;
    const map = window.L.map(mapRef.current, { zoomControl: true }).setView([lat, lng], zoom);
    window.L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
      attribution: "© Esri © OpenStreetMap contributors", maxZoom: 20, maxNativeZoom: 19,
    }).addTo(map);
    mapObjRef.current = map;
    setMapReady(true);
    map.on("click", e => placePinMarker(map, e.latlng.lat, e.latlng.lng, "📍 ตำแหน่งที่เลือก"));
    return map;
  }

  useEffect(() => {
    ensureLeaflet(() => {
      if (initLoc?.latitude) {
        const lat = Number(initLoc.latitude); const lng = Number(initLoc.longitude);
        const map = initMap(lat, lng, 17);
        if (map) placePinMarker(map, lat, lng, customerAddress || "ตำแหน่งลูกค้า");
        if (navigator.geolocation) navigator.geolocation.getCurrentPosition(pos => {
          placeGpsMarker(mapObjRef.current, pos.coords.latitude, pos.coords.longitude);
          setGpsStatus("ok");
        }, () => setGpsStatus("error"), { enableHighAccuracy: true, timeout: 10000 });
        else setGpsStatus("error");
      } else {
        if (!navigator.geolocation) { setGpsStatus("error"); initMap(13.75, 100.5, 11); return; }
        navigator.geolocation.getCurrentPosition(pos => {
          const { latitude: glat, longitude: glng } = pos.coords;
          setGpsStatus("ok");
          const map = initMap(glat, glng, 17);
          if (map) { placeGpsMarker(map, glat, glng); placePinMarker(map, glat, glng, "📍 ตำแหน่งปัจจุบัน (ลากได้)"); }
        }, () => { setGpsStatus("error"); initMap(13.75, 100.5, 11); }, { enableHighAccuracy: true, timeout: 10000 });
      }
    });
    return () => { if (mapObjRef.current) { mapObjRef.current.remove(); mapObjRef.current = null; } };
  }, []);

  // Fetch nearby pinned locations with similar address
  useEffect(() => {
    if (!customerAddress || initLoc) return; // ถ้ามีพิกัดอยู่แล้วไม่ต้องแนะนำ
    api.get(`/api/v1/customers/location/nearby?address=${encodeURIComponent(customerAddress)}`)
      .then(r => { if (r.data?.length) setNearbySuggestions(r.data); })
      .catch(() => {});
  }, [customerAddress]);

  function goToGps() {
    if (gpsMarkerRef.current) { const p = gpsMarkerRef.current.getLatLng(); mapObjRef.current?.setView([p.lat, p.lng], 17); return; }
    if (navigator.geolocation) navigator.geolocation.getCurrentPosition(pos => {
      if (mapObjRef.current) { placeGpsMarker(mapObjRef.current, pos.coords.latitude, pos.coords.longitude); mapObjRef.current.setView([pos.coords.latitude, pos.coords.longitude], 17); }
      setGpsStatus("ok");
    }, () => setGpsStatus("error"), { enableHighAccuracy: true, timeout: 8000 });
  }

  function handleSearch(q) {
    setSearchQ(q); setSearchRes([]);
    clearTimeout(searchTimer.current);
    if (!q.trim()) return;
    setSearching(true);
    searchTimer.current = setTimeout(async () => {
      try {
        const r = await fetch(`https://search.longdo.com/mapsearch/json/search?keyword=${encodeURIComponent(q)}&key=5db9dd8bb58e53564cafa949ba22c267&limit=6`);
        const data = await r.json();
        setSearchRes(data.data || []);
      } catch {}
      setSearching(false);
    }, 500);
  }

  function pickSearchResult(item) {
    const lat = Number(item.lat); const lng = Number(item.lon);
    setSearchRes([]); setSearchQ("");
    if (mapObjRef.current) {
      mapObjRef.current.setView([lat, lng], 17);
      placePinMarker(mapObjRef.current, lat, lng, item.name || item.address || "📍 ตำแหน่งที่เลือก");
    }
  }

  async function savePin() {
    if (!pinLat || !pinLng) return;
    setSaving(true); setSaveError("");
    try {
      const r = await api.post("/api/v1/customers/location/save", {
        customerPhone, customerAddress,
        latitude: pinLat, longitude: pinLng,
        locationAccuracy: "APPROXIMATE", source: "STAFF_MAP_PIN",
      });
      setSaved(true);
      onSaved?.(r.data);
      setTimeout(() => onClose?.(), 1200);
    } catch (e) {
      setSaveError(e.response?.data?.error || "บันทึกไม่สำเร็จ กรุณาลองใหม่");
    }
    setSaving(false);
  }

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 2000, background: "#000", display: "flex", flexDirection: "column" }}>
      {/* Header */}
      <div style={{ background: "#1A2B6B", padding: "10px 14px", display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
        <button onClick={onClose} style={{ background: "none", border: "none", color: "#fff", fontSize: 22, cursor: "pointer", lineHeight: 1, padding: 0 }}>←</button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: "#fff", fontWeight: 800, fontSize: 14 }}>📍 ปักหมุดตำแหน่ง</div>
          <div style={{ color: "rgba(255,255,255,.6)", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{customerAddress}</div>
        </div>
        {pinLat && <a href={`https://www.google.com/maps/dir/?api=1&destination=${pinLat},${pinLng}`} target="_blank" rel="noreferrer"
          style={{ padding: "6px 10px", borderRadius: 8, background: "#1D4ED8", color: "#fff", fontSize: 12, fontWeight: 700, textDecoration: "none", whiteSpace: "nowrap" }}>🧭 นำทาง</a>}
      </div>

      {/* Search */}
      <div style={{ background: "#fff", padding: "8px 12px", flexShrink: 0, position: "relative", zIndex: 600 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, background: "#F3F4F6", borderRadius: 10, padding: "7px 12px" }}>
          <span style={{ fontSize: 16 }}>🔍</span>
          <input value={searchQ} onChange={e => handleSearch(e.target.value)}
            placeholder="ค้นหาถนน ซอย สถานที่..."
            style={{ flex: 1, border: "none", background: "transparent", fontSize: 14, outline: "none" }} />
          {searching && <span style={{ fontSize: 12, color: "#9CA3AF" }}>⏳</span>}
          {searchQ && <button onClick={() => { setSearchQ(""); setSearchRes([]); }} style={{ background: "none", border: "none", fontSize: 16, cursor: "pointer", color: "#9CA3AF" }}>✕</button>}
        </div>
        {searchRes.length > 0 && (
          <div style={{ position: "absolute", left: 12, right: 12, top: "100%", background: "#fff", borderRadius: 10, boxShadow: "0 4px 20px rgba(0,0,0,.15)", maxHeight: 240, overflowY: "auto", zIndex: 700 }}>
            {searchRes.map((item, i) => (
              <div key={i} onMouseDown={() => pickSearchResult(item)}
                style={{ padding: "9px 14px", borderBottom: i < searchRes.length-1 ? "1px solid #F3F4F6" : "none", cursor: "pointer", fontSize: 13, color: "#1F2937" }}>
                📍 {item.name}{item.address ? ` — ${item.address}` : ""}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Nearby suggestions */}
      {!dismissedNearby && nearbySuggestions.length > 0 && (
        <div style={{ background: "#FEF3C7", padding: "8px 12px", flexShrink: 0, borderBottom: "1px solid #FCD34D" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: "#92400E" }}>💡 เคยปักหมุดที่อยู่ใกล้เคียงไว้แล้ว ใช้พิกัดเดิมได้เลย</span>
            <button onClick={() => setDismissedNearby(true)} style={{ background: "none", border: "none", color: "#92400E", fontSize: 16, cursor: "pointer", lineHeight: 1, padding: 0 }}>✕</button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {nearbySuggestions.map((s, i) => (
              <button key={i} onClick={() => {
                if (mapObjRef.current) {
                  mapObjRef.current.setView([Number(s.latitude), Number(s.longitude)], 17);
                  placePinMarker(mapObjRef.current, Number(s.latitude), Number(s.longitude), s.customerAddress || "📍 พิกัดเดิม");
                }
                setDismissedNearby(true);
              }} style={{ background: "#FFF", border: "1.5px solid #FCD34D", borderRadius: 8, padding: "6px 10px", textAlign: "left", cursor: "pointer", fontSize: 12, color: "#1F2937", fontWeight: 700 }}>
                📍 {s.customerAddress}{s.customerPhone ? ` · ${s.customerPhone}` : ""}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Map */}
      <div style={{ position: "relative", flex: 1 }}>
        <div ref={mapRef} style={{ width: "100%", height: "100%" }} />
        {!mapReady && (
          <div style={{ position: "absolute", inset: 0, background: "#1a1a2e", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", zIndex: 10 }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>📡</div>
            <div style={{ color: "#fff", fontSize: 14, fontWeight: 700 }}>กำลังหาตำแหน่ง GPS...</div>
          </div>
        )}
        {mapReady && (
          <button onClick={goToGps} style={{ position: "absolute", bottom: 16, right: 16, zIndex: 500, width: 46, height: 46, borderRadius: "50%", border: "none", background: "#fff", boxShadow: "0 2px 10px rgba(0,0,0,.35)", fontSize: 22, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
            {gpsStatus === "loading" ? "⏳" : gpsStatus === "error" ? "📵" : "📡"}
          </button>
        )}
        {mapReady && (
          <div style={{ position: "absolute", top: 10, left: "50%", transform: "translateX(-50%)", zIndex: 500, background: "rgba(0,0,0,.6)", color: "#fff", fontSize: 11, padding: "5px 12px", borderRadius: 20, pointerEvents: "none", whiteSpace: "nowrap" }}>
            แตะแผนที่เพื่อปักหมุด · ลากหมุดเพื่อเลื่อน
          </div>
        )}
      </div>

      {/* Footer */}
      <div style={{ background: "#fff", padding: "12px 14px", flexShrink: 0 }}>
        {saveError && <div style={{ fontSize: 12, color: "#DC2626", marginBottom: 8, textAlign: "center" }}>⚠️ {saveError}</div>}
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <div style={{ flex: 1, fontSize: 12, color: "#6B7280", minWidth: 0 }}>
            {pinLat ? <span style={{ color: "#059669" }}>📍 {Number(pinLat).toFixed(5)}, {Number(pinLng).toFixed(5)}</span>
              : <span>{gpsStatus === "loading" ? "⏳ รอ GPS..." : "แตะบนแผนที่เพื่อปักหมุด"}</span>}
          </div>
          {saved ? <span style={{ fontSize: 13, color: "#059669", fontWeight: 700, whiteSpace: "nowrap" }}>✅ บันทึกแล้ว</span>
            : <button onClick={savePin} disabled={!pinLat || saving} style={{ padding: "9px 18px", borderRadius: 10, border: "none", background: !pinLat ? "#E5E7EB" : "#F47B20", color: !pinLat ? "#6B7280" : "#fff", fontSize: 13, fontWeight: 700, cursor: !pinLat ? "default" : "pointer", whiteSpace: "nowrap" }}>
                {saving ? "⏳..." : "📍 บันทึกหมุด"}
              </button>}
        </div>
      </div>
    </div>
  );
}

function LocationSaveButton({ customerPhone, customerAddress }) {
  const [savedLoc, setSavedLoc] = useState(null);
  const [showMap, setShowMap]   = useState(false);

  useEffect(() => {
    const params = new URLSearchParams();
    if (customerPhone) params.set("phone", customerPhone);
    else if (customerAddress) params.set("address", customerAddress);
    else return;
    api.get(`/api/v1/customers/location/by-contact?${params}`)
      .then(r => setSavedLoc(r.data)).catch(() => {});
  }, [customerPhone, customerAddress]);

  return (
    <>
      {showMap && <MapPinModal customerPhone={customerPhone} customerAddress={customerAddress} savedLoc={savedLoc}
        onClose={() => setShowMap(false)} onSaved={loc => { setSavedLoc(loc); }} />}
      <div style={{ marginTop: 10, background: "#F0F9FF", borderRadius: 10, padding: "10px 12px", border: "1.5px solid #BAE6FD" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: "#0369A1" }}>
            {savedLoc ? "📍 มีพิกัดแล้ว" : "📍 ยังไม่มีพิกัด"}
          </span>
          <button onClick={() => setShowMap(true)}
            style={{ padding: "5px 12px", borderRadius: 7, border: "none", background: "#0369A1", color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
            🗺️ เปิดแผนที่ปักหมุด
          </button>
        </div>
        {savedLoc && (
          <div style={{ fontSize: 11, color: "#0C4A6E", display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
            <span>{Number(savedLoc.latitude).toFixed(6)}, {Number(savedLoc.longitude).toFixed(6)}</span>
            <a href={`https://www.google.com/maps?q=${savedLoc.latitude},${savedLoc.longitude}`} target="_blank" rel="noreferrer"
              style={{ color: "#0369A1", fontWeight: 700, textDecoration: "none" }}>🗺 ดูแผนที่</a>
            <a href={`https://www.google.com/maps/dir/?api=1&destination=${savedLoc.latitude},${savedLoc.longitude}`}
              target="_blank" rel="noreferrer" style={{ color: "#7C3AED", fontWeight: 700, textDecoration: "none" }}>🧭 นำทาง</a>
          </div>
        )}
      </div>
    </>
  );
}

function CustomerAutocomplete({ value, onChange, onSelect, placeholder, type = "text", disabled = false, field = "" }) {
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const timer = useRef(null);

  function search(q) {
    if (disabled) return;
    clearTimeout(timer.current);
    if (!q || q.length < 1) { setSuggestions([]); setOpen(false); return; }
    timer.current = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q });
        if (field) params.set("field", field);
        const r = await api.get(`/api/v1/orders/customer-suggestions?${params}`);
        const data = r.data || [];
        setSuggestions(data);
        setOpen(data.length > 0);
      } catch (err) {
        console.error("autocomplete error:", err);
      }
    }, 200);
  }

  return (
    <div style={{ position: "relative" }}>
      <input
        type={type}
        value={value}
        onChange={e => { onChange(e.target.value); search(e.target.value); }}
        onBlur={() => setTimeout(() => setOpen(false), 200)}
        placeholder={placeholder || "ไม่ระบุได้"}
        style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }}
      />
      {open && suggestions.length > 0 && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "#fff", border: "2px solid #E5E7EB", borderRadius: 8, zIndex: 9999, maxHeight: 260, overflowY: "auto", boxShadow: "0 6px 20px rgba(0,0,0,.15)" }}>
          {suggestions.map((c, i) => (
            <div key={i} onMouseDown={() => { onSelect(c); setOpen(false); setSuggestions([]); }}
              style={{ padding: "10px 14px", fontSize: 13, cursor: "pointer", borderBottom: "1px solid #F3F4F6", background: "#fff" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <strong style={{ color: "#1A2B6B", fontSize: 14 }}>{c.customerName}</strong>
                {c.customerPhone && <span style={{ color: "#6B7280", fontSize: 12 }}>{c.customerPhone}</span>}
              </div>
              {(c.brandName || c.productName) && (
                <div style={{ fontSize: 11, color: "#059669", marginTop: 2, fontWeight: 700 }}>
                  ⛽ {c.brandName}{c.weightKg ? ` ${c.weightKg}กก.` : ""}{c.productName && !c.weightKg ? ` · ${c.productName}` : ""}
                  {c.unitPrice ? <span style={{ color: "#D97706", marginLeft: 6 }}>฿{Number(c.unitPrice).toLocaleString()}</span> : ""}
                </div>
              )}
              {c.addresses?.[0] && <div style={{ fontSize: 11, color: "#9CA3AF", marginTop: 2 }}>📍 {c.addresses[0]}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Searchable equipment combobox — type to filter, click to select
function EquipSearchSelect({ equipList, value, onChange, placeholder = "-- เลือกอุปกรณ์ --", style = {} }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const openRef = useRef(false); // ref-based flag so document handler never calls setState when closed
  const selected = equipList.find(e => e.id === value);

  useEffect(() => { openRef.current = open; }, [open]);

  useEffect(() => {
    if (selected) setQuery("");
  }, [value]);

  useEffect(() => {
    // Only call setOpen when actually open — avoids React setState processing on every click
    const handler = e => {
      if (openRef.current && ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const groups = [
    { label: "🔧 อะไหล่/อุปกรณ์", items: equipList.filter(x => x.category !== "stove") },
    { label: "🍳 ประเภทเตา", items: equipList.filter(x => x.category === "stove") },
  ].map(g => ({ ...g, items: g.items.filter(e => !query || e.name.toLowerCase().includes(query.toLowerCase())) }))
   .filter(g => g.items.length > 0);

  const displayText = selected ? `${selected.name} · ฿${Number(selected.price).toLocaleString()}` : "";

  return (
    <div ref={ref} style={{ position: "relative", ...style }}>
      <div style={{ display: "flex", alignItems: "center", border: `2px solid ${open ? "#3B82F6" : "#BAE6FD"}`, borderRadius: 8, background: "#fff", cursor: "text" }}
        onClick={() => { setOpen(true); }}>
        {!open && selected ? (
          <div style={{ flex: 1, padding: "9px 12px", fontSize: 14, color: "#1A2B6B" }}>{displayText}</div>
        ) : (
          <input
            autoFocus={open}
            value={query}
            onChange={e => { setQuery(e.target.value); setOpen(true); }}
            onFocus={() => setOpen(true)}
            placeholder={selected ? displayText : placeholder}
            style={{ flex: 1, padding: "9px 12px", fontSize: 14, border: "none", outline: "none", background: "transparent", color: "#1A2B6B" }}
          />
        )}
        <span style={{ padding: "0 10px", color: "#9CA3AF", fontSize: 12 }}>▾</span>
      </div>
      {open && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, zIndex: 999, background: "#fff", border: "2px solid #BAE6FD", borderRadius: 8, boxShadow: "0 4px 16px rgba(0,0,0,0.12)", maxHeight: 260, overflowY: "auto", marginTop: 2 }}>
          {!selected && (
            <div onClick={() => { onChange(null, null); setQuery(""); setOpen(false); }}
              style={{ padding: "9px 14px", fontSize: 13, color: "#9CA3AF", cursor: "pointer", borderBottom: "1px solid #F3F4F6" }}>
              {placeholder}
            </div>
          )}
          {groups.length === 0 && <div style={{ padding: "10px 14px", fontSize: 13, color: "#9CA3AF" }}>ไม่พบรายการ</div>}
          {groups.map(g => (
            <div key={g.label}>
              <div style={{ padding: "5px 14px 3px", fontSize: 11, fontWeight: 700, color: "#6B7280", background: "#F9FAFB" }}>{g.label}</div>
              {g.items.map(eq => (
                <div key={eq.id}
                  onClick={() => { onChange(eq.id, eq); setQuery(""); setOpen(false); }}
                  style={{ padding: "9px 14px", fontSize: 13, cursor: "pointer", color: eq.id === value ? "#1A2B6B" : "#374151", fontWeight: eq.id === value ? 700 : 400, background: eq.id === value ? "#EFF6FF" : "transparent" }}
                  onMouseEnter={e => e.currentTarget.style.background = "#F0F9FF"}
                  onMouseLeave={e => e.currentTarget.style.background = eq.id === value ? "#EFF6FF" : "transparent"}>
                  {eq.name} <span style={{ color: "#D97706", fontWeight: 700 }}>฿{Number(eq.price).toLocaleString()}</span>
                  <span style={{ color: "#9CA3AF", fontSize: 11, marginLeft: 6 }}>มี {eq.qty} ชิ้น</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ExtraItemPicker({ equipList, onAdd }) {
  const [id, setId] = useState("");
  const [qty, setQty] = useState(1);
  const [price, setPrice] = useState("");
  const item = equipList.find(e => e.id === id);
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "flex-end" }}>
      <select value={id} onChange={e => { const it = equipList.find(x => x.id === e.target.value); setId(e.target.value); setPrice(it?.price || ""); }}
        style={{ flex: "1 1 120px", padding: "7px 10px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 12 }}>
        <option value="">-- เลือกสินค้า --</option>
        {equipList.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>
      <input type="number" min="1" value={qty} onChange={e => setQty(Number(e.target.value))} placeholder="จำนวน"
        style={{ width: 54, padding: "7px 8px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 12 }} />
      <input type="number" value={price} onChange={e => setPrice(e.target.value)} placeholder="ราคา"
        style={{ width: 72, padding: "7px 8px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 12 }} />
      <button onClick={() => {
        if (!item || !price) return;
        onAdd({ equipId: item.id, name: item.name, qty, price: Number(price) });
        setId(""); setQty(1); setPrice("");
      }} style={{ padding: "7px 12px", borderRadius: 8, border: "none", background: "#10B981", color: "#fff", fontWeight: 700, fontSize: 12, cursor: "pointer" }}>+ เพิ่ม</button>
    </div>
  );
}

export default function Orders() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [orders, setOrders]     = useState([]);
  const [total, setTotal]       = useState(0);
  const [page, setPage]         = useState(1);
  const [statusFilter, setStatus] = useState("");
  const [date, setDate]         = useState(new Date().toISOString().split("T")[0]);
  const [selected, setSelected] = useState(null);
  const [updating, setUpdating] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState(EMPTY_ORDER);
  const [creating, setCreating]     = useState(false);
  const [brands, setBrands]         = useState([]);
  const [products, setProducts]     = useState([]);
  const [search, setSearch]         = useState(searchParams.get("q") || "");
  const [debouncedSearch, setDebouncedSearch] = useState(searchParams.get("q") || "");
  const searchDebounceRef = useRef(null);
  const [unpaidOnly, setUnpaidOnly] = useState(searchParams.get("unpaid") === "1");
  const [source, setSource]         = useState(""); // "" | "walkin" | "phone"
  const [showWalkin, setShowWalkin] = useState(false);
  const [walkinType, setWalkinType] = useState("gas"); // gas | new_tank | equipment
  const [walkinForm, setWalkinForm] = useState({ customerName: "", customerPhone: "", brandName: "", productId: "", qty: 1, price: "", paymentMethod: "cash", note: "", gasBrand: "", gasWeight: "", stockId: "", equipId: "", orderDate: todayStr() });
  const [walkinSaving, setWalkinSaving] = useState(false);
  const [walkinResult, setWalkinResult] = useState(null); // { order, cart }
  const [walkinCart, setWalkinCart]     = useState([]); // cart items before save
  const [gasStocks, setGasStocks]   = useState([]);
  const [equipList, setEquipList]   = useState([]);
  const [drivers, setDrivers]       = useState([]);
  const [splitModal, setSplitModal] = useState(null); // order being split
  const [splitRows, setSplitRows]   = useState([{ driverId: "", qty: 1 }, { driverId: "", qty: 1 }]);
  const [splitting, setSplitting]   = useState(false);
  const [extraItems, setExtraItems] = useState({}); // { [orderId]: [{id, name, qty, price}] }
  const [createCart, setCreateCart]   = useState([]);
  const [createCustAddrs, setCreateCustAddrs] = useState([]); // addresses of selected customer in create modal
  const [createCustKnown, setCreateCustKnown] = useState(false); // true when customer selected from autocomplete
  const [origContact, setOrigContact] = useState(null); // {name, phone, address} snapshot when customer was selected
  const [custHistory, setCustHistory] = useState([]);
  const [historyKey, setHistoryKey] = useState(""); // phone|name used to fetch history
  const [hiddenHistKeys, setHiddenHistKeys] = useState(new Set()); // keys hidden by user for current customer
  const [historyQtyPicker, setHistoryQtyPicker] = useState(null); // { h, label, target: "create"|"edit" }
  const cartRef = useRef(null);
  const [editHistory, setEditHistory]           = useState([]);
  const [editHiddenHistKeys, setEditHiddenHistKeys] = useState(new Set());
  const [editOrder, setEditOrder]     = useState(null);   // order being edited
  const [editForm,  setEditForm]      = useState({});
  const [editItems, setEditItems]     = useState(null);   // null = single-item mode, array = multi-item (walkin mixed)
  const [editNewItem, setEditNewItem] = useState({ type: "gas", brandName: "", weightKg: "", qty: 1, price: "", name: "" });
  const [editSaving, setEditSaving]   = useState(false);
  const [showUnpaid, setShowUnpaid]   = useState(false);
  const [changeGivenInput, setChangeGivenInput] = useState("");
  const [splitPayModal, setSplitPayModal] = useState(null); // order
  const [splitPayRows, setSplitPayRows]   = useState([{ method: "cash", amount: "" }, { method: "qr", amount: "" }]);

  const fetchRef = useRef(null);
  const fetch = useCallback(async () => {
    if (fetchRef.current) fetchRef.current.abort();
    const ctrl = new AbortController();
    fetchRef.current = ctrl;
    try {
      const params = new URLSearchParams({ page, limit: 20 });
      if (unpaidOnly) {
        params.set("unpaid", "1");
      } else {
        if (statusFilter) params.set("status", statusFilter);
        if (date) params.set("date", date);
      }
      if (source) params.set("source", source);
      if (debouncedSearch.trim()) params.set("q", debouncedSearch.trim());
      const r = await api.get(`/api/v1/orders?${params}`, { signal: ctrl.signal });
      setOrders(r.data.orders);
      setTotal(r.data.total);
    } catch (e) {
      if (e.name !== "CanceledError" && e.code !== "ERR_CANCELED") console.error("fetch orders error:", e.message);
    }
  }, [page, statusFilter, date, unpaidOnly, source, debouncedSearch]);

  useEffect(() => {
    clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      setPage(1);
      setDebouncedSearch(search);
    }, 350);
    return () => clearTimeout(searchDebounceRef.current);
  }, [search]);

  useEffect(() => {
    // ลบ child orders เก่า (จาก split แบบสร้าง sub-orders) ครั้งเดียวตอนโหลด
    api.delete("/api/v1/orders/cleanup-split-children").catch(() => {});
    fetch();
    const interval = setInterval(fetch, 120000);
    return () => { clearInterval(interval); fetchRef.current?.abort(); };
  }, [fetch]);

  useEffect(() => {
    const amt = parseChangeGiven(selected?.note);
    setChangeGivenInput(amt != null ? String(amt) : "");
  }, [selected?.id, selected?.note]);

  useEffect(() => {
    api.get("/api/v1/products/brands").then(r => setBrands(Array.isArray(r.data) ? r.data : r.data.brands || [])).catch(() => {});
    api.get("/api/v1/products?limit=100").then(r => setProducts(Array.isArray(r.data) ? r.data : r.data.products || [])).catch(() => {});
    api.get("/api/v1/stock/gas").then(r => setGasStocks(r.data)).catch(() => {});
    api.get("/api/v1/stock/equipment").then(r => setEquipList(r.data)).catch(() => {});
    api.get("/api/v1/drivers?role=driver").then(r => setDrivers(Array.isArray(r.data) ? r.data : [])).catch(() => {});
  }, []);

  // Fetch customer history — debounced 500ms, fires when phone/name/address settles
  useEffect(() => {
    const t = setTimeout(() => {
      const phone   = createForm.customerPhone?.trim();
      const rawName = createForm.customerName?.trim();
      const name    = (rawName && rawName !== "ลูกค้าหน้าร้าน") ? rawName : "";
      const address = createForm.deliveryAddress?.trim();
      const k = `${phone}|${name}|${address}`;
      if (k === historyKey) return;
      if (!phone && !name && !address) { setCustHistory([]); setHistoryKey(""); setHiddenHistKeys(new Set()); return; }
      setHistoryKey(k);
      // Load permanently hidden items for this customer from localStorage
      try {
        const stored = JSON.parse(localStorage.getItem(`hiddenHist:${k}`) || "[]");
        setHiddenHistKeys(new Set(stored));
      } catch { setHiddenHistKeys(new Set()); }
      const params = new URLSearchParams();
      if (phone) params.set("phone", phone);
      if (address) params.set("address", address);
      if (name) params.set("name", name);
      if (!phone && !address && !name) return;
      api.get(`/api/v1/orders/customer-history?${params}`)
        .then(r => setCustHistory(r.data || []))
        .catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [createForm.customerPhone, createForm.customerName, createForm.deliveryAddress]);

  function addToCreateCart() {
    let weightForLifting = null;
    if (createForm.orderType === "new_tank") {
      const stock = findStockByBrand(gasStocks, createForm.ntBrand, createForm.ntWeight);
      if (!stock) return alert("กรุณาเลือกยี่ห้อและน้ำหนัก");
      if (!createForm.newTankPrice) return alert("กรุณาใส่ราคา");
      const ntDisplayName = createForm.ntBrand || stock.brandName;
      weightForLifting = stock.weightKg;
      setCreateCart(c => [...c, {
        type: "new_tank",
        brandName: ntDisplayName,
        weightKg: stock.weightKg,
        stockId: stock.id,
        qty: Number(createForm.qty || 1),
        price: Number(createForm.newTankPrice),
        label: `ถังใหม่ ${ntDisplayName} ${stock.weightKg} กก.`,
      }]);
      setCreateForm(f => ({ ...f, ntBrand: "", ntWeight: "", newTankStockId: "", newTankPrice: "", qty: 1, liftingFloors: "" }));
    } else if (createForm.orderType === "equipment") {
      const eq = equipList.find(e => e.id === createForm.equipId);
      const equipName = eq?.name || createForm.equipName?.trim();
      if (!equipName) return alert("กรุณาเลือกอะไหล่");
      if (!createForm.unitPrice) return alert("กรุณาใส่ราคา");
      const q = Number(createForm.qty || 1);
      if (eq && q > eq.qty) return alert(`สต็อก ${eq.name} มีแค่ ${eq.qty} ชิ้น`);
      setCreateCart(c => [...c, {
        type: "equipment",
        equipId: eq?.id || null,
        name: equipName,
        qty: q,
        price: Number(createForm.unitPrice),
        label: equipName,
      }]);
      setCreateForm(f => ({ ...f, equipId: "", equipName: "", unitPrice: "", qty: 1 }));
    } else {
      const hasWeight = createForm.productId || createForm._weightKg;
      if (!createForm.brandId || !hasWeight) return alert("กรุณาเลือกยี่ห้อและน้ำหนัก");
      if (!createForm.unitPrice) return alert("กรุณาใส่ราคา");
      const brand = brands.find(b => b.id === createForm.brandId);
      const prod = products.find(p => p.id === createForm.productId);
      const wKg = prod?.kg != null ? Number(prod.kg) : (createForm._weightKg ? Number(createForm._weightKg) : undefined);
      weightForLifting = wKg;
      setCreateCart(c => [...c, {
        type: "gas",
        brandId: createForm.brandId,
        productId: createForm.productId || undefined,
        brandName: brand?.name || "",
        productName: prod?.name || (wKg ? `${wKg}กก.` : ""),
        weightKg: wKg,
        qty: Number(createForm.qty || 1),
        price: Number(createForm.unitPrice),
        label: `${brand?.name || ""} ${wKg ? wKg + "กก." : prod?.name || ""}`,
      }]);
      setCreateForm(f => ({ ...f, brandId: "", productId: "", _weightKg: "", unitPrice: "", qty: 1, liftingFloors: "" }));
    }
    // Add lifting fee if applicable
    const floors = Number(createForm.liftingFloors) || 0;
    const rate = LIFTING_RATE(weightForLifting);
    if (floors > 0 && rate > 0) {
      setCreateCart(c => [...c, { type: "lifting", name: "ค่ายก", qty: 1, price: floors * rate, label: `ค่ายก ${floors} ชั้น` }]);
    }
  }

  async function confirmCreateOrder() {
    if (createCart.length === 0) return alert("กรุณาเพิ่มสินค้าในตะกร้าก่อน");
    setCreating(true);
    try {
      const cartItems = createCart.map(it => ({
        type: it.type,
        brandName: it.brandName,
        weightKg: it.weightKg,
        stockId: it.stockId,
        brandId: it.brandId,
        productId: it.productId,
        equipId: it.equipId,
        name: it.name,
        qty: it.qty,
        price: it.price,
        label: it.label,
      }));
      const res = await api.post("/api/v1/orders/walkin", {
        type: "mixed",
        cartItems,
        customerName: createForm.customerName,
        customerPhone: createForm.customerPhone,
        paymentMethod: createForm.paymentMethod,
        note: createForm.note,
        deliveryAddress: createForm.deliveryAddress,
        source: "phone",
        scheduledDate: createForm.scheduledDate || null,
        orderDate: (createForm.orderDate && createForm.orderDate <= todayStr()) ? createForm.orderDate : null,
      });
      if (origContact) {
        const { name: oName, phone: oPhone, address: oAddr } = origContact;
        const nName = createForm.customerName; const nPhone = createForm.customerPhone; const nAddr = createForm.deliveryAddress;
        if (nName !== oName || nPhone !== oPhone || nAddr !== oAddr) {
          api.patch("/api/v1/customers/update-contact-order", { origPhone: oPhone, origAddress: oAddr, origName: oName, newName: nName, newPhone: nPhone, newAddress: nAddr }).catch(() => {});
        }
      }
      setOrigContact(null);
      setShowCreate(false);
      setCreateForm(EMPTY_ORDER());
      setCreateCart([]);
      await fetch();
      setSelected(res.data);
    } catch (e) { alert(e.response?.data?.error || "เกิดข้อผิดพลาด"); }
    finally { setCreating(false); }
  }

  function addToWalkinCart() {
    if (["gas", "new_tank", "refill_service", "tank_exchange"].includes(walkinType)) {
      const stock = findStockByBrand(gasStocks, walkinForm.gasBrand, walkinForm.gasWeight);
      if (!walkinForm.gasBrand || !walkinForm.gasWeight) return alert("กรุณาเลือกยี่ห้อและน้ำหนัก");
      if (!walkinForm.price) return alert("กรุณาใส่ราคา");
      const PREFIX_MAP = { gas: "⛽ ", new_tank: "🆕 ถังใหม่ ", refill_service: "🔄 ฝากเติม ", tank_exchange: "🔃 เทิร์นถัง " };
      const prefix = PREFIX_MAP[walkinType] || "";
      const wkg = stock?.weightKg || walkinForm.gasWeight;
      setWalkinCart(c => [...c, {
        type: walkinType,
        brandName: walkinForm.gasBrand,
        weightKg: wkg,
        stockId: stock?.id || null,
        qty: Number(walkinForm.qty || 1),
        price: Number(walkinForm.price),
        label: `${prefix}${walkinForm.gasBrand} ${wkg} กก.`,
      }]);
    } else {
      const item = equipList.find(e => e.id === walkinForm.equipId);
      if (!item) return alert("กรุณาเลือกสินค้า");
      const qty = Number(walkinForm.qty || 1);
      const price = Number(walkinForm.price || item.price || 0);
      if (!price) return alert("กรุณาใส่ราคา");
      setWalkinCart(c => [...c, {
        type: "equipment",
        equipId: item.id,
        name: item.name,
        qty,
        price,
        label: `🔧 ${item.name}`,
      }]);
    }
    setWalkinForm(f => ({ ...f, gasBrand: "", gasWeight: "", stockId: "", equipId: "", qty: 1, price: "" }));
  }

  async function saveWalkin() {
    if (walkinCart.length === 0) return alert("กรุณาเพิ่มสินค้าในตะกร้าก่อน");
    setWalkinSaving(true);
    try {
      const payload = {
        type: "mixed",
        cartItems: walkinCart,
        customerName: walkinForm.customerName,
        customerPhone: walkinForm.customerPhone,
        paymentMethod: walkinForm.paymentMethod,
        note: walkinForm.note,
        source: "walkin",
        orderDate: walkinForm.orderDate || null,
      };
      const { data: order } = await api.post("/api/v1/orders/walkin", payload);
      if (origContact) {
        const { name: oName, phone: oPhone, address: oAddr } = origContact;
        const nName = walkinForm.customerName; const nPhone = walkinForm.customerPhone;
        if (nName !== oName || nPhone !== oPhone) {
          api.patch("/api/v1/customers/update-contact-order", { origPhone: oPhone, origAddress: oAddr, origName: oName, newName: nName, newPhone: nPhone, newAddress: oAddr }).catch(() => {});
        }
      }
      setOrigContact(null);
      setWalkinResult({ order, cart: walkinCart });
      setShowWalkin(false);
      setWalkinCart([]);
      setWalkinForm({ customerName: "", customerPhone: "", brandName: "", productId: "", qty: 1, price: "", paymentMethod: "cash", note: "", gasBrand: "", gasWeight: "", stockId: "", equipId: "", orderDate: todayStr() });
      fetch();
    } catch (e) { alert(e.response?.data?.error || "เกิดข้อผิดพลาด"); }
    finally { setWalkinSaving(false); }
  }

  async function printReceipt(o, extras = []) {
    // Refresh order to get brand/product relations
    if (!o.brand || !o.product) {
      try { const r = await api.get(`/api/v1/orders/${o.id}`); o = { ...r.data, ...o, brand: r.data.brand, product: r.data.product }; } catch {}
    }
    const d = new Date(o.createdAt);
    const dateStr = d.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
    const timeStr = d.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
    const discount  = Number(o.discountAmount || 0);
    const subtotal  = Number(o.total) + discount;
    const payLabel  = o.paymentMethod === "cash" ? "เงินสด" : o.paymentMethod === "qr" ? "QR โอน" : "เก็บปลายทาง";
    // Parse walkin note for product label
    let walkinData = null;
    if (o.note?.match(/^__(?:phone_)?walkin:/) ) {
      try { walkinData = JSON.parse(o.note.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]); } catch {}
    }
    let itemsHtml = "";
    let total = Number(o.total);
    if (walkinData?.type === "mixed" && Array.isArray(walkinData.items) && walkinData.items.length) {
      // Cart order — render each item as its own row
      for (const it of walkinData.items) {
        const q = Number(it.qty) || 1;
        const p = Number(it.price || it.unitPrice) || 0;
        const name = it.type === "new_tank" ? `ถังใหม่ ${it.brandName} ${it.weightKg}กก.`
                   : it.type === "gas" ? `${it.brandName} ${it.weightKg}กก.`
                   : it.name || it.brandName || "สินค้า";
        const unit = it.type === "equipment" ? " ชิ้น" : " ถัง";
        itemsHtml += `<tr><td style="white-space:nowrap; font-size:13px;">${name}</td><td style="text-align:center; white-space:nowrap;">${q}${unit}</td><td style="text-align:right; white-space:nowrap;">${p.toLocaleString()}</td><td style="text-align:right; white-space:nowrap;">${(q*p).toLocaleString()}</td></tr>`;
      }
    } else {
      let productLabel = ((o.brand?.name || "") + " " + (o.product?.name || "")).trim();
      if (!productLabel && walkinData) {
        if (walkinData.type === "new_tank") productLabel = `🆕 ถังใหม่ ${walkinData.brandName} ${walkinData.weightKg}กก.`;
        else if (walkinData.type === "gas") productLabel = `${walkinData.brandName} ${walkinData.weightKg}กก.`;
        else if (walkinData.type === "equipment") productLabel = (walkinData.items || []).map(i => i.name).join(", ") || "อุปกรณ์";
      }
      const displayQty = walkinData?.qty ?? o.qty ?? 1;
      const unitPrice = walkinData?.unitPrice ?? (displayQty > 0 ? Math.round(subtotal / displayQty) : 0);
      const isEquip = walkinData?.type === "equipment";
      const qtyUnit = isEquip ? " ชิ้น" : " ถัง";
      itemsHtml = `<tr><td>${productLabel || "-"}</td><td style="text-align:center;">${displayQty}${qtyUnit}</td><td style="text-align:right;">${Number(unitPrice).toLocaleString()}</td><td style="text-align:right;">${subtotal.toLocaleString()}</td></tr>`;
    }
    // parse __extras: from note (added by the /extras endpoint)
    const extrasInNote = (() => {
      const m = (o.note || "").match(/__extras:(\[.*\])$/);
      if (!m) return [];
      try { return JSON.parse(m[1]); } catch { return []; }
    })();
    const allExtras = [...extras, ...extrasInNote];
    for (const ex of allExtras) {
      const lineTotal = Number(ex.price) * Number(ex.qty);
      // extras from note are already in order.total — only add if coming from the extras param
      if (!extrasInNote.includes(ex)) total += lineTotal;
      itemsHtml += `<tr><td>${ex.name}</td><td style="text-align:center;">${ex.qty} ชิ้น</td><td style="text-align:right;">${Number(ex.price).toLocaleString()}</td><td style="text-align:right;">${lineTotal.toLocaleString()}</td></tr>`;
    }
    if (discount > 0) {
      itemsHtml += `<tr><td colspan="3" style="font-size:13px; font-weight:800; color:#000;">ส่วนลด${o.discountCode ? ` (${o.discountCode})` : ""}</td><td style="text-align:right; font-weight:800; color:#000;">-${discount.toLocaleString()}</td></tr>`;
    }
    const displayNote = (() => {
      const n = o.note || "";
      let clean = n.match(/^__(?:phone_)?walkin:/) ? n.split("\n").slice(1).join("\n").trim() : n.trim();
      return clean.replace(/\n?__extras:\[.*\]$/, "").trim();
    })();
    openReceiptWindow(o, itemsHtml, total, dateStr, timeStr, payLabel, displayNote);
  }

  function printWalkinReceipt(order, cart) {
    const d = new Date(order.createdAt);
    const dateStr = d.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
    const timeStr = d.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
    const payLabel = order.paymentMethod === "cash" ? "เงินสด" : order.paymentMethod === "qr" ? "QR โอน" : "เก็บปลายทาง";
    let total = 0;
    let itemsHtml = "";
    for (const it of (cart || [])) {
      const qty = Number(it.qty || 1);
      const price = Number(it.price || 0);
      const lineTotal = qty * price;
      total += lineTotal;
      const name = it.label || it.name || it.brandName || "สินค้า";
      const unit = it.type === "equipment" ? " ชิ้น" : " ถัง";
      itemsHtml += `<tr><td>${name}</td><td style="text-align:center;">${qty}${unit}</td><td style="text-align:right;">${price.toLocaleString()}</td><td style="text-align:right;">${lineTotal.toLocaleString()}</td></tr>`;
    }
    const walkinNote = (() => {
      const n = order.note || "";
      if (n.match(/^__(?:phone_)?walkin:/) ) return n.split("\n").slice(1).join("\n").trim();
      return n.trim();
    })();
    openReceiptWindow(order, itemsHtml, total, dateStr, timeStr, payLabel, walkinNote);
  }

  function printReceiptWithExtras(order, extras) {
    const d = new Date(order.createdAt);
    const dateStr = d.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
    const timeStr = d.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
    const payLabel = order.paymentMethod === "cash" ? "เงินสด" : order.paymentMethod === "qr" ? "QR โอน" : "เก็บปลายทาง";
    const discount = Number(order.discountAmount || 0);
    let total = Number(order.total);
    let itemsHtml = "";

    // Parse walkin note (mixed cart orders)
    let walkinData = null;
    if (order.note?.match(/^__(?:phone_)?walkin:/) ) {
      try { walkinData = JSON.parse(order.note.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]); } catch {}
    }

    if (walkinData?.type === "mixed" && Array.isArray(walkinData.items) && walkinData.items.length) {
      for (const it of walkinData.items) {
        const q = Number(it.qty) || 1;
        const p = Number(it.price || it.unitPrice) || 0;
        const name = it.type === "new_tank" ? `ถังใหม่ ${it.brandName} ${it.weightKg}กก.`
                   : it.type === "gas" ? `${it.brandName} ${it.weightKg}กก.`
                   : it.name || it.brandName || "สินค้า";
        const unit = it.type === "equipment" ? " ชิ้น" : " ถัง";
        itemsHtml += `<tr><td style="white-space:nowrap; font-size:13px;">${name}</td><td style="text-align:center; white-space:nowrap;">${q}${unit}</td><td style="text-align:right; white-space:nowrap;">${p.toLocaleString()}</td><td style="text-align:right; white-space:nowrap;">${(q*p).toLocaleString()}</td></tr>`;
      }
    } else {
      const subtotal = Number(order.total) + discount;
      const unitPrice = order.qty > 0 ? Math.round(subtotal / order.qty) : 0;
      itemsHtml = `<tr><td style="white-space:nowrap; font-size:13px;">${(order.brand?.name || "") + " " + (order.product?.name || "")}</td><td style="text-align:center; white-space:nowrap;">${order.qty} ถัง</td><td style="text-align:right; white-space:nowrap;">${unitPrice.toLocaleString()}</td><td style="text-align:right; white-space:nowrap;">${subtotal.toLocaleString()}</td></tr>`;
    }

    for (const ex of extras) {
      const lineTotal = Number(ex.price) * Number(ex.qty);
      total += lineTotal;
      itemsHtml += `<tr><td style="white-space:nowrap; font-size:13px;">${ex.name}</td><td style="text-align:center; white-space:nowrap;">${ex.qty} ชิ้น</td><td style="text-align:right; white-space:nowrap;">${Number(ex.price).toLocaleString()}</td><td style="text-align:right; white-space:nowrap;">${lineTotal.toLocaleString()}</td></tr>`;
    }
    if (discount > 0) {
      itemsHtml += `<tr><td colspan="3" style="font-size:13px; font-weight:800; color:#000;">ส่วนลด${order.discountCode ? ` (${order.discountCode})` : ""}</td><td style="text-align:right; font-weight:800; color:#000;">-${discount.toLocaleString()}</td></tr>`;
      total = Number(order.total) + extras.reduce((s, e) => s + Number(e.price) * Number(e.qty), 0);
    }
    const extrasNote = (order.note || "").replace(/^__(?:phone_)?walkin:.*\n?/, "").trim();
    openReceiptWindow(order, itemsHtml, total, dateStr, timeStr, payLabel, extrasNote);
  }

  function openReceiptWindow(order, itemsHtml, total, dateStr, timeStr, payLabel, noteText) {
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<title>ใบเสร็จ ${order.orderNumber}</title>
<link href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;700;800&display=swap" rel="stylesheet">
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: 'Sarabun', 'TH Sarabun New', sans-serif; width: 80mm; padding: 10px 10px 16px; font-size: 14px; font-weight: 800; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .center { text-align: center; }
  .right  { text-align: right; }
  .bold   { font-weight: 900; }
  .solid  { border-top: 2px solid #000; margin: 8px 0; }
  .dash   { border-top: 1.5px dashed #000; margin: 8px 0; }
  .double { border-top: 3px double #000; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; }
  td, th { padding: 3px 4px; font-size: 14px; font-weight: 800; color: #000; }
  @media print { body { margin:0; } @page { margin:0; size:80mm auto; } }
</style></head><body>
<div class="center bold" style="font-size:30px; font-weight:900; letter-spacing:2px; margin-bottom:4px;">🔥 สกุณาแก๊ส</div>
<div class="center" style="font-size:12px; font-weight:400; color:#000; margin-bottom:2px;">โทร 097-121-3054 | 092-631-4331 | 02-970-9385</div>
<div class="center" style="font-size:12px; font-weight:400; color:#000; margin-bottom:6px;">39 ซอยพหลโยธิน 48 แขวงท่าแร้ง เขตบางเขน กทม. 10220</div>
<table style="margin-bottom:4px;">
  <tr>
    <td colspan="2" style="font-size:12px; font-weight:400; padding-bottom:2px;">${order.orderNumber} &nbsp;|&nbsp; ${dateStr} &nbsp;|&nbsp; ${timeStr} น.</td>
  </tr>
</table>
<div class="solid"></div>
<table style="margin-bottom:8px;">
  <tr><td colspan="2" style="word-break:break-word; font-size:14px; font-weight:800; padding-bottom:3px;">📍 ${(order.deliveryAddress && order.deliveryAddress !== "หน้าร้าน") ? order.deliveryAddress : "39 ซอยพหลโยธิน 48 แขวงท่าแร้ง เขตบางเขน กทม. 10220"}</td></tr>
  <tr>
    <td colspan="2" style="font-size:14px; font-weight:800; padding-bottom:3px;">ลูกค้า: ${(order.customerName && order.customerName !== "ลูกค้าหน้าร้าน") ? order.customerName : "-"}</td>
  </tr>
  <tr><td colspan="2" style="padding-top:4px; font-size:14px; font-weight:800;">📞 ${order.customerPhone || "-"}</td></tr>
</table>
<div class="dash"></div>
<table>
  <thead>
    <tr style="border-bottom:1.5px solid #000;">
      <th style="text-align:left; width:36%; font-size:14px; padding-right:4px;">รายการ</th>
      <th style="text-align:center; width:22%; font-size:14px; padding:0 4px;">จำนวน</th>
      <th style="text-align:right; width:20%; font-size:14px; padding:0 4px; white-space:nowrap;">ราคา/ชิ้น</th>
      <th style="text-align:right; width:22%; font-size:14px;">รวม</th>
    </tr>
  </thead>
  <tbody>
    <tr style="height:8px;"></tr>
    ${itemsHtml}
    <tr style="height:16px;"></tr>
  </tbody>
</table>
<div class="solid"></div>
<table style="margin-bottom:4px;">
  <tr>
    <td class="bold" style="font-size:16px;">รวมทั้งสิ้น</td>
    <td style="text-align:right; font-size:16px;" class="bold">${total.toLocaleString()}</td>
    <td style="padding-left:4px; font-size:16px;" class="bold">บาท</td>
  </tr>
</table>
<div class="double"></div>
${noteText ? `<div style="margin-top:8px; padding:6px 8px; border:1.5px dashed #000; border-radius:4px; font-size:13px; font-weight:800;">💬 หมายเหตุ: ${noteText}</div>` : ""}
<div class="dash" style="margin-top:6px;"></div>
<div class="center" style="font-size:13px; font-weight:800; margin:6px 0 4px;">สแกนโอนเงิน</div>
<div class="center"><img src="${qrBase64}" style="width:34mm; height:34mm; object-fit:contain;" /></div>
<div class="center" style="font-size:13px; font-weight:800; margin-top:4px;">สกุณา</div>
<div class="dash" style="margin-top:6px;"></div>
<div class="center" style="font-size:13px; font-weight:800; margin-top:4px;">ขอบคุณที่ใช้บริการค่ะ</div>
</body></html>`;
    // ใช้ iframe ซ่อนอยู่เพื่อปริ้นโดยไม่ต้องเปิดหน้าต่างใหม่
    const iframe = document.createElement("iframe");
    iframe.style.cssText = "position:fixed;top:-9999px;left:-9999px;width:0;height:0;border:none;";
    document.body.appendChild(iframe);
    iframe.contentDocument.open();
    iframe.contentDocument.write(html);
    iframe.contentDocument.close();
    iframe.contentWindow.focus();
    setTimeout(() => {
      iframe.contentWindow.print();
      setTimeout(() => document.body.removeChild(iframe), 1000);
    }, 300);
  }

  async function updateStatus(orderId, status) {
    setUpdating(true);
    await api.put(`/api/v1/orders/${orderId}/status`, { status });
    setUpdating(false);
    fetch();
    if (selected?.id === orderId) setSelected(s => ({ ...s, status }));
  }

  async function togglePaid(orderId) {
    const { data } = await api.patch(`/api/v1/orders/${orderId}/paid`);
    setOrders(prev => prev.map(o => o.id === orderId ? { ...o, isPaid: data.isPaid, status: data.status ?? o.status } : o));
    if (selected?.id === orderId) setSelected(s => ({ ...s, isPaid: data.isPaid, status: data.status ?? s.status }));
  }

  function parseChangeGiven(note) {
    if (!note) return null;
    const m = note.split("\n").find(l => l.startsWith("__change_given:"));
    return m ? Number(m.replace("__change_given:", "")) || 0 : null;
  }

  async function saveChangeGiven(order, amount) {
    const newNote = (order.note || "").split("\n").filter(l => !l.startsWith("__change_given")).join("\n").trimEnd();
    const withFlag = amount !== null && amount !== "" && Number(amount) >= 0
      ? (newNote ? newNote + "\n" : "") + `__change_given:${Number(amount)}`
      : newNote;
    await api.put(`/api/v1/orders/${order.id}`, { note: withFlag });
    const updated = { ...order, note: withFlag };
    setOrders(prev => prev.map(o => o.id === order.id ? updated : o));
    if (selected?.id === order.id) setSelected(updated);
  }

  function openEdit(order) {
    setEditOrder(order);
    const noteRaw = order.note || "";
    let walkinData = null;
    if (noteRaw.match(/^__(?:phone_)?walkin:/) ) {
      try { walkinData = JSON.parse(noteRaw.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]); } catch {}
    }
    // parse __extras: items from note
    const extrasInNote = (() => {
      const m = noteRaw.match(/__extras:(\[.*\])$/);
      if (!m) return [];
      try { return JSON.parse(m[1]); } catch { return []; }
    })();
    const extrasAsItems = extrasInNote.map(e => ({ type: "equipment", name: e.name, qty: e.qty, price: e.price }));

    let rawNote = noteRaw.match(/^__(?:phone_)?walkin:/) ? noteRaw.split("\n").slice(1).join("\n").trim() : noteRaw;
    const extraNote = rawNote.replace(/\n?__extras:\[.*\]$/, "").trim();

    if (walkinData?.type === "mixed" && Array.isArray(walkinData.items) && walkinData.items.length > 0) {
      setEditItems([...walkinData.items.map(it => ({ ...it })), ...extrasAsItems]);
    } else if (walkinData?.type) {
      const mainItem = { type: walkinData.type, brandName: walkinData.brandName || "", weightKg: walkinData.weightKg || "", qty: walkinData.qty || 1, price: walkinData.unitPrice || walkinData.price || 0, name: walkinData.name || "" };
      setEditItems([mainItem, ...extrasAsItems]);
    } else if (extrasAsItems.length > 0) {
      // Non-walkin order with extras — build main item from order fields
      const mainItem = { type: "gas", brandName: order.brand?.name || "", weightKg: order.product?.kg || "", qty: order.qty || 1, price: order.unitPrice || 0 };
      setEditItems([mainItem, ...extrasAsItems]);
    } else {
      // Regular single-item order — convert to cart array for consistent UI
      const brandName = order.brand?.name || "";
      const weightKg  = order.product?.kg  != null ? String(order.product.kg) : "";
      setEditItems([{ type: "gas", brandName, weightKg, qty: order.qty || 1, price: order.unitPrice || 0 }]);
    }
    setEditNewItem({ type: "gas", brandName: "", weightKg: "", qty: 1, price: "", name: "" });
    setEditForm({
      customerName:    order.customerName    || "",
      customerPhone:   order.customerPhone   || "",
      deliveryAddress: order.deliveryAddress || "",
      qty:             order.qty             ?? 1,
      unitPrice:       order.unitPrice       ?? order.total ?? 0,
      total:           order.total           ?? 0,
      paymentMethod:   order.paymentMethod   || "cash",
      brandId:         order.brandId         || order.brand?.id || "",
      productId:       order.productId       || order.product?.id || "",
      note:            extraNote,
      _walkinData:     walkinData,
      _walkinPrefix:   noteRaw.startsWith("__phone_walkin:") ? "__phone_walkin:" : "__walkin:",
    });
    // Load customer order history for edit modal
    setEditHistory([]);
    setEditHiddenHistKeys(new Set());
    if (order.customerPhone || order.customerName || order.deliveryAddress) {
      const p = new URLSearchParams();
      if (order.customerPhone) p.set("phone", order.customerPhone);
      if (order.deliveryAddress) p.set("address", order.deliveryAddress);
      if (order.customerName && order.customerName !== "ลูกค้าหน้าร้าน") p.set("name", order.customerName);
      api.get(`/api/v1/orders/customer-history?${p}`).then(r => setEditHistory(r.data || [])).catch(() => {});
    }
  }

  async function saveEdit() {
    setEditSaving(true);
    try {
      let qty, unitPrice, total, noteOut;
      const itemsTotal = editItems.reduce((s, it) => s + Number(it.qty || 1) * Number(it.price || it.unitPrice || 0), 0);
      qty       = editItems.reduce((s, it) => s + Number(it.qty || 1), 0);
      unitPrice = qty > 0 ? Math.round(itemsTotal / qty) : 0;
      total     = itemsTotal;

      let saveBrandId   = null;
      let saveProductId = null;

      if (editForm._walkinPrefix) {
        // Walkin/phone order — rebuild walkin note JSON
        const newWalkinData = { type: "mixed", ...(editForm._walkinData || {}), items: editItems };
        noteOut = `${editForm._walkinPrefix}${JSON.stringify(newWalkinData)}${editForm.note ? "\n" + editForm.note : ""}`;
      } else {
        // Regular order — no walkin note; look up brandId/productId from first gas item
        noteOut = editForm.note || "";
        const firstItem = editItems[0];
        if (firstItem && firstItem.type !== "equipment") {
          const matchBrand = brands.find(b => b.name === firstItem.brandName);
          if (matchBrand) {
            saveBrandId = matchBrand.id;
            const matchProd = products.find(p => (p.brandId || p.brand_id) === matchBrand.id && Number(p.kg) === Number(firstItem.weightKg));
            if (matchProd) saveProductId = matchProd.id;
          }
        }
      }
      const payload = {
        customerName:    editForm.customerName,
        customerPhone:   editForm.customerPhone,
        deliveryAddress: editForm.deliveryAddress,
        qty,
        unitPrice,
        total,
        paymentMethod: editForm.paymentMethod,
        brandId:   saveBrandId,
        productId: saveProductId,
        note: noteOut,
      };
      const { data: updated } = await api.put(`/api/v1/orders/${editOrder.id}`, payload);
      const brandObj = brands.find(b => String(b.id) === String(editForm.brandId));
      const prodObj  = products.find(p => String(p.id) === String(editForm.productId));
      const merged = { ...updated, brand: brandObj || null, product: prodObj || null };
      setSelected(s => s?.id === editOrder.id ? { ...s, ...merged } : s);
      setOrders(prev => prev.map(o => o.id === editOrder.id ? { ...o, ...merged } : o));
      setEditOrder(null);
    } catch (e) { alert(e.response?.data?.error || "เกิดข้อผิดพลาด"); }
    finally { setEditSaving(false); }
  }

  const st = (key) => STATUSES.find(s => s.key === key) || STATUSES[0];

  return (
    <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
      {/* Left: List */}
      <div style={{ flex: 1, minWidth: 0, paddingRight: selected ? 340 : 0, transition: "padding-right .2s" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
          <h1 style={{ fontSize: 20, fontWeight: 900, color: NAVY }}>📦 ออเดอร์</h1>
          <span style={{ fontSize: 13, color: GRAY }}>{total} รายการ</span>
          <div style={{ marginLeft: "auto", display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button onClick={() => setShowWalkin(true)} style={{ padding: "7px 14px", borderRadius: 8, background: "#10B981", color: WHITE, border: "none", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>🏪 ขายหน้าร้าน</button>
            <button onClick={() => setShowCreate(true)} style={{ padding: "7px 14px", borderRadius: 8, background: ORANGE, color: WHITE, border: "none", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>+ เพิ่มออเดอร์</button>
          </div>
        </div>
        <input placeholder="🔍 ค้นหาออเดอร์, ลูกค้า, เบอร์..." value={search} onChange={e => setSearch(e.target.value)}
          style={{ width: "100%", padding: "8px 14px", borderRadius: 10, border: "2px solid #E5E7EB", fontSize: 13, marginBottom: 10, boxSizing: "border-box" }} />

        {/* Filters */}
        <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
          <input type="date" value={date} onChange={e => { setDate(e.target.value); setPage(1); }}
            style={{ padding: "8px 10px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 13 }} />
          <select value={statusFilter} onChange={e => { setStatus(e.target.value); setPage(1); }}
            style={{ padding: "8px 10px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 13 }}>
            {STATUSES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          <button onClick={() => { setStatus("pending"); setDate(""); setPage(1); }}
            style={{ padding: "8px 12px", borderRadius: 8, border: "2px solid #F59E0B", background: statusFilter === "pending" && !date ? "#FEF3C7" : WHITE, color: "#92400E", fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
            รอดำเนินการ ทั้งวัน
          </button>
        </div>

        {/* Source filter */}
        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
          {[{ key: "", label: "📋 ทั้งหมด" }, { key: "walkin", label: "🏪 หน้าร้าน" }, { key: "phone", label: "📞 โทรสั่ง" }].map(s => (
            <button key={s.key} onClick={() => { setSource(s.key); setPage(1); }}
              style={{ padding: "6px 14px", borderRadius: 8, border: `2px solid ${source === s.key ? "#6366F1" : "#E5E7EB"}`, background: source === s.key ? "#EEF2FF" : WHITE, color: source === s.key ? "#4338CA" : "#374151", fontSize: 13, fontWeight: source === s.key ? 700 : 500, cursor: "pointer" }}>
              {s.label}
            </button>
          ))}
        </div>

        {/* Unpaid-only mode banner */}
        {unpaidOnly && (
          <div style={{ background: "#FEE2E2", border: "1.5px solid #FCA5A5", borderRadius: 10, marginBottom: 12, padding: "10px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: "#991B1B" }}>🔴 กำลังดูออเดอร์ค้างจ่าย (30 วันที่ผ่านมา) — {total} รายการ</span>
            <button onClick={() => { setUnpaidOnly(false); setDate(new Date().toISOString().split("T")[0]); }} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid #EF4444", background: "white", color: "#991B1B", cursor: "pointer", fontWeight: 700 }}>✕ ล้าง filter</button>
          </div>
        )}

        {/* Unpaid alert */}
        {!unpaidOnly && (() => {
          const unpaid = orders.filter(o => !o.isPaid && o.status !== "cancelled");
          if (!unpaid.length) return null;
          return (
            <div style={{ background: "#FEF3C7", border: "1.5px solid #FCD34D", borderRadius: 10, marginBottom: 12, overflow: "hidden" }}>
              <div style={{ padding: "10px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span onClick={() => setShowUnpaid(v => !v)} style={{ fontSize: 13, fontWeight: 700, color: "#92400E", cursor: "pointer" }}>⚠️ ยังค้างเงิน {unpaid.length} ออเดอร์</span>
                <div style={{ display: "flex", gap: 10 }}>
                  <span onClick={() => setShowUnpaid(v => !v)} style={{ fontSize: 12, color: "#92400E", cursor: "pointer" }}>{showUnpaid ? "▲ ซ่อน" : "▼ ดูรายการ"}</span>
                  <span onClick={() => navigate("/debts")} style={{ fontSize: 12, fontWeight: 700, color: "#B45309", cursor: "pointer", textDecoration: "underline" }}>💸 ไปหน้าค้างเงิน</span>
                </div>
              </div>
              {showUnpaid && (
                <div style={{ borderTop: "1px solid #FCD34D", padding: "8px 14px 12px" }}>
                  {unpaid.map(o => (
                    <div key={o.id} onClick={() => { setSelected(o); setShowUnpaid(false); }} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 0", borderBottom: "1px solid #FDE68A", cursor: "pointer" }}>
                      <div>
                        <span style={{ fontSize: 13, fontWeight: 700, color: "#92400E" }}>{o.orderNumber}</span>
                        <span style={{ fontSize: 12, color: "#78350F", marginLeft: 8 }}>{o.customerName}</span>
                      </div>
                      <span style={{ fontSize: 13, fontWeight: 700, color: "#B45309" }}>฿{Number(o.total).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}

        {/* Pagination top */}
        <div style={{ display: "flex", justifyContent: "center", gap: 8, marginBottom: 10 }}>
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}
            style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #E5E7EB", background: WHITE, fontWeight: 700, color: NAVY, cursor: page === 1 ? "default" : "pointer" }}>←</button>
          <span style={{ padding: "6px 10px", fontSize: 13, color: GRAY }}>หน้า {page}</span>
          <button onClick={() => setPage(p => p + 1)} disabled={orders.length < 20}
            style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #E5E7EB", background: WHITE, fontWeight: 700, color: NAVY, cursor: orders.length < 20 ? "default" : "pointer" }}>→</button>
        </div>

        {/* Table */}
        <div style={{ background: WHITE, borderRadius: 14, overflow: "hidden", boxShadow: "0 2px 12px rgba(0,0,0,.06)" }}>
          {orders.map(o => {
            const s = st(o.status);
            const isCancelled = o.status === "cancelled";
            return (
              <div key={o.id} onClick={() => setSelected(o)} style={{
                padding: "12px 16px", borderBottom: "1px solid #F3F4F6",
                cursor: "pointer", display: "flex", alignItems: "center", gap: 12,
                background: isCancelled ? "#FFF5F5" : selected?.id === o.id ? "#EEF2FF" : WHITE,
                opacity: isCancelled ? 0.7 : 1,
                transition: "background .1s",
              }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 3, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 13, fontWeight: 800, color: isCancelled ? "#9CA3AF" : ORANGE, textDecoration: isCancelled ? "line-through" : "none" }}>{o.orderNumber}</span>
                    <span style={{ fontSize: 11, background: s.bg, color: s.color, padding: "2px 6px", borderRadius: 6, fontWeight: 700 }}>{s.label}</span>
                    {o.scheduledDate && <span style={{ fontSize: 11, background: "#DBEAFE", color: "#1D4ED8", padding: "2px 6px", borderRadius: 6, fontWeight: 700 }}>📅 ล่วงหน้า {new Date(o.scheduledDate + "T00:00:00").toLocaleDateString("th-TH", { day: "numeric", month: "short" })}</span>}
                    {!isCancelled && <span onClick={e => { e.stopPropagation(); togglePaid(o.id); }} style={{
                      fontSize: 11, padding: "2px 7px", borderRadius: 6, fontWeight: 700, cursor: "pointer",
                      background: o.isPaid ? "#D1FAE5" : "#FEE2E2",
                      color: o.isPaid ? "#065F46" : "#991B1B",
                    }}>{o.isPaid ? "✅ จ่ายแล้ว" : "⏳ ยังไม่จ่าย"}</span>}
                    {!isCancelled && o.paymentMethod && o.paymentMethod !== "cod" && (
                      <span onClick={async e => {
                        e.stopPropagation();
                        const next = o.paymentMethod === "cash" ? "qr" : "cash";
                        await api.put(`/api/v1/orders/${o.id}/payment`, { paymentMethod: next });
                        fetch();
                      }} title="กดเพื่อสลับ" style={{ fontSize: 11, padding: "2px 7px", borderRadius: 6, fontWeight: 700, cursor: "pointer",
                        background: o.paymentMethod === "qr" ? "#EDE9FE" : "#F0FDF4",
                        color: o.paymentMethod === "qr" ? "#5B21B6" : "#065F46" }}>
                        {o.paymentMethod === "qr" ? "💳 โอน" : "💰 เงินสด"}
                      </span>
                    )}
                    {!isCancelled && o.paymentMethod === "cod" && <span style={{ fontSize: 11, padding: "2px 7px", borderRadius: 6, fontWeight: 700, background: "#FFF7ED", color: "#92400E" }}>🚚 เก็บปลายทาง</span>}
                    {!isCancelled && (() => { const amt = parseChangeGiven(o.note); return amt > 0 ? <span style={{ fontSize: 11, padding: "2px 7px", borderRadius: 6, fontWeight: 700, background: "#FEF3C7", color: "#92400E" }}>💵 ทอน ฿{amt.toLocaleString()}</span> : null; })()}
                  </div>
                  <p style={{ fontSize: 12, color: isCancelled ? GRAY : NAVY }}>{o.customerName} · {o.customerPhone}</p>
                  <p style={{ fontSize: 12, color: GRAY, textDecoration: isCancelled ? "line-through" : "none" }}>{(() => {
                    let wd = null;
                    if (o.note?.match(/^__(?:phone_)?walkin:/) ) { try { wd = JSON.parse(o.note.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]); } catch {} }
                    if (wd?.type === "mixed") return (wd.items || []).map(i => i.brandName || i.name).filter(Boolean).join(", ") || "หลายรายการ";
                    if (wd?.brandName && wd?.weightKg) return `${wd.brandName} ${wd.weightKg}กก. ×${wd.qty || o.qty}`;
                    return `${o.brand?.name || ""} ${o.product?.name || ""}`.trim() || "-";
                  })()} · ฿{Number(o.total).toLocaleString()}</p>
                  {o.deliveryAddress && <p style={{ fontSize: 11, color: "#6B7280", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>📍 {o.deliveryAddress}</p>}
                  {(() => {
                    const splitsInNote = (() => { try { const m = (o.note||"").match(/__splits:(\[.*\])$/); return m ? JSON.parse(m[1]) : null; } catch { return null; } })();
                    if (splitsInNote) return <p style={{ fontSize: 11, color: "#059669", fontWeight: 700 }}>🛵 {splitsInNote.map(s => `${s.driverName}(${s.qty})`).join(", ")}</p>;
                    return o.driver ? <p style={{ fontSize: 11, color: "#059669", fontWeight: 700 }}>🛵 {o.driver.name}</p> : null;
                  })()}
                </div>
                <div style={{ fontSize: 11, color: GRAY, textAlign: "right", flexShrink: 0 }}>
                  {(!date || unpaidOnly) && <div>{new Date(o.createdAt).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" })}</div>}
                  {new Date(o.createdAt).toLocaleTimeString("th-TH", { timeStyle: "short" })}
                </div>
              </div>
            );
          })}
          {!orders.length && <p style={{ textAlign: "center", color: GRAY, padding: 30 }}>ไม่พบออเดอร์</p>}
        </div>

        {/* Pagination */}
        <div style={{ display: "flex", justifyContent: "center", gap: 8, marginTop: 12 }}>
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}
            style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #E5E7EB", background: WHITE, fontWeight: 700, color: NAVY }}>←</button>
          <span style={{ padding: "6px 10px", fontSize: 13, color: GRAY }}>หน้า {page}</span>
          <button onClick={() => setPage(p => p + 1)} disabled={orders.length < 20}
            style={{ padding: "6px 14px", borderRadius: 8, border: "2px solid #E5E7EB", background: WHITE, fontWeight: 700, color: NAVY }}>→</button>
        </div>
      </div>

      {/* Right: Detail */}
      {selected && (() => {
        // parse walkin note for display
        let walkinData = null;
        if (selected.note?.match(/^__(?:phone_)?walkin:/) ) {
          try { walkinData = JSON.parse(selected.note.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]); } catch {}
        }
        const displayBrand = selected.brand?.name || (walkinData?.brandName ?? "-");
        const displayProduct = selected.product?.name
          ? `${selected.product.name} ×${selected.qty}`
          : walkinData
            ? walkinData.type === "new_tank"
              ? `🆕 ถังใหม่ ${walkinData.brandName} ${walkinData.weightKg}กก. ×${walkinData.qty}`
              : walkinData.type === "gas"
                ? `⛽ ${walkinData.brandName} ${walkinData.weightKg}กก. ×${walkinData.qty}`
                : `อุปกรณ์ ×${selected.qty}`
            : `${selected.product?.name || "-"} ×${selected.qty}`;
        return (
        <div style={{ position: "fixed", top: 60, right: 16, width: 320, background: WHITE, borderRadius: 14, padding: 20, boxShadow: "0 4px 24px rgba(0,0,0,.12)", maxHeight: "calc(100vh - 76px)", overflowY: "auto", zIndex: 9999 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <h2 style={{ fontSize: 16, fontWeight: 900, color: NAVY }}>{selected.orderNumber}</h2>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <button onClick={() => togglePaid(selected.id)} style={{
                padding: "6px 10px", borderRadius: 8, border: "none", fontSize: 12, fontWeight: 700, cursor: "pointer",
                background: selected.isPaid ? "#D1FAE5" : "#FEE2E2",
                color: selected.isPaid ? "#065F46" : "#991B1B",
              }}>{selected.isPaid ? "✅ จ่ายแล้ว" : "⏳ ยังไม่จ่าย"}</button>
              <button onClick={() => openEdit(selected)} style={{
                padding: "6px 10px", borderRadius: 8, border: `2px solid ${ORANGE}`,
                background: WHITE, color: ORANGE, fontSize: 12, fontWeight: 700, cursor: "pointer",
              }}>✏️ แก้ไข</button>
              <button onClick={async () => {
                const ex = extraItems[selected.id] || [];
                if (ex.length) {
                  try {
                    await api.post(`/api/v1/orders/${selected.id}/extras`, { items: ex });
                    setExtraItems(prev => ({ ...prev, [selected.id]: [] }));
                    fetch();
                  } catch (e) {
                    return alert("บันทึกไม่สำเร็จ: " + (e.response?.data?.error || e.message));
                  }
                  printReceiptWithExtras(selected, ex);
                } else {
                  printReceipt(selected);
                }
              }} style={{
                padding: "6px 12px", borderRadius: 8, border: `2px solid ${NAVY}`,
                background: WHITE, color: NAVY, fontSize: 12, fontWeight: 700, cursor: "pointer",
                whiteSpace: "nowrap",
              }}>🖨 ปริ้น{(extraItems[selected.id]?.length) ? ` (+${extraItems[selected.id].length})` : ""}</button>
              <button onClick={() => setSelected(null)} style={{ background: "none", border: "none", fontSize: 20, color: GRAY, flexShrink: 0, marginLeft: "auto" }}>✕</button>
            </div>
          </div>

          {[
            ["🏷 ยี่ห้อ",   displayBrand],
            ["🛢 สินค้า",   displayProduct],
            ["👤 ลูกค้า",   `${selected.customerName || "-"}${selected.customer?.customerNumber ? ` (${selected.customer.customerNumber})` : ""}`],
            ["📞 โทร",      selected.customerPhone],
            ["📍 ที่อยู่",  selected.deliveryAddress],
            ["💰 ยอดรวม",  `฿${Number(selected.total).toLocaleString()}`],
            ["💳 ชำระ",    selected.paymentMethod === "cash" ? "เงินสด" : selected.paymentMethod === "qr" ? "QR โอน" : "เก็บปลายทาง"],
            ["📏 ระยะทาง", selected.distanceKm ? `${Number(selected.distanceKm).toFixed(1)} กม.` : "-"],
            ["📡 ช่องทาง", selected.channel === "phone" ? "โทรสั่ง" : selected.channel === "walk-in" ? "หน้าร้าน" : selected.channel === "line" ? "LINE" : selected.channel || "-"],
            ["👨‍💼 รับออเดอร์", selected.createdByName || "-"],
            ["⏱ เวลาส่งถึง", selected.deliveredAt ? (() => {
              const diff = Math.round((new Date(selected.deliveredAt) - new Date(selected.createdAt)) / 60000);
              return `${new Date(selected.deliveredAt).toLocaleTimeString("th-TH", { timeStyle: "short" })} (${diff} นาที)`;
            })() : "-"],
          ].map(([k, v]) => (
            <div key={k} style={{ display: "flex", gap: 8, padding: "7px 0", borderBottom: "1px solid #F3F4F6", fontSize: 13 }}>
              <span style={{ color: GRAY, flexShrink: 0, width: 80 }}>{k}</span>
              <span style={{ color: NAVY, wordBreak: "break-word" }}>{v || "-"}</span>
            </div>
          ))}

          <div style={{ display: "flex", gap: 8, padding: "7px 0", borderBottom: "1px solid #F3F4F6", fontSize: 13, alignItems: "center" }}>
            <span style={{ color: GRAY, flexShrink: 0, width: 80 }}>💵 เงินทอน</span>
            <input
              type="number" min="0" placeholder="0"
              value={changeGivenInput}
              onChange={e => setChangeGivenInput(e.target.value)}
              onBlur={() => saveChangeGiven(selected, changeGivenInput === "" ? null : changeGivenInput)}
              onKeyDown={e => { if (e.key === "Enter") { e.target.blur(); } }}
              style={{ width: 90, padding: "3px 8px", borderRadius: 6, border: "1.5px solid #E5E7EB", fontSize: 13, color: NAVY }}
            />
            <span style={{ fontSize: 12, color: GRAY }}>บาท</span>
            {parseChangeGiven(selected.note) > 0 && <span style={{ fontSize: 11, background: "#FEF3C7", color: "#92400E", padding: "2px 7px", borderRadius: 6, fontWeight: 700 }}>💵 ทอนแล้ว</span>}
          </div>

          <div style={{ display: "flex", gap: 8, padding: "7px 0", borderBottom: "1px solid #F3F4F6", fontSize: 13, alignItems: "center" }}>
            <span style={{ color: GRAY, flexShrink: 0, width: 80 }}>🛵 คนส่ง</span>
            <select value={selected.driverId || ""} onChange={async e => {
              const driverId = e.target.value || null;
              await api.put(`/api/v1/orders/${selected.id}/driver`, { driverId });
              const shouldAutoProgress = driverId && !["out_for_delivery", "delivered"].includes(selected.status);
              if (shouldAutoProgress) {
                await api.put(`/api/v1/orders/${selected.id}/status`, { status: "out_for_delivery" });
              }
              setSelected(s => ({ ...s, driverId, driver: drivers.find(d => d.id === driverId) || null, ...(shouldAutoProgress ? { status: "out_for_delivery" } : {}) }));
              fetch();
            }} style={{ flex: 1, padding: "4px 8px", borderRadius: 6, border: "1.5px solid #E5E7EB", fontSize: 13, color: NAVY }}>
              <option value="">-- ยังไม่มีคนรับงาน --</option>
              {drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>

          {(() => {
            const n = selected.note || "";
            if (n.match(/^__(?:phone_)?walkin:/) ) {
              // show cart items in human-readable form
              let walkinItems = null;
              try {
                const data = JSON.parse(n.replace(/^__(?:phone_)?walkin:/, "").split("\n")[0]);
                walkinItems = data.items || (data.type !== "mixed" ? [data] : null);
              } catch {}
              const extrasInNote = (() => { try { const m = n.match(/__extras:(\[.*\])$/); return m ? JSON.parse(m[1]) : []; } catch { return []; } })();
              const userNote = n.split("\n").slice(1).filter(l => !l.startsWith("__change_given") && !l.startsWith("__extras:")).join("\n").trim();
              const allItems = [...(walkinItems || []), ...extrasInNote.map(e => ({ ...e, type: "equipment" }))];
              return (
                <>
                  {allItems.length > 0 && (
                    <div style={{ marginTop: 10, background: "#F0FDF4", borderRadius: 8, padding: 10, fontSize: 12 }}>
                      <div style={{ fontWeight: 700, color: "#166534", marginBottom: 6 }}>🛒 รายการสินค้า</div>
                      {allItems.map((it, i) => (
                        <div key={i} style={{ color: "#1F2937", padding: "3px 0", borderBottom: i < allItems.length-1 ? "1px solid #D1FAE5" : "none" }}>
                          {it.label || it.name || `${it.brandName || ""} ${it.weightKg ? it.weightKg+"กก." : ""}`.trim()}
                          {" · "}{it.qty} {it.type === "equipment" ? "ชิ้น" : "ถัง"}
                          {it.price ? ` · ฿${Number(it.price).toLocaleString()}` : ""}
                        </div>
                      ))}
                    </div>
                  )}
                  {userNote && (
                    <div style={{ marginTop: 8, background: "#FFF7ED", borderRadius: 8, padding: 10, fontSize: 12, color: "#92400E" }}>
                      💬 {userNote}
                    </div>
                  )}
                </>
              );
            }
            const plainNote = n.split("\n").filter(l => !l.startsWith("__change_given")).join("\n").trim();
            return plainNote ? (
              <div style={{ marginTop: 10, background: "#FFF7ED", borderRadius: 8, padding: 10, fontSize: 12, color: "#92400E" }}>
                💬 {plainNote}
              </div>
            ) : null;
          })()}

          {/* ── GPS Location button ── */}
          {selected.deliveryAddress && selected.deliveryAddress !== "หน้าร้าน" && (
            <LocationSaveButton
              customerPhone={selected.customerPhone}
              customerAddress={selected.deliveryAddress}
            />
          )}

          {selected.slipUrl && (
            <div style={{ marginTop: 10 }}>
              <p style={{ fontSize: 12, fontWeight: 700, color: NAVY, marginBottom: 6 }}>🧾 สลิปโอนเงิน</p>
              <a href={`${import.meta.env.VITE_API_URL || ""}${selected.slipUrl}`} target="_blank" rel="noreferrer">
                <img src={`${import.meta.env.VITE_API_URL || ""}${selected.slipUrl}`} alt="slip"
                  style={{ width: "100%", maxWidth: 260, borderRadius: 10, border: "2px solid #E5E7EB", cursor: "pointer" }} />
              </a>
            </div>
          )}

          <div style={{ marginTop: 14, marginBottom: 14 }}>
            <p style={{ fontSize: 12, fontWeight: 700, color: NAVY, marginBottom: 8 }}>เปลี่ยนวิธีชำระ</p>
            <div style={{ display: "flex", gap: 6 }}>
              {[["cash","เงินสด"],["qr","โอน"],["cod","เก็บปลายทาง"]].map(([val, label]) => (
                <button key={val} onClick={async () => {
                  await api.put(`/api/v1/orders/${selected.id}/payment`, { paymentMethod: val });
                  setSelected(s => ({ ...s, paymentMethod: val })); fetch();
                }} style={{
                  flex: 1, padding: "6px 4px", borderRadius: 8, border: `2px solid ${selected.paymentMethod === val ? NAVY : "#E5E7EB"}`,
                  background: selected.paymentMethod === val ? "#EEF2FF" : WHITE,
                  color: selected.paymentMethod === val ? NAVY : GRAY, fontSize: 11, fontWeight: 700, cursor: "pointer",
                }}>{label}</button>
              ))}
            </div>
            {/* แสดง split payments ถ้ามี */}
            {(() => {
              const pm = (() => { try { const m = (selected.note||"").match(/__payments:(\[.*?\])/); return m ? JSON.parse(m[1]) : null; } catch { return null; } })();
              const PAY_LABEL = { cash: "เงินสด", qr: "โอน", cod: "เก็บปลายทาง" };
              return pm ? (
                <div style={{ marginTop: 8, background: "#EFF6FF", borderRadius: 8, padding: "8px 10px", fontSize: 12 }}>
                  <div style={{ fontWeight: 700, color: "#1D4ED8", marginBottom: 4 }}>💳 แบ่งจ่าย</div>
                  {pm.map((p, i) => <div key={i} style={{ color: NAVY }}>{PAY_LABEL[p.method] || p.method}: ฿{Number(p.amount).toLocaleString()}</div>)}
                </div>
              ) : null;
            })()}
            <button onClick={() => {
              const pm = (() => { try { const m = (selected.note||"").match(/__payments:(\[.*?\])/); return m ? JSON.parse(m[1]) : null; } catch { return null; } })();
              setSplitPayRows(pm || [{ method: "cash", amount: "" }, { method: "qr", amount: "" }]);
              setSplitPayModal(selected);
            }} style={{ marginTop: 8, width: "100%", padding: "6px", borderRadius: 8, border: "1.5px dashed #93C5FD", background: "#EFF6FF", color: "#1D4ED8", fontSize: 11, fontWeight: 700, cursor: "pointer" }}>
              💳 บันทึกการแบ่งจ่าย
            </button>
          </div>

          <div style={{ marginTop: 0 }}>
            <p style={{ fontSize: 12, fontWeight: 700, color: NAVY, marginBottom: 8 }}>อัปเดตสถานะ</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {STATUSES.filter(s => s.key && s.key !== "cancelled").map(s => (
                <button key={s.key} onClick={() => updateStatus(selected.id, s.key)}
                  disabled={updating || selected.status === s.key}
                  style={{
                    padding: "6px 10px", borderRadius: 8, border: "none", fontSize: 11, fontWeight: 700, cursor: "pointer",
                    background: selected.status === s.key ? s.bg || "#E5E7EB" : "#F3F4F6",
                    color: selected.status === s.key ? s.color || NAVY : GRAY,
                    opacity: updating ? 0.6 : 1,
                  }}>
                  {s.label}
                </button>
              ))}
            </div>
            {(() => {
              const splitsInNote = (() => { try { const m = (selected.note||"").match(/__splits:(\[.*\])$/); return m ? JSON.parse(m[1]) : null; } catch { return null; } })();
              return (
                <>
                  {splitsInNote && (
                    <div style={{ marginTop: 8, background: "#F0FDF4", borderRadius: 8, padding: 10, fontSize: 12 }}>
                      <div style={{ fontWeight: 700, color: "#166534", marginBottom: 6 }}>🛵 แบ่งคนส่ง</div>
                      {splitsInNote.map((s, i) => (
                        <div key={i} style={{ color: "#1F2937", padding: "2px 0" }}>{s.driverName} · {s.qty} ถัง</div>
                      ))}
                    </div>
                  )}
                  {selected.status !== "cancelled" && !selected.parentOrderId && (
                    <button onClick={() => {
                      const existing = splitsInNote;
                      setSplitRows(existing || [{ driverId: "", qty: Math.ceil(selected.qty / 2) }, { driverId: "", qty: Math.floor(selected.qty / 2) }]);
                      setSplitModal(selected);
                    }} style={{
                      marginTop: 8, width: "100%", padding: "7px", borderRadius: 8, border: "2px solid #F59E0B",
                      background: "#FFFBEB", color: "#92400E", fontSize: 12, fontWeight: 700, cursor: "pointer",
                    }}>{splitsInNote ? "✏️ แก้ไขการแบ่งคนส่ง" : "🛵 แบ่งคนส่งหลายคน"}</button>
                  )}
                </>
              );
            })()}
            {selected.status !== "cancelled" && (
              <button onClick={() => {
                if (!window.confirm(`ยืนยันยกเลิกออเดอร์ ${selected.orderNumber}?`)) return;
                updateStatus(selected.id, "cancelled");
              }} disabled={updating} style={{
                marginTop: 10, width: "100%", padding: "7px", borderRadius: 8, border: "2px solid #EF4444",
                background: "#FEF2F2", color: "#DC2626", fontSize: 12, fontWeight: 700, cursor: "pointer",
                opacity: updating ? 0.6 : 1,
              }}>🚫 ยกเลิกออเดอร์</button>
            )}
            {selected.status === "cancelled" && (
              <div style={{ marginTop: 10 }}>
                <div style={{ padding: "7px 12px", borderRadius: 8, background: "#FEE2E2", color: "#991B1B", fontSize: 12, fontWeight: 700, textAlign: "center", marginBottom: 6 }}>
                  ❌ ออเดอร์ถูกยกเลิกแล้ว
                </div>
                <button onClick={() => {
                  if (!window.confirm(`ยืนยันคืนสถานะออเดอร์ ${selected.orderNumber}?`)) return;
                  updateStatus(selected.id, "pending");
                }} disabled={updating} style={{
                  width: "100%", padding: "7px", borderRadius: 8, border: "2px solid #F59E0B",
                  background: "#FFFBEB", color: "#92400E", fontSize: 12, fontWeight: 700, cursor: "pointer",
                  opacity: updating ? 0.6 : 1,
                }}>↩ คืนสถานะ (รอดำเนินการ)</button>
              </div>
            )}
          </div>

          {/* Extra items for bill */}
          <div style={{ marginTop: 14, borderTop: "1px solid #E5E7EB", paddingTop: 12 }}>
            <p style={{ fontSize: 12, fontWeight: 700, color: NAVY, marginBottom: 8 }}>🛒 เพิ่มรายการในบิล</p>
            {(extraItems[selected.id] || []).map((ex, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6, fontSize: 12 }}>
                <span style={{ flex: 1, color: NAVY }}>{ex.name} ×{ex.qty} = ฿{(ex.price * ex.qty).toLocaleString()}</span>
                <button onClick={() => setExtraItems(prev => {
                  const arr = [...(prev[selected.id] || [])];
                  arr.splice(i, 1);
                  return { ...prev, [selected.id]: arr };
                })} style={{ background: "none", border: "none", color: "#EF4444", fontSize: 16, cursor: "pointer" }}>✕</button>
              </div>
            ))}
            <ExtraItemPicker equipList={equipList} onAdd={item => setExtraItems(prev => ({
              ...prev,
              [selected.id]: [...(prev[selected.id] || []), item],
            }))} />
          </div>
        </div>
        );
      })()}

      {/* Edit order modal */}
      {editOrder && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.5)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: WHITE, borderRadius: 20, padding: 24, width: "100%", maxWidth: 420, maxHeight: "90vh", overflowY: "auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18 }}>
              <h2 style={{ fontSize: 16, fontWeight: 800, color: NAVY }}>✏️ แก้ไขออเดอร์ {editOrder.orderNumber}</h2>
              <button onClick={() => setEditOrder(null)} style={{ background: "none", border: "none", fontSize: 20, color: GRAY, cursor: "pointer" }}>✕</button>
            </div>

            {[
              ["ชื่อลูกค้า", "customerName", "text"],
              ["เบอร์โทร",   "customerPhone", "tel"],
              ["ที่อยู่",    "deliveryAddress", "text"],
            ].map(([label, key, type]) => (
              <div key={key} style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>{label}</div>
                <input type={type} value={editForm[key] || ""} onChange={e => setEditForm(f => ({ ...f, [key]: e.target.value }))}
                  style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
              </div>
            ))}

            {/* ── Cart items (always shown as simple cards) ── */}
            {editItems && editItems.length > 0 && (
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 8 }}>รายการสินค้า</div>
                {editItems.map((it, idx) => {
                  const label = it.type === "new_tank" ? `🆕 ถังใหม่ ${it.brandName} ${it.weightKg}กก.`
                              : it.type === "equipment" ? `🔧 ${it.name || "อุปกรณ์"}`
                              : `⛽ ${it.brandName} ${it.weightKg ? it.weightKg + "กก." : ""}`;
                  const lineTotal = Number(it.qty || 1) * Number(it.price || it.unitPrice || 0);
                  return (
                    <div key={idx} style={{ background: "#F8FAFF", borderRadius: 10, padding: "10px 14px", marginBottom: 8, border: "1.5px solid #E0E7FF", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: NAVY }}>{label}</div>
                        <div style={{ fontSize: 12, color: GRAY, marginTop: 2 }}>
                          {Number(it.qty || 1)} {it.type === "equipment" ? "ชิ้น" : "ถัง"} × ฿{Number(it.price || it.unitPrice || 0).toLocaleString()}
                          {" = "}
                          <span style={{ fontWeight: 700, color: "#059669" }}>฿{lineTotal.toLocaleString()}</span>
                        </div>
                      </div>
                      <button onClick={() => setEditItems(arr => arr.filter((_, i) => i !== idx))}
                        style={{ background: "#FEE2E2", border: "1px solid #FCA5A5", borderRadius: 8, padding: "6px 12px", cursor: "pointer", fontSize: 14, color: "#DC2626", fontWeight: 700, lineHeight: 1, flexShrink: 0 }}>✕</button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* ── Customer history ── */}
            {editHistory.filter(h => !editHiddenHistKeys.has(`${h.type}|${h.brandName}|${h.weightKg}|${Math.round(h.unitPrice)}`)).length > 0 && (
              <div style={{ marginBottom: 12, background: "#F0F9FF", borderRadius: 10, padding: "10px 12px" }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#0369A1", marginBottom: 8 }}>⏱ ประวัติการสั่งซื้อ — กดเพื่อเพิ่มลงตะกร้า</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {editHistory.filter(h => {
                    const hk = `${h.type}|${h.brandName}|${h.weightKg}|${Math.round(h.unitPrice)}`;
                    return !editHiddenHistKeys.has(hk);
                  }).map((h, i) => {
                    const hk = `${h.type}|${h.brandName}|${h.weightKg}|${Math.round(h.unitPrice)}`;
                    const label = h.type === "new_tank" ? `🆕 ถังใหม่ ${h.brandName} ${h.weightKg}กก.` : `⛽ ${h.brandName} ${h.weightKg ? h.weightKg + "กก." : ""}`;
                    return (
                      <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: WHITE, borderRadius: 8, padding: "8px 10px", border: "1.5px solid #BAE6FD" }}>
                        <div>
                          <span style={{ fontSize: 13, fontWeight: 700, color: NAVY }}>{label}</span>
                          <span style={{ fontSize: 12, color: ORANGE, fontWeight: 700, marginLeft: 8 }}>฿{Number(h.unitPrice).toLocaleString()}</span>
                          {h.count > 1 && <span style={{ fontSize: 11, color: GRAY, marginLeft: 6 }}>({h.count} ครั้ง)</span>}
                        </div>
                        <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                          <button onClick={() => setHistoryQtyPicker({ h, label, hk, target: "edit" })}
                            style={{ padding: "5px 12px", borderRadius: 7, border: "none", background: NAVY, color: WHITE, fontSize: 12, fontWeight: 700, cursor: "pointer" }}>+ เพิ่ม</button>
                          <button onClick={async () => {
                            if (!window.confirm(`ลบ "${label}" ออกจากประวัติลูกค้าถาวรหรือไม่?\n(จะไม่แสดงอีกจนกว่าจะมีการสั่งใหม่)`)) return;
                            try {
                              await api.delete("/api/v1/orders/customer-history", { data: {
                                phone: editOrder.customerPhone || undefined,
                                name: editOrder.customerName || undefined,
                                historyKey: hk,
                              }});
                            } catch {}
                            setEditHiddenHistKeys(prev => new Set([...prev, hk]));
                          }}
                            style={{ padding: "5px 8px", borderRadius: 7, border: "1.5px solid #E5E7EB", background: WHITE, color: GRAY, fontSize: 13, fontWeight: 700, cursor: "pointer", lineHeight: 1 }}>×</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ── Add new item form ── */}
            {editItems !== null && (
              <div style={{ background: "#F0F9FF", borderRadius: 12, padding: "12px 14px", marginBottom: 12, border: "1.5px dashed #BAE6FD" }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#0369A1", marginBottom: 10 }}>+ เพิ่มสินค้า</div>
                <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                  {[["gas","⛽ ถังแก๊ส"],["new_tank","🆕 ถังใหม่"],["equipment","🔧 อะไหล่"]].map(([v, lbl]) => (
                    <button key={v} onClick={() => setEditNewItem(x => ({ ...x, type: v, brandName: "", weightKg: "", name: "", equipId: "", price: "" }))}
                      style={{ flex: 1, padding: "7px 4px", borderRadius: 8, border: `2px solid ${editNewItem.type === v ? NAVY : "#E5E7EB"}`, background: editNewItem.type === v ? NAVY : WHITE, color: editNewItem.type === v ? WHITE : GRAY, fontWeight: 700, fontSize: 12, cursor: "pointer" }}>
                      {lbl}
                    </button>
                  ))}
                </div>
                {editNewItem.type === "equipment" ? (
                  <div style={{ marginBottom: 10 }}>
                    {(() => {
                      return (
                        <EquipSearchSelect
                          equipList={equipList}
                          value={editNewItem.equipId || ""}
                          placeholder="-- เลือกอุปกรณ์ --"
                          onChange={(id, eq) => setEditNewItem(x => ({ ...x, equipId: id || "", name: eq?.name || "", price: eq?.price || "" }))}
                          style={{ width: "100%", boxSizing: "border-box" }}
                        />
                      );
                    })()}
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                    <select value={editNewItem.brandName} onChange={e => {
                      const bn = e.target.value;
                      const w = editNewItem.weightKg;
                      const autoPrice = w ? (DEFAULT_PRICE[Number(w)] || "") : "";
                      setEditNewItem(x => ({ ...x, brandName: bn, ...(autoPrice ? { price: autoPrice } : {}) }));
                    }} style={SEL({ flex: 1, border: "2px solid #BAE6FD" })}>
                      <option value="">-- ยี่ห้อ --</option>
                      {[...new Set([...brands.map(b => b.name), ...gasStocks.map(s => s.brandName)])].sort().map(b => <option key={b} value={b}>{b}</option>)}
                    </select>
                    <select value={editNewItem.weightKg} onChange={e => {
                      const w = e.target.value;
                      const autoPrice = DEFAULT_PRICE[Number(w)] || "";
                      setEditNewItem(x => ({ ...x, weightKg: w, ...(autoPrice ? { price: autoPrice } : {}) }));
                    }} style={SEL({ flex: 1, border: "2px solid #BAE6FD" })}>
                      <option value="">-- กก. --</option>
                      {[...new Set([...ALL_WEIGHTS, ...gasStocks.map(s => Number(s.weightKg))])].sort((a,b)=>a-b).map(w => <option key={w} value={w}>{w} กก.</option>)}
                    </select>
                  </div>
                )}
                <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>จำนวน</div>
                    <input type="number" min="1" value={editNewItem.qty} onChange={e => setEditNewItem(x => ({ ...x, qty: e.target.value }))}
                      style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #BAE6FD", fontSize: 14, boxSizing: "border-box" }} />
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ราคา/ชิ้น (บาท)</div>
                    <input type="number" value={editNewItem.price} onChange={e => setEditNewItem(x => ({ ...x, price: e.target.value }))}
                      style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #BAE6FD", fontSize: 14, boxSizing: "border-box" }} />
                  </div>
                </div>
                <button onClick={() => {
                  if (!editNewItem.price) return alert("กรุณาใส่ราคา");
                  if (editNewItem.type !== "equipment" && (!editNewItem.brandName || !editNewItem.weightKg)) return alert("กรุณาเลือกยี่ห้อและน้ำหนัก");
                  if (editNewItem.type === "equipment" && !editNewItem.equipId) return alert("กรุณาเลือกอุปกรณ์");
                  setEditItems(arr => [...(arr || []), { type: editNewItem.type, brandName: editNewItem.brandName, weightKg: editNewItem.weightKg, qty: Number(editNewItem.qty) || 1, price: Number(editNewItem.price), name: editNewItem.name, equipId: editNewItem.equipId }]);
                  setEditNewItem({ type: "gas", brandName: "", weightKg: "", qty: 1, price: "", name: "", equipId: "" });
                }} style={{ width: "100%", padding: "10px 0", borderRadius: 10, border: "none", background: ORANGE, color: WHITE, fontWeight: 800, fontSize: 14, cursor: "pointer" }}>
                  + เพิ่มใส่ตะกร้า
                </button>
              </div>
            )}

            {/* ── Total ── */}
            {editItems && (
              <div style={{ background: "#F0FDF4", borderRadius: 10, padding: "10px 14px", marginBottom: 14, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 700, color: "#166534", fontSize: 13 }}>ยอดรวม</span>
                <span style={{ fontWeight: 900, fontSize: 18, color: "#059669" }}>
                  ฿{editItems.reduce((s, it) => s + Number(it.qty || 1) * Number(it.price || it.unitPrice || 0), 0).toLocaleString()}
                </span>
              </div>
            )}

            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>วิธีชำระเงิน</div>
              <select value={editForm.paymentMethod || "cash"} onChange={e => setEditForm(f => ({ ...f, paymentMethod: e.target.value }))}
                style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }}>
                <option value="cash">เงินสด</option>
                <option value="qr">โอน</option>
                <option value="cod">เก็บปลายทาง</option>
              </select>
            </div>
            <div style={{ marginBottom: 18 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>หมายเหตุ</div>
              <input value={editForm.note || ""} onChange={e => setEditForm(f => ({ ...f, note: e.target.value }))}
                style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
            </div>

            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={() => setEditOrder(null)} style={{ flex: 1, padding: 12, borderRadius: 10, border: "2px solid #E5E7EB", background: WHITE, color: GRAY, fontWeight: 700, fontSize: 14, cursor: "pointer" }}>ยกเลิก</button>
              <button onClick={saveEdit} disabled={editSaving} style={{ flex: 2, padding: 12, borderRadius: 10, border: "none", background: NAVY, color: WHITE, fontWeight: 800, fontSize: 14, cursor: "pointer", opacity: editSaving ? 0.6 : 1 }}>
                {editSaving ? "กำลังบันทึก..." : "💾 บันทึกการแก้ไข"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Walk-in sale modal */}
      {showWalkin && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.5)", zIndex: 400, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: WHITE, borderRadius: 20, padding: 24, width: "100%", maxWidth: 420, margin: "auto", maxHeight: "90vh", overflowY: "auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 16 }}>
              <h2 style={{ fontSize: 16, fontWeight: 800, color: NAVY }}>🏪 ขายหน้าร้าน</h2>
              <button onClick={() => { setShowWalkin(false); setWalkinCart([]); setWalkinForm({ customerName: "", customerPhone: "", brandName: "", productId: "", qty: 1, price: "", paymentMethod: "cash", note: "", gasBrand: "", gasWeight: "", stockId: "", equipId: "", orderDate: todayStr() }); setWalkinType("gas"); setOrigContact(null); }} style={{ background: "none", border: "none", fontSize: 20, color: GRAY, cursor: "pointer" }}>✕</button>
            </div>

            {/* Date picker — ย้อนหลังได้ */}
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>วันที่ขาย</div>
              <input type="date" value={walkinForm.orderDate || todayStr()} max={todayStr()}
                onChange={e => setWalkinForm(f => ({ ...f, orderDate: e.target.value }))}
                style={{ width: "100%", padding: "8px 10px", borderRadius: 8, border: "1.5px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
            </div>

            {/* Customer info */}
            {(() => {
              function applyWalkinCustomer(c) {
                setOrigContact({ name: c.customerName || "", phone: c.customerPhone || "", address: "" });
                setWalkinForm(f => {
                  const updated = {
                    ...f,
                    customerName:  c.customerName  || f.customerName  || "",
                    customerPhone: c.customerPhone || f.customerPhone || "",
                  };
                  // autofill gas info if not already selected
                  if (!f.gasBrand && c.brandName) updated.gasBrand = c.brandName;
                  if (!f.gasWeight && c.weightKg)  updated.gasWeight = String(c.weightKg);
                  if (updated.gasBrand && updated.gasWeight) {
                    const s = gasStocks.find(x => x.brandName === updated.gasBrand && Number(x.weightKg) === Number(updated.gasWeight));
                    if (s) updated.stockId = s.id;
                  }
                  return updated;
                });
              }
              return (
                <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ชื่อลูกค้า</div>
                    <CustomerAutocomplete
                      value={walkinForm.customerName}
                      onChange={v => setWalkinForm(f => ({ ...f, customerName: v }))}
                      onSelect={applyWalkinCustomer}
                      field="name"
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>เบอร์โทร</div>
                    <CustomerAutocomplete
                      type="tel"
                      value={walkinForm.customerPhone}
                      onChange={v => setWalkinForm(f => ({ ...f, customerPhone: v }))}
                      onSelect={applyWalkinCustomer}
                      placeholder="ไม่ระบุได้"
                      field="phone"
                    />
                  </div>
                </div>
              );
            })()}

            {/* Type toggle */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 16 }}>
              {[["gas","⛽ ถังแก๊ส"],["new_tank","🆕 ถังใหม่"],["equipment","🔧 อุปกรณ์"],["tank_exchange","🔃 เทิร์นถัง"]].map(([k, label]) => (
                <button key={k} onClick={() => setWalkinType(k)} style={{
                  padding: "7px 10px", borderRadius: 8, border: "none", fontSize: 11, fontWeight: 700, cursor: "pointer",
                  background: walkinType === k ? NAVY : "#F3F4F6", color: walkinType === k ? WHITE : GRAY,
                }}>{label}</button>
              ))}
            </div>

            {(["gas", "new_tank", "refill_service", "tank_exchange"].includes(walkinType)) ? (() => {
              // Use brands from API; add any gasStock brands not already covered
              const stockBrandNames = [...new Set(gasStocks.map(s => s.brandName))];
              const apiBrandNames = brands.map(b => b.name);
              const allBrandNames = [...new Set([...apiBrandNames, ...stockBrandNames])].sort();
              const stockWeights = gasStocks.filter(s => !walkinForm.gasBrand || s.brandName === walkinForm.gasBrand || (SHARED_BRANDS.includes(walkinForm.gasBrand) && SHARED_BRANDS.includes(s.brandName))).map(s => Number(s.weightKg));
              const weights = [...new Set([...ALL_WEIGHTS, ...stockWeights])].sort((a,b)=>a-b);
              const selectedStock = findStockByBrand(gasStocks, walkinForm.gasBrand, walkinForm.gasWeight);
              const stockField = (walkinType === "new_tank" || walkinType === "tank_exchange") ? "newTank" : "hasGas";
              const stockQty = walkinForm.gasBrand && walkinForm.gasWeight ? sharedStockQty(gasStocks, walkinForm.gasBrand, walkinForm.gasWeight, stockField) : null;
              const stockLabel = (walkinType === "new_tank" || walkinType === "tank_exchange") ? "ถังใหม่" : "ถังมีแก๊ส";
              return (
                <>
                  <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ยี่ห้อ *</div>
                      <select value={walkinForm.gasBrand || ""} onChange={e => setWalkinForm(f => ({ ...f, gasBrand: e.target.value, gasWeight: "", stockId: "" }))}
                        style={SEL()}>
                        <option value="">-- เลือกยี่ห้อ --</option>
                        {allBrandNames.map(b => <option key={b} value={b}>{b}</option>)}
                      </select>
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>น้ำหนัก *</div>
                      <select value={walkinForm.gasWeight || ""} onChange={e => {
                        const w = e.target.value;
                        const s = findStockByBrand(gasStocks, walkinForm.gasBrand, w);
                        setWalkinForm(f => ({ ...f, gasWeight: w, stockId: s?.id || "" }));
                      }} style={SEL()}>
                        <option value="">-- เลือกขนาด --</option>
                        {weights.map(w => <option key={w} value={w}>{w} กก.</option>)}
                      </select>
                    </div>
                  </div>
                  {selectedStock && (
                    <div style={{ background: "#F0FDF4", borderRadius: 8, padding: "8px 12px", marginBottom: 12, fontSize: 13, color: "#166534" }}>
                      {stockLabel}: <strong>{stockQty ?? 0} ถัง</strong>
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>จำนวน (ถัง)</div>
                      <input type="number" min="1" value={walkinForm.qty} onChange={e => setWalkinForm(f => ({ ...f, qty: e.target.value }))}
                        style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ราคา (บาท)</div>
                      <input type="number" value={walkinForm.price} onChange={e => setWalkinForm(f => ({ ...f, price: e.target.value }))}
                        style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
                    </div>
                  </div>
                </>
              );
            })() : (
              <>
                <div style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>สินค้า *</div>
                  <EquipSearchSelect
                    equipList={equipList}
                    value={walkinForm.equipId || ""}
                    placeholder="-- เลือกสินค้า --"
                    onChange={(id, item) => setWalkinForm(f => ({ ...f, equipId: id || "", price: item?.price || "" }))}
                    style={{ width: "100%", boxSizing: "border-box" }}
                  />
                </div>
                <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>จำนวน</div>
                    <input type="number" min="1" value={walkinForm.qty} onChange={e => setWalkinForm(f => ({ ...f, qty: e.target.value }))}
                      style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ราคา (บาท)</div>
                    <input type="number" value={walkinForm.price} onChange={e => setWalkinForm(f => ({ ...f, price: e.target.value }))}
                      style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
                  </div>
                </div>
              </>
            )}

            {/* Add to cart button */}
            <button onClick={addToWalkinCart} style={{
              width: "100%", padding: 11, borderRadius: 10, border: "none",
              background: ORANGE, color: WHITE, fontWeight: 800, fontSize: 14, cursor: "pointer", marginBottom: 16,
            }}>➕ เพิ่มใส่ตะกร้า</button>

            {/* Cart */}
            {walkinCart.length > 0 && (
              <div style={{ background: "#F8FAFC", border: "2px solid #E5E7EB", borderRadius: 12, padding: 12, marginBottom: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: NAVY, marginBottom: 8 }}>🛒 ตะกร้าสินค้า</div>
                {walkinCart.map((it, idx) => (
                  <div key={idx} onClick={() => {
                    // โหลดรายการกลับมาแก้ไข แล้วลบออกจากตะกร้า
                    if (it.type === "equipment") {
                      setWalkinType("equipment");
                      setWalkinForm(f => ({ ...f, equipId: it.equipId, qty: it.qty, price: String(it.price) }));
                    } else {
                      setWalkinType(it.type || "gas");
                      setWalkinForm(f => ({ ...f, gasBrand: it.brandName || "", gasWeight: String(it.weightKg || ""), stockId: it.stockId || "", qty: it.qty, price: String(it.price) }));
                    }
                    setWalkinCart(c => c.filter((_, i) => i !== idx));
                  }} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 0", borderBottom: idx < walkinCart.length - 1 ? "1px solid #E5E7EB" : "none", cursor: "pointer" }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: "#1F2937" }}>{it.label} <span style={{ fontSize: 10, color: ORANGE, fontWeight: 600 }}>แตะเพื่อแก้ไข</span></div>
                      <div style={{ fontSize: 12, color: GRAY }}>x{it.qty} × ฿{Number(it.price).toLocaleString()} = <strong>฿{(it.qty * it.price).toLocaleString()}</strong></div>
                    </div>
                    <button onClick={e => { e.stopPropagation(); setWalkinCart(c => c.filter((_, i) => i !== idx)); }}
                      style={{ background: "#FEF2F2", border: "none", color: "#EF4444", fontSize: 14, cursor: "pointer", padding: "4px 8px", borderRadius: 6, lineHeight: 1 }}>✕</button>
                  </div>
                ))}
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 10, paddingTop: 8, borderTop: "2px solid #D1D5DB" }}>
                  <span style={{ fontWeight: 800, fontSize: 14, color: NAVY }}>รวมทั้งสิ้น</span>
                  <span style={{ fontWeight: 900, fontSize: 16, color: "#059669" }}>฿{walkinCart.reduce((s, i) => s + i.qty * i.price, 0).toLocaleString()}</span>
                </div>
              </div>
            )}

            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ช่องทางชำระเงิน</div>
              <select value={walkinForm.paymentMethod} onChange={e => setWalkinForm(f => ({ ...f, paymentMethod: e.target.value }))}
                style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }}>
                <option value="cash">เงินสด</option>
                <option value="qr">โอน</option>
              </select>
            </div>
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>หมายเหตุ</div>
              <input value={walkinForm.note} onChange={e => setWalkinForm(f => ({ ...f, note: e.target.value }))}
                style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
            </div>
            <button onClick={saveWalkin} disabled={walkinSaving || walkinCart.length === 0} style={{
              width: "100%", padding: 13, borderRadius: 12, border: "none",
              background: walkinCart.length === 0 ? "#9CA3AF" : "#10B981", color: WHITE, fontWeight: 800, fontSize: 15, cursor: walkinCart.length === 0 ? "not-allowed" : "pointer",
              opacity: walkinSaving ? 0.6 : 1,
            }}>{walkinSaving ? "กำลังบันทึก..." : `✅ บันทึกการขาย${walkinCart.length > 0 ? ` (${walkinCart.length} รายการ)` : ""}`}</button>
          </div>
        </div>
      )}

      {/* Walk-in result modal */}
      {walkinResult && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.5)", zIndex: 400, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: WHITE, borderRadius: 20, padding: 28, width: "100%", maxWidth: 360, textAlign: "center" }}>
            <div style={{ fontSize: 48, marginBottom: 8 }}>✅</div>
            <h2 style={{ fontSize: 16, fontWeight: 800, color: NAVY, marginBottom: 6 }}>บันทึกการขายสำเร็จ</h2>
            <p style={{ fontSize: 13, color: GRAY, marginBottom: 4 }}>เลขออเดอร์: <strong style={{ color: NAVY }}>{walkinResult.order.orderNumber}</strong></p>
            <p style={{ fontSize: 13, color: GRAY, marginBottom: 4 }}>รายการ: <strong style={{ color: NAVY }}>{(walkinResult.cart || []).length} รายการ</strong></p>
            <p style={{ fontSize: 13, color: GRAY, marginBottom: 20 }}>ยอดรวม: <strong style={{ color: NAVY }}>฿{Number(walkinResult.order.total).toLocaleString()}</strong></p>
            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={() => setWalkinResult(null)} style={{ flex: 1, padding: 12, borderRadius: 10, border: "2px solid #E5E7EB", background: WHITE, color: GRAY, fontWeight: 700, fontSize: 14, cursor: "pointer" }}>ปิด</button>
              <button onClick={() => { printWalkinReceipt(walkinResult.order, walkinResult.cart); setWalkinResult(null); }} style={{ flex: 1, padding: 12, borderRadius: 10, border: "none", background: NAVY, color: WHITE, fontWeight: 800, fontSize: 14, cursor: "pointer" }}>🖨 ปริ้นใบเสร็จ</button>
            </div>
          </div>
        </div>
      )}

      {/* Create order modal */}
      {showCreate && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.5)", zIndex: 400, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, overflowY: "auto" }}>
          <div style={{ background: WHITE, borderRadius: 20, padding: 24, width: "100%", maxWidth: 420, margin: "auto", maxHeight: "90vh", overflowY: "auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 16 }}>
              <h2 style={{ fontSize: 16, fontWeight: 800, color: NAVY }}>📞 เพิ่มออเดอร์ (ลูกค้าโทรสั่ง)</h2>
              <button onClick={() => { setShowCreate(false); setCreateCart([]); setCreateForm(EMPTY_ORDER()); setCreateCustKnown(false); setCreateCustAddrs([]); setCustHistory([]); setHistoryKey(""); setOrigContact(null); }} style={{ background: "none", border: "none", fontSize: 20, color: GRAY, cursor: "pointer" }}>✕</button>
            </div>

            {/* Type toggle */}
            <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
              {[["gas","⛽ ถังแก๊ส"],["new_tank","🆕 ถังใหม่"],["equipment","🔧 อะไหล่"]].map(([k, label]) => (
                <button key={k} onClick={() => setCreateForm(f => ({ ...f, orderType: k }))} style={{
                  flex: 1, padding: "8px", borderRadius: 8, border: "none", fontSize: 13, fontWeight: 700, cursor: "pointer",
                  background: createForm.orderType === k ? NAVY : "#F3F4F6", color: createForm.orderType === k ? WHITE : GRAY,
                }}>{label}</button>
              ))}
            </div>

            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ชื่อลูกค้า</div>
              <CustomerAutocomplete
                value={createForm.customerName}
                onChange={v => { setCreateForm(f => ({ ...f, customerName: v })); setCreateCustKnown(false); setCreateCustAddrs([]); setCustHistory([]); }}
                onSelect={c => {
                  setCreateCustKnown(true);
                  setCreateCustAddrs(c.addresses || []);
                  setOrigContact({ name: c.customerName || "", phone: c.customerPhone || "", address: c.addresses?.[0] || c.deliveryAddress || "" });
                  setCreateForm(f => ({
                    ...f,
                    customerName:    c.customerName || "",
                    customerPhone:   c.customerPhone || f.customerPhone || "",
                    deliveryAddress: f.deliveryAddress || c.addresses?.[0] || c.deliveryAddress || "",
                    brandId:   f.brandId   || c.brandId   || "",
                    productId: f.productId || c.productId || "",
                    unitPrice: c.unitPrice ? String(c.unitPrice) : f.unitPrice,
                  }));
                }}
                field="name"
              />
            </div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>เบอร์โทร</div>
              <CustomerAutocomplete
                type="tel"
                value={createForm.customerPhone}
                onChange={v => setCreateForm(f => ({ ...f, customerPhone: v }))}
                onSelect={c => {
                  setCreateCustKnown(true);
                  setCreateCustAddrs(c.addresses || []);
                  setOrigContact({ name: c.customerName || "", phone: c.customerPhone || "", address: c.addresses?.[0] || c.deliveryAddress || "" });
                  const incomingName2 = (c.customerName && c.customerName !== "ลูกค้าหน้าร้าน") ? c.customerName : "";
                  setCreateForm(f => ({
                    ...f,
                    customerName:    f.customerName    || incomingName2,
                    customerPhone:   c.customerPhone   || "",
                    deliveryAddress: f.deliveryAddress || c.addresses?.[0] || c.deliveryAddress || "",
                    brandId:   f.brandId   || c.brandId   || "",
                    productId: f.productId || c.productId || "",
                    unitPrice: c.unitPrice ? String(c.unitPrice) : f.unitPrice,
                  }));
                }}
                placeholder="ไม่ระบุได้"
                field="phone"
              />
            </div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ที่อยู่จัดส่ง</div>
              {(!createForm.customerName || createCustKnown) ? (
                <CustomerAutocomplete
                  value={createForm.deliveryAddress}
                  onChange={v => setCreateForm(f => ({ ...f, deliveryAddress: v }))}
                  onSelect={c => {
                    setCreateCustAddrs(c.addresses || []);
                    setCreateCustKnown(true);
                    setOrigContact({ name: c.customerName || "", phone: c.customerPhone || "", address: c.addresses?.[0] || c.deliveryAddress || "" });
                    setCreateForm(f => ({
                      ...f,
                      customerName:    f.customerName    || c.customerName || "",
                      customerPhone:   f.customerPhone   || c.customerPhone || "",
                      deliveryAddress: c.addresses?.[0]  || c.deliveryAddress || f.deliveryAddress,
                      brandId:   f.brandId   || c.brandId   || "",
                      productId: f.productId || c.productId || "",
                      unitPrice: c.unitPrice ? String(c.unitPrice) : f.unitPrice,
                    }));
                  }}
                  placeholder="บ้านเลขที่ ซอย..."
                  field="address"
                />
              ) : (
                <input
                  value={createForm.deliveryAddress}
                  onChange={e => setCreateForm(f => ({ ...f, deliveryAddress: e.target.value }))}
                  placeholder="บ้านเลขที่ ซอย..."
                  style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }}
                />
              )}
              {createCustAddrs.length > 1 && (
                <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                  {createCustAddrs.map((addr, i) => (
                    <div key={i} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <button onClick={() => setCreateForm(f => ({ ...f, deliveryAddress: addr }))}
                        style={{ flex: 1, padding: "6px 10px", borderRadius: 8, border: "2px solid #E5E7EB", background: "#F9FAFB", textAlign: "left", fontSize: 12, color: NAVY, cursor: "pointer" }}>
                        📍 {addr}
                      </button>
                      <button onClick={() => setCreateCustAddrs(a => a.filter((_, j) => j !== i))}
                        style={{ padding: "5px 8px", borderRadius: 7, border: "1.5px solid #E5E7EB", background: WHITE, color: GRAY, fontSize: 13, fontWeight: 700, cursor: "pointer", flexShrink: 0, lineHeight: 1 }}>×</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            {custHistory.length > 0 && (
              <div style={{ marginBottom: 14, background: "#F0F9FF", borderRadius: 10, padding: "10px 12px" }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#0369A1", marginBottom: 8 }}>⏱ ประวัติการสั่งซื้อ — กดเพื่อเพิ่มลงตะกร้า</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {custHistory.filter(h => {
                    const hk = `${h.type}|${h.brandName}|${h.weightKg}|${Math.round(h.unitPrice)}`;
                    return !hiddenHistKeys.has(hk);
                  }).map((h, i) => {
                    const hk = `${h.type}|${h.brandName}|${h.weightKg}|${Math.round(h.unitPrice)}`;
                    const label = h.type === "new_tank"
                      ? `🆕 ถังใหม่ ${h.brandName} ${h.weightKg}กก.`
                      : `⛽ ${h.brandName} ${h.weightKg ? h.weightKg + "กก." : ""}`;
                    return (
                      <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: WHITE, borderRadius: 8, padding: "8px 10px", border: "1.5px solid #BAE6FD" }}>
                        <div>
                          <span style={{ fontSize: 13, fontWeight: 700, color: NAVY }}>{label}</span>
                          <span style={{ fontSize: 12, color: ORANGE, fontWeight: 700, marginLeft: 8 }}>฿{Number(h.unitPrice).toLocaleString()}</span>
                          {h.count > 1 && <span style={{ fontSize: 11, color: GRAY, marginLeft: 6 }}>({h.count} ครั้ง)</span>}
                        </div>
                        <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                          <button onClick={() => setHistoryQtyPicker({ h, label, hk })}
                            style={{ padding: "5px 12px", borderRadius: 7, border: "none", background: NAVY, color: WHITE, fontSize: 12, fontWeight: 700, cursor: "pointer" }}>+ เพิ่ม</button>
                          <button onClick={() => {
                            const next = new Set([...hiddenHistKeys, hk]);
                            setHiddenHistKeys(next);
                            try { localStorage.setItem(`hiddenHist:${historyKey}`, JSON.stringify([...next])); } catch {}
                          }}
                            style={{ padding: "5px 8px", borderRadius: 7, border: "1.5px solid #E5E7EB", background: WHITE, color: GRAY, fontSize: 13, fontWeight: 700, cursor: "pointer", lineHeight: 1 }}>×</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>หมายเหตุ</div>
              <input type="text" value={createForm.note} onChange={e => setCreateForm(f => ({ ...f, note: e.target.value }))}
                style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
            </div>

            {(() => {
              const selDate = createForm.orderDate || todayStr();
              const isFuture = selDate > todayStr();
              const isPast = selDate < todayStr();
              const label = isFuture ? "📅 วันส่ง (สั่งล่วงหน้า)" : "📅 วันที่ออเดอร์";
              const borderColor = isFuture ? "#3B82F6" : isPast ? "#F47B20" : "#E5E7EB";
              const hint = isFuture
                ? `📌 จะแสดงในวัน ${new Date(selDate + "T00:00:00").toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" })}`
                : isPast
                ? `📌 บันทึกย้อนหลัง ${new Date(selDate + "T00:00:00").toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" })}`
                : null;
              return (
                <div style={{ marginBottom: 14 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>{label}</div>
                  <input type="date" value={selDate}
                    onChange={e => setCreateForm(f => ({ ...f, orderDate: e.target.value, scheduledDate: e.target.value > todayStr() ? e.target.value : "" }))}
                    style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: `2px solid ${borderColor}`, fontSize: 14, boxSizing: "border-box", background: isFuture ? "#EFF6FF" : "white" }} />
                  {hint && <p style={{ fontSize: 11, color: isFuture ? "#3B82F6" : "#F47B20", marginTop: 4 }}>{hint}</p>}
                </div>
              );
            })()}

            {createForm.orderType !== "equipment" && createForm.orderType === "gas" ? (
              <>
                <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ยี่ห้อ *</div>
                    <select value={createForm.brandId} onChange={e => setCreateForm(f => ({ ...f, brandId: e.target.value, productId: "", unitPrice: "" }))}
                      style={SEL()}>
                      <option value="">-- เลือก --</option>
                      {brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>น้ำหนัก *</div>
                    {(() => {
                      const selBrand = brands.find(b => b.id === createForm.brandId);
                      const stockWeights = gasStocks
                        .filter(s => !selBrand || s.brandName === selBrand.name || (SHARED_BRANDS.includes(selBrand.name) && SHARED_BRANDS.includes(s.brandName)))
                        .map(s => Number(s.weightKg));
                      const allKgs = [...new Set([...ALL_WEIGHTS, ...stockWeights])].sort((a,b)=>a-b);
                      return (
                        <select value={createForm.productId || createForm._weightKg || ""} onChange={e => {
                          const val = e.target.value;
                          const prod = products.find(x => x.id === val);
                          const getPrice = (kg, prodObj) => {
                            if (prodObj?.homePrice) return String(prodObj.homePrice);
                            return DEFAULT_PRICE[Number(kg)] ? String(DEFAULT_PRICE[Number(kg)]) : "";
                          };
                          if (prod) {
                            setCreateForm(f => ({ ...f, productId: val, _weightKg: "", unitPrice: getPrice(prod.kg, prod) }));
                          } else {
                            const kg = Number(val);
                            const matchProd = products.find(p => (p.brandId || p.brand_id) === createForm.brandId && Number(p.kg) === kg);
                            if (matchProd) {
                              setCreateForm(f => ({ ...f, productId: matchProd.id, _weightKg: "", unitPrice: getPrice(kg, matchProd) }));
                            } else {
                              setCreateForm(f => ({ ...f, productId: "", _weightKg: String(kg), unitPrice: getPrice(kg, null) }));
                            }
                          }
                        }} style={SEL()}>
                          <option value="">-- เลือก --</option>
                          {allKgs.map(kg => {
                            const prod = products.find(p => (p.brandId || p.brand_id) === createForm.brandId && Number(p.kg) === kg);
                            return <option key={kg} value={prod?.id || String(kg)}>{kg} กก.</option>;
                          })}
                        </select>
                      );
                    })()}
                  </div>
                </div>
                {(createForm.productId || createForm._weightKg) && (
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ราคา (บาท)</div>
                    <input type="number" value={createForm.unitPrice || ""} onChange={e => setCreateForm(f => ({ ...f, unitPrice: e.target.value }))}
                      placeholder="ราคาต่อถัง"
                      style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
                  </div>
                )}
              </>
            ) : createForm.orderType !== "equipment" ? (() => {
              const ntBrands = [...new Set([...brands.map(b => b.name), ...gasStocks.map(s => s.brandName)])].sort();
              const ntWeights = [...new Set([...ALL_WEIGHTS, ...gasStocks.filter(s => !createForm.ntBrand || s.brandName === createForm.ntBrand || (SHARED_BRANDS.includes(createForm.ntBrand) && SHARED_BRANDS.includes(s.brandName))).map(s => Number(s.weightKg))])].sort((a,b)=>a-b);
              const ntStock = findStockByBrand(gasStocks, createForm.ntBrand, createForm.ntWeight);
              return (
                <>
                  <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ยี่ห้อ *</div>
                      <select value={createForm.ntBrand || ""} onChange={e => setCreateForm(f => ({ ...f, ntBrand: e.target.value, ntWeight: "", newTankStockId: "" }))}
                        style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }}>
                        <option value="">-- เลือก --</option>
                        {ntBrands.map(b => <option key={b} value={b}>{b}</option>)}
                      </select>
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>น้ำหนัก *</div>
                      <select value={createForm.ntWeight || ""} onChange={e => {
                        const w = e.target.value;
                        const s = findStockByBrand(gasStocks, createForm.ntBrand, w);
                        const autoPrice = s?.newTankPrice != null ? String(s.newTankPrice) : "";
                        setCreateForm(f => ({ ...f, ntWeight: w, newTankStockId: s?.id || "", newTankPrice: autoPrice || f.newTankPrice }));
                      }} style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }}>
                        <option value="">-- เลือก --</option>
                        {ntWeights.map(w => <option key={w} value={w}>{w} กก.</option>)}
                      </select>
                    </div>
                  </div>
                  {ntStock && createForm.ntBrand && createForm.ntWeight && (
                    <div style={{ background: "#F0FDF4", borderRadius: 8, padding: "8px 12px", marginBottom: 12, fontSize: 13, color: "#166534" }}>
                      ถังใหม่ในสต็อก: <strong>{sharedStockQty(gasStocks, createForm.ntBrand, createForm.ntWeight, "newTank")} ถัง</strong>
                    </div>
                  )}
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ราคา (บาท) *</div>
                    <input type="number" value={createForm.newTankPrice || ""} onChange={e => setCreateForm(f => ({ ...f, newTankPrice: e.target.value }))}
                      style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
                  </div>
                </>
              );
            })() : null}

            {createForm.orderType === "equipment" && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>อะไหล่ *</div>
                <EquipSearchSelect
                  equipList={equipList}
                  value={createForm.equipId || ""}
                  placeholder="-- เลือกอะไหล่ --"
                  onChange={(id, eq) => setCreateForm(f => ({ ...f, equipId: id || "", equipName: eq?.name || "", unitPrice: eq?.price ? String(eq.price) : f.unitPrice }))}
                  style={{ width: "100%", boxSizing: "border-box" }}
                />
                <div style={{ marginTop: 8 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ราคา (บาท) *</div>
                  <input type="number" value={createForm.unitPrice || ""} onChange={e => setCreateForm(f => ({ ...f, unitPrice: e.target.value }))}
                    style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
                </div>
              </div>
            )}

            <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>{createForm.orderType === "equipment" ? "จำนวน (ชิ้น)" : "จำนวน (ถัง)"}</div>
                <input type="number" min="1" value={createForm.qty} onChange={e => setCreateForm(f => ({ ...f, qty: e.target.value }))}
                  style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ชำระ</div>
                <select value={createForm.paymentMethod} onChange={e => setCreateForm(f => ({ ...f, paymentMethod: e.target.value }))}
                  style={{ width: "100%", padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }}>
                  <option value="cash">เงินสด</option>
                  <option value="qr">โอน</option>
                  <option value="cod">เก็บปลายทาง</option>
                </select>
              </div>
            </div>

            {/* ค่ายก */}
            {(createForm.orderType === "gas" || createForm.orderType === "new_tank") && (() => {
              const w = createForm.orderType === "gas"
                ? products.find(p => p.id === createForm.productId)?.kg
                : createForm.ntWeight;
              const rate = LIFTING_RATE(w);
              const floors = Number(createForm.liftingFloors) || 0;
              const liftFee = floors * rate;
              return (
                <div style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 4 }}>ค่ายก (จำนวนชั้น)</div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <input type="number" min="0" value={createForm.liftingFloors} onChange={e => setCreateForm(f => ({ ...f, liftingFloors: e.target.value }))}
                      placeholder="0" style={{ width: 90, padding: "9px 12px", borderRadius: 8, border: "2px solid #E5E7EB", fontSize: 14, boxSizing: "border-box" }} />
                    {rate > 0 ? (
                      <span style={{ fontSize: 13, color: floors > 0 ? ORANGE : GRAY, fontWeight: 700 }}>
                        {rate} บาท/ชั้น{floors > 0 ? ` = ฿${liftFee.toLocaleString()}` : ""}
                      </span>
                    ) : (
                      <span style={{ fontSize: 12, color: GRAY }}>4kg=5฿/ชั้น · 7,8,11.5,13.5,15kg=10฿/ชั้น</span>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Add to cart */}
            <button onClick={addToCreateCart} style={{
              width: "100%", padding: 11, borderRadius: 10, border: "none",
              background: ORANGE, color: WHITE, fontWeight: 800, fontSize: 14, cursor: "pointer", marginBottom: 14,
            }}>➕ เพิ่มใส่ตะกร้า</button>

            {/* Cart */}
            {createCart.length > 0 && (
              <div ref={cartRef} style={{ background: "#F8FAFC", border: "2px solid #E5E7EB", borderRadius: 12, padding: 12, marginBottom: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: NAVY, marginBottom: 8 }}>🛒 ตะกร้าสินค้า</div>
                {createCart.map((it, idx) => (
                  <div key={idx} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 0", borderBottom: idx < createCart.length - 1 ? "1px solid #E5E7EB" : "none" }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: "#1F2937" }}>{it.label}</div>
                      <div style={{ fontSize: 12, color: GRAY }}>x{it.qty} × ฿{Number(it.price).toLocaleString()} = <strong>฿{(it.qty * it.price).toLocaleString()}</strong></div>
                    </div>
                    <button onClick={() => setCreateCart(c => c.filter((_, i) => i !== idx))}
                      style={{ background: "none", border: "none", color: "#EF4444", fontSize: 18, cursor: "pointer", padding: "0 4px" }}>✕</button>
                  </div>
                ))}
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 10, paddingTop: 8, borderTop: "2px solid #D1D5DB" }}>
                  <span style={{ fontWeight: 800, fontSize: 14, color: NAVY }}>รวมทั้งสิ้น</span>
                  <span style={{ fontWeight: 900, fontSize: 16, color: "#059669" }}>฿{createCart.reduce((s, i) => s + i.qty * i.price, 0).toLocaleString()}</span>
                </div>
              </div>
            )}

            <button onClick={confirmCreateOrder} disabled={creating || createCart.length === 0} style={{
              width: "100%", padding: 13, borderRadius: 12, border: "none",
              background: createCart.length === 0 ? "#9CA3AF" : "#10B981",
              color: WHITE, fontWeight: 800, fontSize: 15,
              cursor: createCart.length === 0 ? "not-allowed" : "pointer",
              opacity: creating ? 0.6 : 1,
            }}>
              {creating ? "กำลังสร้าง..." : `✅ ยืนยันออเดอร์${createCart.length > 0 ? ` (${createCart.length} รายการ)` : ""}`}
            </button>
          </div>
        </div>
      )}

      {/* History qty picker */}
      {historyQtyPicker && (() => {
        const { h, label } = historyQtyPicker;
        let pickerQty = 1;
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.55)", zIndex: 600, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
            <div style={{ background: WHITE, borderRadius: 18, padding: 24, width: "100%", maxWidth: 320 }}>
              <div style={{ fontSize: 15, fontWeight: 800, color: NAVY, marginBottom: 4 }}>{label}</div>
              <div style={{ fontSize: 13, color: ORANGE, fontWeight: 700, marginBottom: 16 }}>฿{Number(h.unitPrice).toLocaleString()} / ถัง</div>
              <div style={{ fontSize: 11, fontWeight: 700, color: GRAY, marginBottom: 6 }}>จำนวน (ถัง)</div>
              <input id="hist-qty-input" type="number" min="1" defaultValue={1}
                onChange={e => { pickerQty = Math.max(1, parseInt(e.target.value) || 1); }}
                style={{ width: "100%", padding: "10px 14px", borderRadius: 10, border: "2px solid #E5E7EB", fontSize: 20, fontWeight: 800, textAlign: "center", boxSizing: "border-box", marginBottom: 16 }} />
              <div style={{ display: "flex", gap: 10 }}>
                <button onClick={() => setHistoryQtyPicker(null)}
                  style={{ flex: 1, padding: 12, borderRadius: 10, border: "2px solid #E5E7EB", background: WHITE, color: GRAY, fontWeight: 700, fontSize: 14, cursor: "pointer" }}>ยกเลิก</button>
                <button onClick={() => {
                  const qty = Math.max(1, parseInt(document.getElementById("hist-qty-input")?.value) || 1);
                  const stock = gasStocks.find(s => s.brandName === h.brandName && Number(s.weightKg) === Number(h.weightKg));
                  const newItem = h.type === "new_tank"
                    ? { type: "new_tank", stockId: stock?.id, brandName: h.brandName, weightKg: h.weightKg, label, qty, price: h.unitPrice, equipId: null, name: label }
                    : { type: "gas", brandId: brands.find(b => b.name === h.brandName)?.id, productId: products.find(p => Number(p.kg) === Number(h.weightKg))?.id, brandName: h.brandName, weightKg: h.weightKg, label, qty, price: h.unitPrice, equipId: null, name: label };
                  if (historyQtyPicker.target === "edit") {
                    setEditItems(c => [...(c || []), newItem]);
                  } else {
                    setCreateCart(c => [...c, newItem]);
                    setTimeout(() => cartRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 100);
                  }
                  setHistoryQtyPicker(null);
                }} style={{ flex: 2, padding: 12, borderRadius: 10, border: "none", background: NAVY, color: WHITE, fontWeight: 800, fontSize: 14, cursor: "pointer" }}>✅ เพิ่มลงตะกร้า</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Split Drivers Modal ── */}
    {splitModal && (
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <div style={{ background: "#fff", borderRadius: 16, padding: 24, width: "100%", maxWidth: 420, maxHeight: "90vh", overflowY: "auto" }}>
          <h3 style={{ margin: "0 0 4px", color: NAVY, fontSize: 16 }}>🛵 แบ่งคนส่ง</h3>
          <p style={{ margin: "0 0 16px", fontSize: 12, color: GRAY }}>{splitModal.orderNumber} · รวม {splitModal.qty} ถัง</p>

          {splitRows.map((row, i) => (
            <div key={i} style={{ display: "flex", gap: 8, marginBottom: 10, alignItems: "center" }}>
              <span style={{ fontSize: 12, color: GRAY, width: 20, flexShrink: 0 }}>#{i + 1}</span>
              <select value={row.driverId} onChange={e => setSplitRows(r => r.map((x, j) => j === i ? { ...x, driverId: e.target.value } : x))}
                style={{ flex: 2, padding: "6px 8px", borderRadius: 8, border: "1.5px solid #E5E7EB", fontSize: 13 }}>
                <option value="">-- เลือกคนส่ง --</option>
                {drivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <input type="number" min={1} value={row.qty} onChange={e => setSplitRows(r => r.map((x, j) => j === i ? { ...x, qty: Number(e.target.value) } : x))}
                style={{ width: 56, padding: "6px 8px", borderRadius: 8, border: "1.5px solid #E5E7EB", fontSize: 13, textAlign: "center" }} />
              <span style={{ fontSize: 11, color: GRAY }}>ถัง</span>
              {splitRows.length > 2 && (
                <button onClick={() => setSplitRows(r => r.filter((_, j) => j !== i))}
                  style={{ background: "none", border: "none", color: "#EF4444", fontSize: 18, cursor: "pointer", lineHeight: 1 }}>✕</button>
              )}
            </div>
          ))}

          {(() => {
            const total = splitRows.reduce((s, r) => s + (Number(r.qty) || 0), 0);
            const ok = total === splitModal.qty;
            return (
              <p style={{ fontSize: 12, color: ok ? "#059669" : "#EF4444", fontWeight: 700, marginBottom: 10 }}>
                รวม {total} ถัง {ok ? "✓" : `(ต้องรวมได้ ${splitModal.qty} ถัง)`}
              </p>
            );
          })()}

          <button onClick={() => setSplitRows(r => [...r, { driverId: "", qty: 1 }])}
            style={{ width: "100%", padding: "7px", borderRadius: 8, border: "1.5px dashed #D1D5DB", background: "#F9FAFB", color: GRAY, fontSize: 12, cursor: "pointer", marginBottom: 14 }}>
            + เพิ่มคนส่ง
          </button>

          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setSplitModal(null)} style={{ flex: 1, padding: "9px", borderRadius: 10, border: "1.5px solid #E5E7EB", background: "#F9FAFB", color: GRAY, fontWeight: 700, fontSize: 13, cursor: "pointer" }}>ยกเลิก</button>
            <button disabled={splitting} onClick={async () => {
              const total = splitRows.reduce((s, r) => s + (Number(r.qty) || 0), 0);
              if (total !== splitModal.qty) return alert(`จำนวนรวมต้องเท่ากับ ${splitModal.qty} ถัง`);
              if (splitRows.some(r => !r.driverId)) return alert("กรุณาเลือกคนส่งทุกแถว");
              setSplitting(true);
              try {
                await api.post(`/api/v1/orders/${splitModal.id}/split`, { splits: splitRows });
                setSplitModal(null);
                fetch();
                if (selected?.id === splitModal.id) setSelected(s => s ? { ...s } : s);
              } catch (e) {
                alert(e.response?.data?.error || "เกิดข้อผิดพลาด");
              } finally { setSplitting(false); }
            }} style={{ flex: 2, padding: "9px", borderRadius: 10, border: "none", background: NAVY, color: "#fff", fontWeight: 700, fontSize: 13, cursor: splitting ? "not-allowed" : "pointer", opacity: splitting ? 0.7 : 1 }}>
              {splitting ? "กำลังแยก..." : "✂️ ยืนยันแยกออเดอร์"}
            </button>
          </div>
        </div>
      </div>
    )}

    {/* ── Split Payment Modal ── */}
    {splitPayModal && (
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <div style={{ background: "#fff", borderRadius: 16, padding: 24, width: "100%", maxWidth: 380 }}>
          <h3 style={{ margin: "0 0 4px", color: NAVY, fontSize: 16 }}>💳 บันทึกการแบ่งจ่าย</h3>
          <p style={{ margin: "0 0 16px", fontSize: 12, color: GRAY }}>{splitPayModal.orderNumber} · ยอดรวม ฿{Number(splitPayModal.total).toLocaleString()}</p>
          {splitPayRows.map((row, i) => (
            <div key={i} style={{ display: "flex", gap: 8, marginBottom: 10, alignItems: "center" }}>
              <select value={row.method} onChange={e => setSplitPayRows(r => r.map((x, j) => j === i ? { ...x, method: e.target.value } : x))}
                style={{ flex: 1, padding: "7px 8px", borderRadius: 8, border: "1.5px solid #E5E7EB", fontSize: 13 }}>
                <option value="cash">เงินสด</option>
                <option value="qr">โอน</option>
                <option value="cod">เก็บปลายทาง</option>
              </select>
              <input type="number" min={0} placeholder="จำนวนเงิน" value={row.amount} onChange={e => setSplitPayRows(r => r.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))}
                style={{ flex: 1, padding: "7px 8px", borderRadius: 8, border: "1.5px solid #E5E7EB", fontSize: 13 }} />
              {splitPayRows.length > 2 && (
                <button onClick={() => setSplitPayRows(r => r.filter((_, j) => j !== i))}
                  style={{ background: "none", border: "none", color: "#EF4444", fontSize: 18, cursor: "pointer" }}>✕</button>
              )}
            </div>
          ))}
          {(() => {
            const sum = splitPayRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
            const diff = sum - Number(splitPayModal.total);
            return <p style={{ fontSize: 12, fontWeight: 700, color: diff === 0 ? "#059669" : "#EF4444", marginBottom: 10 }}>
              รวม ฿{sum.toLocaleString()} {diff === 0 ? "✓" : diff > 0 ? `(เกิน ฿${diff.toLocaleString()})` : `(ขาด ฿${Math.abs(diff).toLocaleString()})`}
            </p>;
          })()}
          <button onClick={() => setSplitPayRows(r => [...r, { method: "cash", amount: "" }])}
            style={{ width: "100%", padding: "7px", borderRadius: 8, border: "1.5px dashed #D1D5DB", background: "#F9FAFB", color: GRAY, fontSize: 12, cursor: "pointer", marginBottom: 14 }}>
            + เพิ่มรายการ
          </button>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setSplitPayModal(null)} style={{ flex: 1, padding: "9px", borderRadius: 10, border: "1.5px solid #E5E7EB", background: "#F9FAFB", color: GRAY, fontWeight: 700, fontSize: 13, cursor: "pointer" }}>ยกเลิก</button>
            <button onClick={async () => {
              const rows = splitPayRows.filter(r => Number(r.amount) > 0);
              if (!rows.length) return;
              const baseNote = (splitPayModal.note || "").replace(/\n?__payments:\[.*?\]/, "").trimEnd();
              const newNote = baseNote ? `${baseNote}\n__payments:${JSON.stringify(rows)}` : `__payments:${JSON.stringify(rows)}`;
              try {
                await api.put(`/api/v1/orders/${splitPayModal.id}`, { note: newNote });
                setSelected(s => s?.id === splitPayModal.id ? { ...s, note: newNote } : s);
                fetch();
                setSplitPayModal(null);
              } catch (e) { alert(e.response?.data?.error || "เกิดข้อผิดพลาด"); }
            }} style={{ flex: 2, padding: "9px", borderRadius: 10, border: "none", background: NAVY, color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>
              ✅ บันทึก
            </button>
          </div>
        </div>
      </div>
    )}
    </div>
  );
}
