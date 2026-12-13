import crypto from 'node:crypto'
import { HttpError } from '../errors/HttpError.js'

const datePattern = /^\d{4}-\d{2}-\d{2}$/

function hashSessionKey(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function validateDate(value, label) {
  if (typeof value !== 'string' || !datePattern.test(value)) {
    throw new HttpError(400, `${label} harus menggunakan format YYYY-MM-DD.`)
  }
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, `${label} tidak valid.`)
  }
  return value
}

function mapTransaction(row) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    type: row.type,
    amount: Number(row.amount),
    originalAmount: Number(row.original_amount),
    currency: row.currency,
    exchangeRate: Number(row.exchange_rate),
    date: String(row.date).slice(0, 10),
  }
}

function validateCreateFields(input) {
  const title = String(input.title || '').trim()
  if (!title || title.length > 60) {
    throw new HttpError(400, 'Nama transaksi wajib diisi (maksimal 60 karakter).')
  }

  const category = String(input.category || '').trim()
  if (!category || category.length > 40) {
    throw new HttpError(400, 'Kategori wajib diisi (maksimal 40 karakter).')
  }

  if (!['income', 'expense'].includes(input.type)) {
    throw new HttpError(400, 'Jenis transaksi tidak valid.')
  }

  const amount = Number(input.amount)
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new HttpError(400, 'Nominal transaksi harus bilangan bulat positif.')
  }

  const originalAmount = Number(input.originalAmount)
  if (!Number.isFinite(originalAmount) || originalAmount <= 0) {
    throw new HttpError(400, 'Nominal asal transaksi tidak valid.')
  }

  const currency = String(input.currency || '').trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new HttpError(400, 'Kode mata uang tidak valid.')
  }

  const exchangeRate = Number(input.exchangeRate)
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
    throw new HttpError(400, 'Kurs mata uang tidak valid.')
  }

  const date = validateDate(input.date, 'Tanggal transaksi')

  return { title, category, type: input.type, amount, originalAmount, currency, exchangeRate, date }
}

export class SupabaseRpcClient {
  constructor(url, apiKey) {
    this.baseUrl = url.replace(/\/+$/, '')
    this.apiKey = apiKey
  }

  async rpc(fnName, params = {}) {
    let response
    try {
      response = await fetch(`${this.baseUrl}/rest/v1/rpc/${fnName}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: this.apiKey,
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (error) {
      console.error(`[SupabaseRpc] Gagal menghubungi Supabase (${fnName}):`, error?.message || error)
      throw new HttpError(502, 'Gagal terhubung ke database Supabase. Silakan coba lagi.')
    }

    if (response.status === 204) {
      return null
    }

    const text = await response.text()
    let payload = null
    if (text) {
      try {
        payload = JSON.parse(text)
      } catch {
        payload = { message: text }
      }
    }

    if (!response.ok) {
      const code = payload?.code || ''
      const message = payload?.message || 'Permintaan ke Supabase gagal.'
      if (code === '28000') throw new HttpError(401, message)
      if (code === '23505') throw new HttpError(409, message)
      if (code === '22023' || code === '23514') throw new HttpError(400, message)
      throw new HttpError(502, message)
    }

    return payload
  }
}

export class SupabaseAuthService {
  constructor(rpcClient) {
    this.rpcClient = rpcClient
  }

  async register(usernameInput, passwordInput) {
    const username = String(usernameInput || '').trim()
    const password = String(passwordInput || '')
    const rows = await this.rpcClient.rpc('app_register', {
      p_username: username,
      p_password: password,
    })
    const account = Array.isArray(rows) ? rows[0] : rows
    if (!account?.session_token) {
      throw new HttpError(500, 'Pendaftaran akun gagal diproses oleh Supabase.')
    }
    return { token: account.session_token, username: account.username }
  }

  async login(usernameInput, passwordInput) {
    const username = String(usernameInput || '').trim()
    const password = String(passwordInput || '')
    const rows = await this.rpcClient.rpc('app_login', {
      p_username: username,
      p_password: password,
    })
    const account = Array.isArray(rows) ? rows[0] : rows
    if (!account?.session_token) {
      throw new HttpError(401, 'Username atau kata sandi tidak valid.')
    }
    return { token: account.session_token, username: account.username }
  }

  async authenticate(token) {
    if (!token) {
      throw new HttpError(401, 'Sesi login tidak valid.')
    }
    // Memvalidasi token sesi langsung melalui fungsi security definer di Supabase.
    await this.rpcClient.rpc('app_get_transactions', {
      p_session_token: token,
    })
    return hashSessionKey(token)
  }

  async logout(token) {
    if (!token) return
    await this.rpcClient.rpc('app_logout', {
      p_session_token: token,
    })
  }
}

export class SupabaseTransactionService {
  constructor(rpcClient) {
    this.rpcClient = rpcClient
  }

  async list(_userId, _query, token) {
    const rows = await this.rpcClient.rpc('app_get_transactions', {
      p_session_token: token,
    })
    const transactions = Array.isArray(rows) ? rows.map(mapTransaction) : []
    return { transactions, count: transactions.length }
  }

  async create(_userId, input, token) {
    const fields = validateCreateFields(input)
    const rows = await this.rpcClient.rpc('app_create_transaction', {
      p_session_token: token,
      p_title: fields.title,
      p_category: fields.category,
      p_type: fields.type,
      p_amount: fields.amount,
      p_original_amount: fields.originalAmount,
      p_currency: fields.currency,
      p_exchange_rate: fields.exchangeRate,
      p_date: fields.date,
    })
    const row = Array.isArray(rows) ? rows[0] : rows
    if (!row) {
      throw new HttpError(502, 'Transaksi tidak dikembalikan oleh Supabase.')
    }
    return mapTransaction(row)
  }

  async update() {
    throw new HttpError(
      501,
      'Fitur ubah transaksi membutuhkan koneksi PostgreSQL langsung (DATABASE_URL) pada mode Prisma.',
    )
  }

  async delete() {
    throw new HttpError(
      501,
      'Fitur hapus transaksi membutuhkan koneksi PostgreSQL langsung (DATABASE_URL) pada mode Prisma.',
    )
  }
}
