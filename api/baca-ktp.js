// Baca data KTP dari foto memakai AI.
// Kunci disimpan di Vercel: Settings > Environment Variables.
// Urutan: GOOGLE_VISION_KEY (Google Cloud Vision, berbayar) dipakai lebih dulu bila ada;
// lalu ANTHROPIC_API_KEY (Claude); lalu GEMINI_API_KEY (Google, gratis).
const SUPABASE_URL = "https://tmepqhwuplutbnzlyihp.supabase.co";
const SUPABASE_KEY = "sb_publishable_XaXeoIxoBGts7Gzjq_OA0Q_ap64Lzs3";
const PERINTAH = "Baca foto KTP Indonesia ini. Jawab HANYA dengan satu objek JSON tanpa teks lain, dengan kunci: nama, nik (16 angka), tempat_lahir, tanggal_lahir (format YYYY-MM-DD), jenis_kelamin (Laki-laki atau Perempuan), alamat (jalan atau dusun saja, tanpa RT/RW), rt (angka), rw (angka), kecamatan, kelurahan_desa, kabupaten (tulis lengkap, misalnya Kabupaten Bogor atau Kota Bandung), agama (Islam, Kristen, Katolik, Hindu, Buddha, atau Konghucu), status_perkawinan (Belum kawin, Kawin, Cerai hidup, atau Cerai mati), pekerjaan, kewarganegaraan (WNI atau WNA). Jika sebuah isian tidak terbaca atau gambar bukan KTP, isi string kosong. Jangan menebak.";

// Setiap panggilan ke layanan luar diberi batas waktu, supaya fungsi selalu menjawab (JSON)
// sebelum batas 60 detik Vercel. Kalau Vercel yang memutus, aplikasi hanya melihat "gagal" tanpa alasan.
const batas = (ms) => AbortSignal.timeout(Math.max(1000, ms));

module.exports = async (req, res) => {
  try { return await utama(req, res); } catch (e) {
    return res.status(502).json({ ok: false, error: "Pembaca KTP error: " + String((e && e.message) || e).slice(0, 120) });
  }
};

async function utama(req, res) {
  const akhir = Date.now() + 50000;
  // Izinkan dipanggil dari alamat aplikasi lain (GitHub Pages / domain sendiri). Tetap wajib login.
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
  const bersih = (v) => String(v || "").trim().replace(/^["']|["']$/g, "");
  const key = bersih(process.env.ANTHROPIC_API_KEY), gkey = bersih(process.env.GEMINI_API_KEY), vkey = bersih(process.env.GOOGLE_VISION_KEY);
  if (!key && !gkey && !vkey) return res.status(500).json({ ok: false, error: "Kunci pembaca KTP (GOOGLE_VISION_KEY) belum dipasang di Vercel" });

  // Hanya pengguna yang sudah login di aplikasi yang boleh memakai.
  const auth = req.headers.authorization || "";
  const cek = await fetch(SUPABASE_URL + "/auth/v1/user", { headers: { apikey: SUPABASE_KEY, Authorization: auth }, signal: batas(8000) }).catch(() => null);
  if (!cek) return res.status(502).json({ ok: false, error: "Server login lambat, coba lagi" });
  if (!cek.ok) return res.status(401).json({ ok: false, error: "Sesi login tidak valid, silakan login ulang" });

  let b = req.body || {};
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  if (!b.image) return res.status(400).json({ ok: false, error: "Foto KTP tidak ada" });

  const mime = /^image\/(jpeg|png|webp|heic|heif)$/.test(b.mime) ? b.mime : "image/jpeg";
  if (vkey && !/hei[cf]/.test(mime)) {
    const v = await vision(vkey, String(b.image), akhir);
    if (v.data) return res.status(200).json({ ok: true, data: v.data });
    if (!key && !gkey) return res.status(v.status || 502).json({ ok: false, error: v.error });
  }
  if (!key || /hei[cf]/.test(mime)) {
    if (!gkey) return res.status(400).json({ ok: false, error: "Foto HEIC belum bisa dibaca, simpan ulang sebagai JPG" });
    return gemini(gkey, String(b.image), mime, res, akhir);
  }
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", signal: batas(Math.min(25000, akhir - Date.now() - 20000)),
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: process.env.KTP_MODEL || "claude-haiku-4-5",
        max_tokens: 800,
        messages: [{ role: "user", content: [
          { type: "image", source: { type: "base64", media_type: mime, data: String(b.image) } },
          { type: "text", text: PERINTAH }
        ] }]
      })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (gkey) return gemini(gkey, String(b.image), mime, res, akhir); // Claude gagal: pakai Gemini sebagai cadangan
      const m = (j.error && j.error.message) || ("HTTP " + r.status);
      const saldo = /credit|balance|billing/i.test(m);
      return res.status(502).json({ ok: false, error: saldo ? "Saldo layanan pembaca KTP habis, isi ulang di console.anthropic.com" : r.status == 401 ? "Kunci ANTHROPIC_API_KEY salah" : "Layanan pembaca KTP menolak: " + m });
    }
    return kirimData(res, (j.content || []).map((c) => c.text || "").join(""));
  } catch (e) {
    if (gkey) return gemini(gkey, String(b.image), mime, res, akhir);
    return res.status(502).json({ ok: false, error: "Tidak bisa menghubungi layanan pembaca KTP" });
  }
}

function ambilJson(teks) {
  const a = teks.indexOf("{"), z = teks.lastIndexOf("}");
  try { return JSON.parse(teks.slice(a, z + 1)); } catch (e) { return null; }
}

function kirimData(res, teks) {
  const data = ambilJson(teks);
  if (!data) return res.status(422).json({ ok: false, error: "KTP tidak terbaca, coba foto yang lebih jelas" });
  return res.status(200).json({ ok: true, data });
}

async function gemini(gkey, image, mime, res, akhir) {
  // Coba beberapa model berurutan. Tiap model punya kuota gratis sendiri di Google, jadi kalau satu
  // penuh (429), sibuk (503) atau sudah dipensiunkan (404), langsung pindah ke model berikutnya.
  akhir = akhir || Date.now() + 50000;
  // Tanya Google model apa saja yang tersedia untuk kunci ini (nama model sering berganti),
  // lalu gabungkan dengan daftar cadangan.
  const ada = await modelGemini(gkey);
  const daftar = [...new Set([process.env.KTP_GEMINI_MODEL, ...ada, "gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest", "gemini-2.5-flash-lite"].filter(Boolean))].slice(0, 6);
  let pesan = "", kuota = false, sibuk = false, tidakTerbaca = false;
  const catatan = [];
  for (const model of daftar) {
    if (akhir - Date.now() < 4000) { sibuk = true; break; } // jaga supaya tidak melewati batas waktu Vercel (60 detik)
    try {
      // Matikan mode "berpikir" supaya jawaban cepat; kalau model menolak opsi itu, ulangi tanpa opsi.
      const kirim = (cepat) => fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
        method: "POST", signal: batas(Math.min(20000, akhir - Date.now())),
        headers: { "x-goog-api-key": gkey, "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data: image } }, { text: PERINTAH }] }],
          generationConfig: Object.assign({ temperature: 0, responseMimeType: "application/json", maxOutputTokens: 1024 }, cepat ? { thinkingConfig: { thinkingBudget: 0 } } : {})
        })
      });
      let r = await kirim(true);
      let j = await r.json().catch(() => ({}));
      if (r.status == 400 && /thinking/i.test((j.error && j.error.message) || "")) {
        r = await kirim(false);
        j = await r.json().catch(() => ({}));
      }
      if ((r.status == 503 || r.status == 500) && akhir - Date.now() > 8000) {
        // Server Google sedang penuh: tunggu sebentar lalu coba sekali lagi di model yang sama.
        await new Promise((ok) => setTimeout(ok, 1500));
        r = await kirim(true);
        j = await r.json().catch(() => ({}));
      }
      if (r.ok) {
        const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
        const data = ambilJson(parts.map((p) => p.text || "").join(""));
        if (data) return res.status(200).json({ ok: true, data });
        tidakTerbaca = true; continue;
      }
      const m = (j.error && j.error.message) || ("HTTP " + r.status);
      if (/API key|API_KEY/i.test(m)) return res.status(502).json({ ok: false, error: "Kunci GEMINI_API_KEY ditolak Google (" + m.slice(0, 140) + ")" });
      if (r.status == 429) kuota = true;
      else if (r.status >= 500) sibuk = true;
      pesan = m;
      catatan.push(model.replace(/^gemini-/, "") + " " + r.status);
    } catch (e) {
      const habis = e && /Timeout|Abort/i.test(e.name || "");
      sibuk = true; pesan = habis ? "Google terlalu lama menjawab" : "Tidak bisa menghubungi layanan pembaca KTP";
      catatan.push(model.replace(/^gemini-/, "") + (habis ? " lambat" : " putus"));
    }
  }
  if (tidakTerbaca) return res.status(422).json({ ok: false, error: "KTP tidak terbaca, coba foto yang lebih jelas" });
  if (kuota) return res.status(502).json({ ok: false, error: "Batas gratis pembaca KTP hari ini sudah habis di semua model. Isi manual dulu, atau pasang kunci GOOGLE_VISION_KEY" });
  const rinci = catatan.length ? " [" + catatan.join(", ") + "]" : "";
  if (sibuk) return res.status(502).json({ ok: false, error: "Server pembaca KTP Google sedang sibuk, coba lagi 1 menit lagi" + rinci });
  return res.status(502).json({ ok: false, error: "Model pembaca KTP tidak tersedia: " + pesan.slice(0, 160) + rinci });
}

// Daftar model "flash" yang bisa dipakai kunci ini, terbaru dulu; model biasa sebelum "lite".
async function modelGemini(gkey) {
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", { headers: { "x-goog-api-key": gkey }, signal: batas(5000) });
    if (!r.ok) return [];
    const j = await r.json();
    const nama = (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => String(m.name || "").replace(/^models\//, ""))
      .filter((n) => /^gemini-[0-9.]+-flash(-lite)?$/.test(n));
    const versi = (n) => parseFloat(n.split("-")[1]) || 0;
    return nama.sort((a, b) => (/lite/.test(a) - /lite/.test(b)) || versi(b) - versi(a)).slice(0, 4);
  } catch (e) { return []; }
}

// ---------- Google Cloud Vision: baca teks lalu urai isian KTP ----------
async function vision(vkey, image, akhir) {
  let j = {}, r;
  try {
    r = await fetch("https://vision.googleapis.com/v1/images:annotate?key=" + encodeURIComponent(vkey), {
      method: "POST", signal: batas(Math.min(15000, (akhir || Date.now() + 50000) - Date.now() - 25000)),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requests: [{ image: { content: image }, features: [{ type: "DOCUMENT_TEXT_DETECTION" }], imageContext: { languageHints: ["id"] } }] })
    });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    return { status: 502, error: "Tidak bisa menghubungi Google Cloud Vision" };
  }
  const resp = (j.responses || [])[0] || {};
  const err = j.error || resp.error;
  if (!r.ok || err) {
    const m = (err && err.message) || ("HTTP " + r.status);
    if (/billing/i.test(m)) return { status: 502, error: "Penagihan Google Cloud belum aktif untuk proyek kunci ini" };
    if (/not been used|disabled/i.test(m)) return { status: 502, error: "Cloud Vision API belum diaktifkan (Enable) di proyek Google Cloud" };
    if (/API key|API_KEY|blocked|PERMISSION/i.test(m)) return { status: 502, error: "Kunci GOOGLE_VISION_KEY ditolak Google (" + m.slice(0, 140) + ")" };
    return { status: 502, error: "Google Cloud Vision menolak: " + m.slice(0, 160) };
  }
  const baris = barisKtp(resp);
  const data = uraiKtp(baris);
  if (!data.nik && !data.nama) return { status: 422, error: "KTP tidak terbaca, coba foto yang lebih jelas dan lurus" };
  return { data };
}

// Susun kata-kata hasil Vision menjadi baris, memakai posisi tiap kata (foto miring/terbalik ikut diluruskan).
function barisKtp(resp) {
  const kata = [];
  const pages = ((resp.fullTextAnnotation || {}).pages) || [];
  pages.forEach((pg) => (pg.blocks || []).forEach((bl) => (bl.paragraphs || []).forEach((pa) => (pa.words || []).forEach((w) => {
    const t = (w.symbols || []).map((s) => s.text).join("");
    const v = ((w.boundingBox || {}).vertices || []).map((p) => ({ x: p.x || 0, y: p.y || 0 }));
    if (t && v.length == 4) kata.push({ t, v });
  }))));
  if (!kata.length) return String((resp.fullTextAnnotation || {}).text || "").split("\n");
  // Sudut kemiringan teks: median arah garis dasar kata-kata yang panjang.
  const sud = kata.filter((k) => k.t.length >= 3).map((k) => Math.atan2(k.v[1].y - k.v[0].y, k.v[1].x - k.v[0].x)).sort((a, b) => a - b);
  const a = sud.length ? -sud[Math.floor(sud.length / 2)] : 0, c = Math.cos(a), s = Math.sin(a);
  const rot = (p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c });
  kata.forEach((k) => {
    const p = k.v.map(rot), xs = p.map((q) => q.x), ys = p.map((q) => q.y);
    k.x0 = Math.min(...xs); k.x1 = Math.max(...xs); k.y = (Math.min(...ys) + Math.max(...ys)) / 2; k.h = Math.max(...ys) - Math.min(...ys);
  });
  // Buang area foto wajah dan tempat/tanggal terbit di sisi kanan kartu.
  const minX = Math.min(...kata.map((k) => k.x0)), maxX = Math.max(...kata.map((k) => k.x1));
  const batas = minX + (maxX - minX) * 0.74;
  const pakai = kata.filter((k) => k.x0 < batas).sort((p, q) => p.y - q.y);
  const hs = pakai.map((k) => k.h).sort((p, q) => p - q), hMed = hs[Math.floor(hs.length / 2)] || 10;
  const grup = [];
  pakai.forEach((k) => {
    const g = grup.find((g) => Math.abs(g.y - k.y) < hMed * 0.55);
    if (g) { g.k.push(k); g.y = (g.y * (g.k.length - 1) + k.y) / g.k.length; } else grup.push({ y: k.y, k: [k] });
  });
  return grup.sort((p, q) => p.y - q.y).map((g) => g.k.sort((p, q) => p.x0 - q.x0).map((k) => k.t).join(" ")
    .replace(/\s+([:,.\/])/g, "$1").replace(/([\/])\s+/g, "$1").replace(/:(?=\S)/g, ": "));
}

const LABEL = [
  ["nik", /^N[I1l]K\b/i],
  ["nama", /^Nam[ao]\b/i],
  ["ttl", /^(Tempat|Tmpt|Tgl\s*Lahir|Tempat\s*\/?\s*Tgl)/i],
  ["jk", /^(Jenis\s*Kel[a-z]*|Kelamin)/i],
  ["alamat", /^Alamat\b/i],
  ["rtrw", /^RT\s*\/?\s*RW\b/i],
  ["desa", /^(Kel\s*\/?\s*Desa|Kelurahan|Desa)\b/i],
  ["kec", /^Kecamatan\b/i],
  ["agama", /^Agama\b/i],
  ["status", /^(Status\s*Perkawinan|Status|Perkawinan)\b/i],
  ["kerja", /^Pekerjaan\b/i],
  ["wn", /^(Kewarganegaraan|Kewarga)/i],
  ["berlaku", /^Berlaku\b/i],
  ["gol", /^Gol/i]
];

function nilaiSetelah(line, re) {
  const i = line.indexOf(":");
  if (i >= 0 && i < 30) return line.slice(i + 1).trim();
  return line.replace(re, "").replace(/^[\s:.\-]+/, "").trim();
}
const judul = (t) => String(t || "").toLowerCase().replace(/(^|[\s\-\/(])([a-z])/g, (m, p, h) => p + h.toUpperCase());
const angka = (t) => String(t || "").replace(/[Oo]/g, "0").replace(/[Il|]/g, "1").replace(/[B]/g, "8").replace(/[S]/g, "5").replace(/[Z]/g, "2").replace(/[^0-9]/g, "");

function uraiKtp(baris) {
  const d = { nama: "", nik: "", tempat_lahir: "", tanggal_lahir: "", jenis_kelamin: "", alamat: "", rt: "", rw: "", kecamatan: "", kelurahan_desa: "", kabupaten: "", agama: "", status_perkawinan: "", pekerjaan: "", kewarganegaraan: "" };
  const v = {};
  let terakhir = null;
  baris.map((b) => String(b).trim()).filter(Boolean).forEach((line) => {
    if (/^(KABUPATEN|KOTA|KAB\.)\s+/i.test(line) && !d.kabupaten) {
      d.kabupaten = judul(line.replace(/^KAB\.\s*/i, "KABUPATEN ").replace(/[^A-Za-z\s.\-]/g, "").trim());
      terakhir = null; return;
    }
    if (/^PROVINSI\b/i.test(line)) { terakhir = null; return; }
    const lb = LABEL.find(([, re]) => re.test(line));
    if (lb) {
      if (!(lb[0] in v)) v[lb[0]] = nilaiSetelah(line, lb[1]);
      terakhir = lb[0];
    } else if (terakhir == "alamat" || terakhir == "nama") {
      // Nama/alamat panjang bisa turun ke baris berikutnya.
      if (/^[A-Z0-9 .,'\-\/]+$/.test(line) && line.length < 40) v[terakhir] += " " + line;
      terakhir = null;
    } else if (!v.nik && /[0-9OIl]{14,}/.test(line.replace(/\s/g, ""))) {
      v.nik = line;
    }
  });
  const nik = angka(v.nik || "");
  if (nik.length >= 16) d.nik = nik.slice(0, 16);
  d.nama = (v.nama || "").replace(/[^A-Za-z .,'\-]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
  if (v.ttl) {
    const m = v.ttl.match(/([0-9OIl]{1,2})\s*[-.\/ ]\s*([0-9OIl]{1,2})\s*[-.\/ ]\s*([0-9OIl]{4})/);
    if (m) {
      const dd = angka(m[1]).padStart(2, "0"), mm = angka(m[2]).padStart(2, "0"), yy = angka(m[3]);
      if (+dd >= 1 && +dd <= 31 && +mm >= 1 && +mm <= 12) d.tanggal_lahir = yy + "-" + mm + "-" + dd;
    }
    d.tempat_lahir = v.ttl.split(/,|\s[0-9OIl]{1,2}\s*[-.\/]/)[0].replace(/[^A-Za-z .\-]/g, "").trim().toUpperCase();
  }
  const jk = (v.jk || "") + " " + baris.join(" ");
  if (/PEREMPUAN/i.test(v.jk || "")) d.jenis_kelamin = "Perempuan";
  else if (/LAKI/i.test(v.jk || "")) d.jenis_kelamin = "Laki-laki";
  else if (/PEREMPUAN/i.test(jk)) d.jenis_kelamin = "Perempuan";
  else if (/LAKI\s*-?\s*LAKI/i.test(jk)) d.jenis_kelamin = "Laki-laki";
  d.alamat = (v.alamat || "").replace(/\bRT\s*\/?\s*RW.*$/i, "").replace(/\s+/g, " ").trim().toUpperCase();
  if (v.rtrw) {
    const m = v.rtrw.match(/([0-9OIl]{1,3})\s*[\/\\|]?\s*([0-9OIl]{1,3})/);
    if (m) { d.rt = angka(m[1]).padStart(3, "0"); d.rw = angka(m[2]).padStart(3, "0"); }
  }
  d.kelurahan_desa = judul((v.desa || "").replace(/[^A-Za-z .\-]/g, "").trim());
  d.kecamatan = judul((v.kec || "").replace(/[^A-Za-z .\-]/g, "").trim());
  const ag = (v.agama || "").toUpperCase();
  d.agama = /ISLAM/.test(ag) ? "Islam" : /KRISTEN|PROTESTAN/.test(ag) ? "Kristen" : /KATH?OLIK/.test(ag) ? "Katolik" : /HINDU/.test(ag) ? "Hindu" : /BUD+HA/.test(ag) ? "Buddha" : /K[HO]?ONG/.test(ag) ? "Konghucu" : "";
  const st = (v.status || "").toUpperCase();
  d.status_perkawinan = /BELUM/.test(st) ? "Belum kawin" : /CERAI\s*HIDUP/.test(st) ? "Cerai hidup" : /CERAI\s*MATI/.test(st) ? "Cerai mati" : /KAWIN/.test(st) ? "Kawin" : "";
  d.pekerjaan = (v.kerja || "").replace(/[^A-Za-z .\/\-]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
  const wn = (v.wn || "").toUpperCase();
  d.kewarganegaraan = /WNA/.test(wn) ? "WNA" : /WN[I1l]|INDONESIA/.test(wn) || d.nik ? "WNI" : "";
  return d;
}

module.exports._uraiKtp = uraiKtp;
module.exports._barisKtp = barisKtp;
module.exports.config = { api: { bodyParser: { sizeLimit: "4mb" } } };
