import { useEffect, useState } from 'react'
import { parseTransactionWithAi } from '../api/ai.js'

const API_URL = 'https://open.er-api.com/v6/latest/IDR'
const currencies = ['IDR', 'USD', 'EUR', 'JPY', 'SGD', 'AUD', 'GBP', 'MYR']
const amountFormatter = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 0,
})
const rateFormatter = new Intl.NumberFormat('id-ID', {
  maximumSignificantDigits: 5,
})
const futureDateError = 'Tanggal transaksi tidak boleh melebihi hari ini.'

function getToday() {
  const today = new Date()
  const localDate = new Date(today.getTime() - today.getTimezoneOffset() * 60000)
  return localDate.toISOString().slice(0, 10)
}

const fieldLabels = {
  title: 'Nama transaksi',
  category: 'Kategori',
  type: 'Jenis',
  amount: 'Nominal',
  currency: 'Mata uang',
  date: 'Tanggal',
}

function TransactionForm({ onAddTransaction, sessionToken = '', disabled = false }) {
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState('')
  const [type, setType] = useState('expense')
  const [currency, setCurrency] = useState('IDR')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(getToday)
  const [error, setError] = useState('')
  const [rates, setRates] = useState([])
  const [rateStatus, setRateStatus] = useState('loading')
  const [rateError, setRateError] = useState('')
  const [retryCount, setRetryCount] = useState(0)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [aiInput, setAiInput] = useState('')
  const [aiStatus, setAiStatus] = useState('idle')
  const [aiFeedback, setAiFeedback] = useState('')
  const [aiFallbackFields, setAiFallbackFields] = useState([])
  const today = getToday()

  useEffect(() => {
    const controller = new AbortController()

    async function fetchRates() {
      setRateStatus('loading')
      setRateError('')

      try {
        await new Promise((resolve) => setTimeout(resolve, 2500))
        const response = await fetch(API_URL, { signal: controller.signal })
        if (!response.ok) {
          throw new Error(`Server mengembalikan status ${response.status}.`)
        }

        const data = await response.json()
        if (data.result !== 'success' || !data.rates) {
          throw new Error('Data kurs mata uang tidak tersedia.')
        }

        const availableRates = currencies.map((code) => ({
          code,
          rate: code === 'IDR' ? 1 : data.rates[code],
        }))
        if (availableRates.some(({ rate }) => !Number.isFinite(rate) || rate <= 0)) {
          throw new Error('Format data kurs mata uang tidak valid.')
        }

        setRates(availableRates)
        setRateStatus('success')
      } catch (fetchError) {
        if (fetchError.name === 'AbortError') {
          return
        }

        setRateError(
          `Kurs mata uang gagal dimuat. Transaksi IDR tetap bisa ditambahkan. (${fetchError.message})`,
        )
        setRateStatus('error')
      }
    }

    fetchRates()
    return () => controller.abort()
  }, [retryCount])

  function handleAmountChange(event) {
    const input = event.currentTarget
    const caretPosition = input.selectionStart ?? input.value.length
    const digitsBeforeCaret = input.value
      .slice(0, caretPosition)
      .replace(/\D/g, '').length
    const nextAmount = input.value.replace(/\D/g, '').slice(0, 15)

    setAmount(nextAmount)

    requestAnimationFrame(() => {
      let nextCaretPosition = 0
      let digitsFound = 0

      while (nextCaretPosition < input.value.length && digitsFound < digitsBeforeCaret) {
        if (/\d/.test(input.value[nextCaretPosition])) {
          digitsFound += 1
        }
        nextCaretPosition += 1
      }

      input.setSelectionRange(nextCaretPosition, nextCaretPosition)
    })
  }

  async function handleGenerateAiDraft() {
    const trimmed = aiInput.trim()
    if (trimmed.length < 3) {
      setAiStatus('error')
      setAiFeedback('Masukkan minimal 3 karakter kalimat transaksi terlebih dahulu.')
      setAiFallbackFields([])
      return
    }

    setAiStatus('loading')
    setAiFeedback('')
    setAiFallbackFields([])
    setError('')

    try {
      const result = await parseTransactionWithAi(sessionToken, trimmed)
      const draft = result?.draft || {}
      const fallbacks = Array.isArray(result?.meta?.fallbackFields)
        ? result.meta.fallbackFields
        : []

      // Human-in-the-loop: hasil AI HANYA mengisi kolom form sebagai draf,
      // tidak pernah langsung disimpan ke database tanpa konfirmasi sadar pengguna.
      setTitle(draft.title ?? '')
      setCategory(draft.category ?? '')
      setType(draft.type === 'income' ? 'income' : 'expense')
      setCurrency(currencies.includes(draft.currency) ? draft.currency : 'IDR')
      setAmount(
        typeof draft.amount === 'number' && Number.isFinite(draft.amount) && draft.amount > 0
          ? String(Math.round(draft.amount)).slice(0, 15)
          : '',
      )
      setDate(draft.date && draft.date <= today ? draft.date : today)

      setAiFallbackFields(fallbacks)
      setAiStatus('success')
      setAiFeedback(
        'Draf diisi oleh AI. Periksa kembali seluruh kolom (ubah bila perlu), lalu klik "Tambah transaksi" untuk menyimpan ke database.',
      )
    } catch (aiError) {
      setAiStatus('error')
      setAiFeedback(
        aiError.message || 'Layanan AI sedang bermasalah. Silakan isi form transaksi secara manual.',
      )
      setAiFallbackFields([])
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()

    if (date > today) {
      setError(futureDateError)
      return
    }

    const enteredAmount = Number(amount)
    const rate = currency === 'IDR'
      ? 1
      : rates.find((item) => item.code === currency)?.rate
    if (
      !title.trim() ||
      !category.trim() ||
      !Number.isFinite(enteredAmount) ||
      enteredAmount <= 0
    ) {
      setError('Isi semua data dengan benar dan gunakan nominal lebih dari 0.')
      return
    }

    if (!Number.isFinite(rate) || rate <= 0) {
      setError('Kurs untuk mata uang ini belum tersedia. Muat ulang kurs terlebih dahulu.')
      return
    }

    const amountInIdr = Math.round(enteredAmount / rate)
    setIsSubmitting(true)
    setError('')

    try {
      await onAddTransaction({
        title: title.trim(),
        category: category.trim(),
        type,
        amount: amountInIdr,
        originalAmount: enteredAmount,
        currency,
        exchangeRate: rate,
        date,
      })

      setTitle('')
      setCategory('')
      setType('expense')
      setCurrency('IDR')
      setAmount('')
      setDate(getToday())
      setAiInput('')
      setAiStatus('idle')
      setAiFeedback('')
      setAiFallbackFields([])
    } catch (submitError) {
      setError(`Transaksi gagal disimpan. ${submitError.message || 'Silakan coba lagi.'}`)
    } finally {
      setIsSubmitting(false)
    }
  }

  const isForeignCurrency = currency !== 'IDR'

  return (
    <section className="panel form-panel" aria-labelledby="form-title">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">TRANSAKSI BARU</p>
          <h2 id="form-title">Tambah transaksi</h2>
        </div>
        <span className="panel-heading__icon" aria-hidden="true">
          +
        </span>
      </div>

      <div className="ai-composer" aria-labelledby="ai-composer-title">
        <div className="ai-composer__header">
          <div>
            <p className="eyebrow">ASISTEN AI (DRAF)</p>
            <h3 id="ai-composer-title">Isi form dari kalimat bebas</h3>
          </div>
          <span className="ai-composer__badge">Human-in-the-Loop</span>
        </div>

        <label className="form-field">
          <span>Deskripsi transaksi bahasa alami</span>
          <textarea
            className="ai-composer__textarea"
            rows={3}
            maxLength={500}
            value={aiInput}
            onChange={(event) => setAiInput(event.target.value)}
            placeholder="Contoh: kemarin beli kopi susu di kafe 35 ribu, atau barusan terima gaji freelance 150 USD"
            disabled={disabled || aiStatus === 'loading'}
          />
        </label>

        <div className="ai-composer__footer">
          <p className="ai-composer__hint">
            {aiInput.length}/500 karakter · Teks diproses layanan AI eksternal (Groq). Hindari data pribadi sensitif.
          </p>
          <button
            className="ai-composer__button"
            type="button"
            onClick={handleGenerateAiDraft}
            disabled={disabled || aiStatus === 'loading' || !sessionToken}
          >
            {aiStatus === 'loading' ? 'Memproses AI...' : 'Buat Draf AI'}
          </button>
        </div>

        {aiStatus === 'success' && aiFeedback && (
          <div className="ai-banner ai-banner--draft" role="status" aria-live="polite">
            <p>{aiFeedback}</p>
            {aiFallbackFields.length > 0 && (
              <p className="ai-banner__meta">
                Kolom dengan nilai default/perlu dilengkapi:{' '}
                <strong>
                  {aiFallbackFields.map((field) => fieldLabels[field] || field).join(', ')}
                </strong>
                .
              </p>
            )}
          </div>
        )}

        {aiStatus === 'error' && aiFeedback && (
          <div className="ai-banner ai-banner--error" role="alert">
            <p>{aiFeedback}</p>
          </div>
        )}
      </div>

      <form className="transaction-form" onSubmit={handleSubmit}>
        <label className="form-field">
          <span>Nama transaksi</span>
          <input
            type="text"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Contoh: Makan siang"
            maxLength={60}
            required
          />
        </label>

        <label className="form-field">
          <span>Kategori</span>
          <input
            type="text"
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            placeholder="Contoh: Makanan"
            maxLength={40}
            required
          />
        </label>

        <div className="form-row">
          <label className="form-field">
            <span>Jenis</span>
            <select value={type} onChange={(event) => setType(event.target.value)}>
              <option value="expense">Pengeluaran</option>
              <option value="income">Pemasukan</option>
            </select>
          </label>

          <label className="form-field">
            <span>Tanggal</span>
            <input
              type="date"
              value={date}
              max={today}
              onChange={(event) => {
                const nextDate = event.target.value
                setDate(nextDate)
                setError(nextDate > today ? futureDateError : '')
              }}
              onInvalid={(event) => {
                if (event.currentTarget.validity.rangeOverflow) {
                  setError(futureDateError)
                }
              }}
              required
            />
          </label>
        </div>

        <label className="form-field">
          <span>Mata uang transaksi</span>
          <select
            value={currency}
            onChange={(event) => {
              setCurrency(event.target.value)
              setError('')
            }}
          >
            {currencies.map((code) => (
              <option value={code} key={code}>
                {code}
              </option>
            ))}
          </select>
        </label>

        <label className="form-field">
          <span>Nominal</span>
          <div className="currency-input">
            <span className="currency-input__prefix" aria-hidden="true">
              {currency}
            </span>
            <input
              type="text"
              inputMode="numeric"
              value={amount ? amountFormatter.format(Number(amount)) : ''}
              onChange={handleAmountChange}
              placeholder="0"
              aria-label={`Nominal transaksi dalam ${currency}`}
              required
            />
          </div>
        </label>

        {rateStatus === 'loading' && (
          <p className="form-status" role="status" aria-live="polite">
            Mengambil kurs untuk konversi ke IDR...
          </p>
        )}

        {rateStatus === 'error' && (
          <div className="form-rate-error" role="alert">
            <p>{rateError}</p>
            <button
              className="retry-button"
              type="button"
              onClick={() => setRetryCount((count) => count + 1)}
            >
              Coba Lagi
            </button>
          </div>
        )}

        {rateStatus === 'success' && (
          <section className="form-rates" aria-labelledby="form-rates-title">
            <div className="form-rates__heading">
              <h3 id="form-rates-title">Kurs dari API berhasil dimuat</h3>
              <span>Nilai untuk 1 IDR</span>
            </div>
            <ul className="form-rates__list">
              {rates.map(({ code, rate }) => (
                <li className="form-rates__item" key={code}>
                  <span>{code}</span>
                  <strong>
                    {rateFormatter.format(rate)} {code}
                  </strong>
                </li>
              ))}
            </ul>
          </section>
        )}

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <button
          className="submit-button"
          type="submit"
          disabled={disabled || isSubmitting || (isForeignCurrency && rateStatus !== 'success')}
        >
          <span aria-hidden="true">+</span>{' '}
          {isSubmitting ? 'Menyimpan...' : 'Tambah transaksi'}
        </button>
      </form>
    </section>
  )
}

export default TransactionForm
