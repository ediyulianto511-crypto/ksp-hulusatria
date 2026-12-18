// Kirim pengingat WA (teks) ke banyak anggota sekaligus lewat Fonnte.
// Satu permintaan berisi semua pesan hari itu (parameter "data"); Fonnte yang memberi jeda antar pesan
// supaya nomor kantor tidak diblokir WhatsApp. Token Fonnte: Vercel > Environment Variables > FONNTE_TOKEN.
const SUPABASE_URL = "https://tmepqhwuplutbnzlyihp.supabase.co";
const SUPABASE_KEY = "sb_publishable_XaXeoIxoBGts7Gzjq_OA0Q_ap64Lzs3";

module.exports = async (req, res) => {
  const asal = req.headers.origin || "";
  if (/^https:\/\/(ksp\.hulusatria36\.co\.id|ediyulianto511-crypto\.github\.io|[a-z0-9-]+\.vercel\.app)$/.test(asal)) {
    res.setHeader("Access-Control-Allow-Origin", asal);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Metode tidak didukung" });
  const token = process.env.FONNTE_TOKEN;
  if (!token) return res.status(500).json({ ok: false, error: "Token Fonnte belum dipasang di Vercel" });

  // Hanya pengguna yang sudah login di aplikasi yang boleh mengirim.
  const auth = req.headers.authorization || "";
  const cek = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: SUPABASE_KEY, Authorization: auth } });
  if (!cek.ok) return res.status(401).json({ ok: false, error: "Sesi login tidak valid, silakan login ulang" });

  let b = req.body || {};
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  const L = (Array.isArray(b.pesan) ? b.pesan : [])
    .map((p) => ({ target: String((p && p.target) || "").replace(/[^0-9]/g, ""), message: String((p && p.message) || "").slice(0, 4000) }))
    .filter((p) => p.target.length >= 9 && p.message.trim());
  if (!L.length) return res.status(400).json({ ok: false, error: "Tidak ada pesan yang bisa dikirim" });
  if (L.length > 500) return res.status(400).json({ ok: false, error: "Terlalu banyak pesan dalam sehari (maks 500)" });

  const kirim = async (jeda) => {
    const data = L.map((p) => ({ target: p.target, message: p.message, countryCode: "62", delay: jeda }));
    const fd = new FormData();
    fd.append("data", JSON.stringify(data));
    const r = await fetch("https://api.fonnte.com/send", { method: "POST", headers: { Authorization: token }, body: fd });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok && j.status !== false, j };
  };
  try {
    let h = await kirim("15-30");
    // Bila Fonnte tidak menerima jeda acak, ulangi dengan jeda tetap 20 detik.
    if (!h.ok && /delay/i.test(String(h.j.reason || h.j.detail || ""))) h = await kirim("20");
    if (!h.ok) return res.status(502).json({ ok: false, error: h.j.reason || h.j.detail || "Fonnte menolak pengiriman" });
    return res.status(200).json({ ok: true, n: L.length });
  } catch (e) {
    return res.status(502).json({ ok: false, error: "Tidak bisa menghubungi Fonnte" });
  }
};
