export async function parseTransactionWithAi(sessionToken, text) {
  const response = await fetch('/api/ai/parse-transaction', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    },
    body: JSON.stringify({ text }),
  })

  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(
      data.message || 'Layanan AI sedang bermasalah. Silakan isi form transaksi secara manual.',
    )
  }

  return data
}
