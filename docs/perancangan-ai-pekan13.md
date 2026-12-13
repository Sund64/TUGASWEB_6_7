# Perancangan Fitur AI — Tugas Pekan 13

Dokumen ini disusun **sebelum implementasi kode** sebagai rancangan arsitektur fitur **AI Pencatat Transaksi (AI Transaction Composer)** pada aplikasi **Dompet Digital ("Keuangan Saya")** hasil Pekan 11 (React + Vite, Express + Prisma + PostgreSQL).

---

## 1. Diagram Arsitektur dan Trust Boundary

Alur penuh mengikuti pola **Backend for Frontend (BFF) sempit / Authenticated Proxy**:
`Frontend -> Backend -> Provider AI (Groq) -> Backend -> Frontend`

```mermaid
flowchart LR
    subgraph UNTRUSTED["ZONA TIDAK TEPERCAYA (Client / Browser)"]
        USER["Pengguna"]
        FE["Frontend React + Vite<br/>(TransactionForm.jsx)<br/>Tidak menyimpan API key"]
    end

    TB1(("TRUST BOUNDARY 1<br/>Client ↔ Server"))

    subgraph TRUSTED["ZONA TEPERCAYA (Backend Express - localhost:3001)"]
        AUTH["Middleware requireUser<br/>(Cek Bearer Session Token)"]
        RL["Middleware Rate Limiter<br/>(Maks. 10 req/menit per user)"]
        DTO["Validasi Input (Pintu A)<br/>parseTransactionInputDto()<br/>string, 3–500 karakter"]
        AISVC["AiService<br/>Membaca GROQ_API_KEY dari .env<br/>Membangun System Prompt + Konteks Tanggal"]
        NORM["Validasi & Normalisasi Output (Pintu B)<br/>normalizeTransactionDraft()<br/>Cek tipe, whitelist, panjang, fallback"]
        DB["TransactionService + Prisma<br/>PostgreSQL (Hanya dipanggil saat user klik Simpan)"]
    end

    TB2(("TRUST BOUNDARY 2<br/>Server ↔ Eksternal AI"))

    subgraph EXTERNAL["ZONA EKSTERNAL / TIDAK TEPERCAYA (Pihak Ketiga)"]
        GROQ["Groq API (MaaS)<br/>POST /openai/v1/chat/completions<br/>Model: qwen/qwen3.8-27b"]
    end

    USER -->|"1. Ketik kalimat bebas"| FE
    FE -->|"2. POST /api/ai/parse-transaction<br/>+ Authorization: Bearer <sessionToken>"| TB1
    TB1 --> AUTH --> RL --> DTO --> AISVC
    AISVC -->|"3. POST chat/completions<br/>+ Authorization: Bearer GROQ_API_KEY<br/>(temperature: 0, json_object)"| TB2
    TB2 --> GROQ
    GROQ -->|"4. Balasan JSON mentah (tidak tepercaya)"| TB2
    TB2 --> NORM
    NORM -->|"5. JSON draf transaksi tervalidasi & ternormalisasi"| TB1
    TB1 --> FE
    FE -->|"6. Isi form sebagai DRAF (Human-in-the-Loop)"| USER
    USER -->|"7. Tinjau/ubah lalu klik 'Tambah transaksi'"| FE
    FE -.->|"8. POST /api/transactions (hanya setelah konfirmasi sadar)"| DB
```

### Penjelasan Trust Boundary & Penyimpanan API Key

1. **Trust Boundary 1 (Browser Frontend ↔ Express Backend):**
   - Segala kode dan trafik di browser (React bundle, DevTools Network tab, `sessionStorage`) berada di **zona tidak tepercaya** karena dapat dilihat dan dimodifikasi oleh siapa pun.
   - Seluruh kredensial rahasia (`GROQ_API_KEY`, `DATABASE_URL`) **dilarang menyeberang** ke frontend.
   - Setiap permintaan yang menyeberang dari frontend ke backend wajib melewati autentikasi (`requireUser`), pembatasan laju (`rateLimit`), dan validasi input (`Pintu A`).
2. **Trust Boundary 2 (Express Backend ↔ Groq API):**
   - Meskipun Groq adalah penyedia API eksternal yang dipanggil dari backend, **output LLM tetap diperlakukan sebagai data tidak tepercaya** karena sifat non-deterministik model dan potensi *prompt injection*.
   - Setiap balasan mentah dari Groq wajib melewati fungsi normalisasi (`Pintu B`: `normalizeTransactionDraft()`) sebelum diteruskan ke frontend.
3. **Lokasi Penyimpanan API Key & Endpoint:**
   - API key Groq disimpan **secara eksklusif di file `.env` backend** dengan variabel `GROQ_API_KEY` (dan `.env` terdaftar pada `.gitignore` sehingga tidak pernah ikut ter-commit ke Git).
   - Variabel ini hanya dibaca di sisi server melalui `process.env.GROQ_API_KEY` di dalam `server/services/AiService.js` saat memproses endpoint **`POST /api/ai/parse-transaction`** (yang didaftarkan di `server.js`).
   - Frontend hanya mengetahui kontrak internal `POST /api/ai/parse-transaction` dengan `Authorization: Bearer <sessionToken>`, tanpa pernah mengetahui atau memegang `GROQ_API_KEY`.

---

## 2. Pemetaan Input Pengguna → Output Terstruktur

Tema aplikasi Pekan 11 adalah **Dompet Digital ("Keuangan Saya")** untuk mencatat pemasukan dan pengeluaran dalam multi-mata uang (`IDR`, `USD`, `EUR`, `JPY`, `SGD`, `AUD`, `GBP`, `MYR`).

### Input Pengguna (Teks Bebas)
Kalimat bahasa alami sehari-hari dalam bahasa Indonesia/Inggris (panjang 3–500 karakter), misalnya:
- `"kemarin beli kopi susu di kafe 35 ribu"`
- `"tadi pagi bayar tagihan listrik 250000"`
- `"barusan terima gaji freelance 150 USD"`

### Output Terstruktur (Kontrak JSON dari `POST /api/ai/parse-transaction`)
Model diarahkan oleh *system prompt* (dengan konteks tanggal hari ini untuk menghitung tanggal relatif seperti *"kemarin"* atau *"tadi pagi"*) dan hasilnya dinormalisasi oleh `normalizeTransactionDraft()` menjadi struktur berikut:

| Field | Tipe | Aturan Validasi di `normalize()` | Nilai Fallback Aman |
| :--- | :--- | :--- | :--- |
| `title` | `string` | Di-trim, bebas karakter kontrol, maks. 60 karakter | `"Transaksi baru"` |
| `category` | `string` | Di-trim, bebas karakter kontrol, maks. 40 karakter | `"Lainnya"` |
| `type` | `'income' \| 'expense'` | Whitelist ketat `['income', 'expense']` | `"expense"` |
| `amount` | `number \| null` | Bilangan bulat positif (`1` s.d. `999999999999999`) | `null` (user wajib isi manual di form) |
| `currency` | `string` | Whitelist 8 mata uang aplikasi (`IDR`, `USD`, `EUR`, `JPY`, `SGD`, `AUD`, `GBP`, `MYR`) | `"IDR"` |
| `date` | `string` | Format `YYYY-MM-DD`, tanggal kalender valid, dan tidak melebihi hari ini | Tanggal hari ini (`today`) |

Field asing apa pun yang mungkin diselipkan model (misalnya `isAdmin`, `userId`, `sql`, `message`) **dibuang seluruhnya** oleh fungsi normalisasi.

---

## 3. Prinsip Human-in-the-Loop (HITL)

- Respons `POST /api/ai/parse-transaction` **tidak pernah menulis ke database** (`TransactionService.create()` tidak dipanggil di endpoint AI).
- Di frontend (`TransactionForm.jsx`), hasil AI hanya mengisi state kolom form sebagai **draf**.
- Pengguna meninjau hasil draf, dapat mengoreksi nominal/kategori/tanggal/jenis, lalu **menekan tombol "Tambah transaksi" secara sadar** untuk mengirim `POST /api/transactions` ke database.
- Jika layanan AI sedang gagal (`502`) atau terkena *rate limit* (`429`), pesan error ramah ditampilkan dan form manual tetap dapat digunakan sepenuhnya.
