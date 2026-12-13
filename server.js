import 'dotenv/config'
import express from 'express'
import { HttpError } from './server/errors/HttpError.js'
import { createRateLimiter } from './server/middleware/rateLimit.js'
import { PrismaService } from './server/providers/PrismaService.js'
import { AiService } from './server/services/AiService.js'
import { AuthService } from './server/services/AuthService.js'
import {
  SupabaseAuthService,
  SupabaseRpcClient,
  SupabaseTransactionService,
} from './server/services/SupabaseBackendService.js'
import { TransactionService } from './server/services/TransactionService.js'

const app = express()
const port = Number(process.env.PORT || 3001)

const supabaseUrl = String(process.env.SUPABASE_URL || '').trim()
const supabaseKey = String(process.env.SUPABASE_PUBLISHABLE_KEY || '').trim()
const databaseUrl = String(process.env.DATABASE_URL || '').trim()
const hasValidDatabaseUrl =
  Boolean(databaseUrl) && !databaseUrl.includes('YOUR_LOCAL_POSTGRES_PASSWORD')

const useSupabaseRpc = Boolean(supabaseUrl && supabaseKey) && !hasValidDatabaseUrl

const prismaService = useSupabaseRpc ? null : new PrismaService()
const supabaseRpcClient = useSupabaseRpc
  ? new SupabaseRpcClient(supabaseUrl, supabaseKey)
  : null

const authService = useSupabaseRpc
  ? new SupabaseAuthService(supabaseRpcClient)
  : new AuthService(prismaService)
const transactionService = useSupabaseRpc
  ? new SupabaseTransactionService(supabaseRpcClient)
  : new TransactionService(prismaService)
const aiService = new AiService()
const aiRateLimiter = createRateLimiter({
  limit: 10,
  windowMs: 60_000,
  message: 'Terlalu banyak permintaan ke layanan AI. Coba lagi sebentar.',
})

app.use(express.json({ limit: '32kb' }))

function getToken(req) {
  const authorization = req.headers.authorization
  return authorization?.startsWith('Bearer ') ? authorization.slice(7) : null
}

async function requireUser(req, res, next) {
  try {
    const token = getToken(req)
    req.sessionToken = token
    req.userId = await authService.authenticate(token)
    next()
  } catch (error) {
    next(error)
  }
}

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    database: useSupabaseRpc ? 'Supabase (PostgreSQL RPC)' : 'PostgreSQL via Prisma',
  })
})

app.post('/api/auth/register', async (req, res) => {
  const account = await authService.register(req.body?.username, req.body?.password)
  res.status(201).json(account)
})

app.post('/api/auth/login', async (req, res) => {
  const account = await authService.login(req.body?.username, req.body?.password)
  res.json(account)
})

app.post('/api/auth/logout', requireUser, async (req, res) => {
  await authService.logout(req.sessionToken)
  res.status(204).end()
})

app.get('/api/transactions', requireUser, async (req, res) => {
  res.json(await transactionService.list(req.userId, req.query, req.sessionToken))
})

app.post('/api/transactions', requireUser, async (req, res) => {
  const transaction = await transactionService.create(
    req.userId,
    req.body || {},
    req.sessionToken,
  )
  res.status(201).json(transaction)
})

app.patch('/api/transactions/:id', requireUser, async (req, res) => {
  const transaction = await transactionService.update(
    req.userId,
    req.params.id,
    req.body || {},
  )
  res.json(transaction)
})

app.delete('/api/transactions/:id', requireUser, async (req, res) => {
  await transactionService.delete(req.userId, req.params.id)
  res.status(204).end()
})

app.post('/api/ai/parse-transaction', requireUser, aiRateLimiter, async (req, res) => {
  const result = await aiService.parseTransaction(req.body)
  res.json(result)
})

app.use((error, _req, res, _next) => {
  console.error(error)
  if (res.headersSent) return
  const status = error instanceof HttpError ? error.status : 500
  const message = status === 500
    ? 'Terjadi kesalahan pada server.'
    : error.message
  res.status(status).json({ message })
})

async function startServer() {
  if (prismaService) {
    await prismaService.onModuleInit()
  }
  const server = app.listen(port, '127.0.0.1', () => {
    const mode = useSupabaseRpc ? 'Supabase RPC' : 'PostgreSQL via Prisma'
    console.log(`REST API berjalan di http://localhost:${port} (${mode})`)
  })

  const shutdown = async () => {
    server.close(async () => {
      if (prismaService) {
        await prismaService.onModuleDestroy()
      }
      process.exit(0)
    })
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

startServer().catch(async (error) => {
  console.error('Gagal menjalankan REST API:', error.message)
  if (prismaService) {
    await prismaService.onModuleDestroy()
  }
  process.exitCode = 1
})
