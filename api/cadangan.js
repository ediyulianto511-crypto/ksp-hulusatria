// Cadangan data otomatis (18 Des 2026).
// Setiap malam Vercel Cron memanggil fungsi ini: semua isi tabel "docs" dan "profiles" disalin
// ke Supabase Storage (bucket pribadi "cadangan"), terpisah dari data aplikasi.
// Foto KTP dan dokumen (koleksi ktp, doc) besar dan jarang berubah, jadi dicadangkan terpisah seminggu sekali (malam Minggu).
// Disimpan: 30 cadangan harian terakhir + cadangan tanggal 1 tiap bulan selama 12 bulan + 20 cadangan manual + 4 cadangan foto.
// Kunci rahasia Supabase dipasang di Vercel > Settings > Environment Variables > SUPABASE_SECRET_KEY.
const zlib = require("zlib");
const SUPABASE_URL = "https://tmepqhwuplutbnzlyihp.supabase.co";
const SUPABASE_KEY = "sb_publishable_XaXeoIxoBGts7Gzjq_OA0Q_ap64Lzs3";
const BUCKET = "cadangan";
const KETUA = "Ketua (owner)";
const FOTO = ["ktp", "doc"];

const kunci = () => process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const hdr = (k, x) => Object.assign({ apikey: k, Authorization: "Bearer " + k }, x || {});
const z2 = (n) => String(n).padStart(2, "0");
// Waktu Indonesia Barat (UTC+7) untuk nama file.
const wib = () => { const d = new Date(Date.now() + 7 * 3600e3); return { tg: d.toISOString().slice(0, 10), jm: z2(d.getUTCHours()) + z2(d.getUTCMinutes()) }; };

async function sbJson(r, what) {
  const t = await r.text();
  let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
  if (!r.ok) throw new Error(what + ": " + ((j && (j.message || j.error)) || t || r.status));
  return j;
}

async function bacaSemua(k, tabel, saring) {
  const L = [];
  for (let off = 0; off < 2000000; off += 1000) {
    const ord = tabel == "docs" ? "col.asc,id.asc" : "user_id.asc";
    const r = await fetch(SUPABASE_URL + "/rest/v1/" + tabel + "?select=*" + (saring || "") + "&order=" + ord + "&limit=1000&offset=" + off, { headers: hdr(k) });
    const j = await sbJson(r, "Gagal membaca " + tabel);
    L.push(...j);
    if (j.length < 1000) break;
  }
  return L;
}

async function siapkanBucket(k) {
  const r = await fetch(SUPABASE_URL + "/storage/v1/bucket", { method: "POST", headers: hdr(k, { "Content-Type": "application/json" }), body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }) });
  if (r.ok) return;
  const t = await r.text();
  if (!/exist|duplicate|409/i.test(t + r.status)) throw new Error("Gagal menyiapkan tempat cadangan: " + t);
}

async function daftar(k) {
  const out = [];
  for (const pre of ["harian", "manual", "foto"]) {
    const r = await fetch(SUPABASE_URL + "/storage/v1/object/list/" + BUCKET, { method: "POST", headers: hdr(k, { "Content-Type": "application/json" }), body: JSON.stringify({ prefix: pre, limit: 1000, offset: 0, sortBy: { column: "name", order: "desc" } }) });
    const j = await sbJson(r, "Gagal membaca daftar cadangan");
    (j || []).filter((f) => f && f.id && /\.json\.gz$/.test(f.name)).forEach((f) => out.push({ nama: pre + "/" + f.name, jenis: pre, ukuran: (f.metadata && f.metadata.size) || 0, at: f.created_at || f.updated_at || "" }));
  }
  return out.sort((a, b) => (a.nama.split("/")[1] < b.nama.split("/")[1] ? 1 : -1));
}

async function rapikan(k) {
  const L = await daftar(k), hapus = [];
  const H = L.filter((f) => f.jenis == "harian").map((f) => f.nama).sort().reverse();
  const bulan = {};
  H.forEach((n, i) => {
    const tg = n.slice(7, 17);
    if (i < 30) return;
    if (tg.slice(8) == "01" && Object.keys(bulan).length < 12 && !bulan[tg.slice(0, 7)]) { bulan[tg.slice(0, 7)] = 1; return; }
    hapus.push(n);
  });
  L.filter((f) => f.jenis == "manual").map((f) => f.nama).sort().reverse().slice(20).forEach((n) => hapus.push(n));
  L.filter((f) => f.jenis == "foto").map((f) => f.nama).sort().reverse().slice(4).forEach((n) => hapus.push(n));
  if (hapus.length) await fetch(SUPABASE_URL + "/storage/v1/object/" + BUCKET, { method: "DELETE", headers: hdr(k, { "Content-Type": "application/json" }), body: JSON.stringify({ prefixes: hapus }) });
  return hapus.length;
}

async function buat(k, jenis, ket, oleh) {
  await siapkanBucket(k);
  const foto = jenis == "foto";
  const docs = await bacaSemua(k, "docs", "&col=" + (foto ? "in" : "not.in") + ".(" + FOTO.join(",") + ")");
  let profiles = [];
  if (!foto) { try { profiles = await bacaSemua(k, "profiles"); } catch (e) {} }
  if (!docs.length && !foto) throw new Error("Data kosong, cadangan tidak dibuat supaya cadangan lama tidak tertimpa");
  const w = wib();
  // kol: koleksi yang tercakup cadangan ini. Saat dipulihkan, hanya koleksi ini yang diganti.
  const kol = foto ? FOTO : [...new Set(docs.map((d) => d.col))];
  const isi = { app: "ksp-hulusatria", versi: 1, dibuat: new Date().toISOString(), jenis, ket: ket || "", oleh: oleh || "Otomatis", jumlah: docs.length, kol, foto, docs, profiles };
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(isi)));
  const nama = jenis == "harian" || (foto && !ket) ? jenis + "/" + w.tg + ".json.gz" : jenis + "/" + w.tg + "_" + w.jm + (ket ? "_" + String(ket).replace(/[^a-z0-9]+/gi, "-").slice(0, 30) : "") + ".json.gz";
  const r = await fetch(SUPABASE_URL + "/storage/v1/object/" + BUCKET + "/" + nama, { method: "POST", headers: hdr(k, { "Content-Type": "application/gzip", "x-upsert": "true" }), body: gz });
  await sbJson(r, "Gagal menyimpan cadangan");
  let dihapus = 0;
  try { dihapus = await rapikan(k); } catch (e) {}
  return { nama, jumlah: docs.length, ukuran: gz.length, dihapus };
}

// Hanya Ketua (owner) yang sudah login boleh melihat, membuat, atau mengambil cadangan.
async function cekKetua(k, auth) {
  const r = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: SUPABASE_KEY, Authorization: auth } });
  if (!r.ok) return { err: 401, msg: "Sesi login tidak valid, silakan login ulang" };
  const u = await r.json().catch(() => ({}));
  const p = await fetch(SUPABASE_URL + "/rest/v1/profiles?select=nama,jabatan&user_id=eq." + encodeURIComponent(u.id || "-"), { headers: hdr(k) });
  const j = await sbJson(p, "Gagal membaca profil");
  const me = (j || [])[0];
  if (!me || me.jabatan != KETUA) return { err: 403, msg: "Cadangan data khusus Ketua (owner)" };
  return { nama: me.nama || "Ketua" };
}

module.exports = async (req, res) => {
  const asal = req.headers.origin || "";
  if (/^https:\/\/(ksp\.hulusatria36\.co\.id|ediyulianto511-crypto\.github\.io|[a-z0-9-]+\.vercel\.app)$/.test(asal)) {
    res.setHeader("Access-Control-Allow-Origin", asal);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  const k = kunci();
  try {
    // Panggilan terjadwal dari Vercel Cron (sekali sehari). Hanya membuat cadangan hari ini, tidak mengembalikan data.
    if (req.method === "GET") {
      const cron = /vercel-cron/i.test(req.headers["user-agent"] || "") || (process.env.CRON_SECRET && req.headers.authorization === "Bearer " + process.env.CRON_SECRET);
      if (!cron) return res.status(405).json({ ok: false, error: "Metode tidak didukung" });
      if (!k) return res.status(500).json({ ok: false, error: "SUPABASE_SECRET_KEY belum dipasang di Vercel" });
      const h = await buat(k, "harian", "", "Otomatis");
      // Sabtu malam (WIB): cadangan foto KTP & dokumen.
      let f = null;
      if (new Date(Date.now() + 7 * 3600e3).getUTCDay() == 6 || req.query && req.query.foto) { try { f = await buat(k, "foto", "", "Otomatis"); } catch (e) { f = { error: String(e.message || e) }; } }
      return res.status(200).json({ ok: true, nama: h.nama, jumlah: h.jumlah, foto: f });
    }
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Metode tidak didukung" });
    let b = req.body || {};
    if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
    if (!k) return res.status(200).json({ ok: false, kunci: false, error: "Cadangan otomatis belum aktif: kunci rahasia Supabase belum dipasang di Vercel" });
    const s = await cekKetua(k, req.headers.authorization || "");
    if (s.err) return res.status(s.err).json({ ok: false, error: s.msg });
    if (b.aksi == "daftar") {
      await siapkanBucket(k);
      return res.status(200).json({ ok: true, kunci: true, L: await daftar(k) });
    }
    if (b.aksi == "buat") {
      const h = await buat(k, b.foto ? "foto" : "manual", String(b.ket || "").slice(0, 40), s.nama);
      return res.status(200).json({ ok: true, nama: h.nama, jumlah: h.jumlah, ukuran: h.ukuran });
    }
    if (b.aksi == "ambil") {
      const nama = String(b.nama || "");
      if (!/^(harian|manual|foto)\/[A-Za-z0-9_.-]+\.json\.gz$/.test(nama)) return res.status(400).json({ ok: false, error: "Nama cadangan tidak dikenal" });
      const r = await fetch(SUPABASE_URL + "/storage/v1/object/sign/" + BUCKET + "/" + nama, { method: "POST", headers: hdr(k, { "Content-Type": "application/json" }), body: JSON.stringify({ expiresIn: 600 }) });
      const j = await sbJson(r, "Gagal membuka cadangan");
      const u = j && (j.signedURL || j.signedUrl);
      if (!u) throw new Error("Tautan cadangan tidak tersedia");
      return res.status(200).json({ ok: true, url: SUPABASE_URL + "/storage/v1" + (u.charAt(0) == "/" ? "" : "/") + u });
    }
    return res.status(400).json({ ok: false, error: "Permintaan tidak dikenal" });
  } catch (e) {
    return res.status(502).json({ ok: false, error: String((e && e.message) || e).slice(0, 300) });
  }
};
