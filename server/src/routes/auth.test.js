import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import test from 'node:test'
import authRoutes from './auth.js'

test('recovery validates input and reports missing mail configuration without accessing the database', async () => {
  const previousKey = process.env.RESEND_API_KEY
  delete process.env.RESEND_API_KEY
  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRoutes)
  app.use((error, req, res, next) => res.status(error.name === 'ZodError' ? 400 : error.status || 500).json({ message: error.message }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/auth`
    const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) })
    assert.equal((await post('/forgot-password', { email: 'invalid' })).status, 400)
    const unavailable = await post('/forgot-password', { email: 'test@example.com' })
    assert.equal(unavailable.status, 503)
    assert.match((await unavailable.json()).message, /not available yet/)
    assert.equal((await post('/forgot-password', { identifier: 'admin' })).status, 503)
    assert.equal((await post('/forgot-password', { identifier: 'not an account!' })).status, 400)
    assert.equal((await post('/reset-password', { token: 'invalid', password: 'new-password' })).status, 400)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    if (previousKey === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = previousKey
  }
})

test('Google sign-in fails explicitly when its client ID is not configured', async () => {
  const previousClientId = process.env.GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_ID

  const app = express()
  app.use(express.json())
  app.use('/api/auth', authRoutes)
  app.use((error, req, res, next) => {
    res.status(error.status || 500).json({ message: error.message })
  })

  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}/api/auth/google`

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credential: 'google-id-token' }),
    })

    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), {
      message: 'Google sign-in is not configured on this server.',
    })
  } finally {
    const closed = once(server, 'close')
    server.close()
    await closed
    if (previousClientId === undefined) delete process.env.GOOGLE_CLIENT_ID
    else process.env.GOOGLE_CLIENT_ID = previousClientId
  }
})
