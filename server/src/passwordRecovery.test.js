import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { requestPasswordRecovery, resetPassword } from './passwordRecovery.js'

test('admin username uses its backup inbox without recovering the separate Gmail user', async () => {
  const keys = ['RESEND_API_KEY', 'EMAIL_FROM', 'FRONTEND_URL', 'ADMIN_USERNAME', 'ADMIN_RECOVERY_EMAIL']
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  Object.assign(process.env, { RESEND_API_KEY: 'test-only', EMAIL_FROM: 'onboarding@resend.dev', FRONTEND_URL: 'https://quiz.example.com', ADMIN_USERNAME: 'admin', ADMIN_RECOVERY_EMAIL: 'owner@example.com' })
  try {
    const admin = { _id: 'admin-id', username: 'admin', email: 'admin@quizly.local', role: 'admin' }
    const learner = { _id: 'learner-id', email: 'owner@example.com', role: 'user' }
    const otherAdmin = { _id: 'other-admin-id', username: 'another-admin', email: 'other@example.com', role: 'admin' }
    const users = [admin, learner, otherAdmin]
    const tokens = new Map(), delivered = [], passwords = new Map()
    const User = {
      findOne: async query => users.find(user => query.username ? user.username === query.username : user.email === query.email),
      updateOne: async (filter, update) => {
        assert.deepEqual(Object.keys(update), ['$set'])
        tokens.set(filter._id, update.$set)
      },
      findOneAndUpdate: async (filter, update) => {
        const entry = [...tokens.entries()].find(([, value]) => value.passwordResetHash === filter.passwordResetHash && value.passwordResetExpires > filter.passwordResetExpires.$gt)
        if (!entry) return null
        const [id] = entry
        passwords.set(id, update.$set.password)
        assert.deepEqual(update.$inc, { sessionVersion: 1 })
        tokens.delete(id)
        return { _id: id }
      },
    }
    const send = async (email, url) => delivered.push({ email, token: new URL(url).hash.split('/')[1] })
    await requestPasswordRecovery(User, ' ADMIN ', send)
    assert.equal(delivered[0].email, 'owner@example.com')
    assert.equal(tokens.has('admin-id'), true)
    assert.equal(tokens.has('learner-id'), false)
    await resetPassword(User, delivered[0].token, 'new-admin-password')
    assert.equal(await bcrypt.compare('new-admin-password', passwords.get('admin-id')), true)
    assert.equal(passwords.has('learner-id'), false)
    await requestPasswordRecovery(User, 'owner@example.com', send)
    assert.equal(tokens.has('learner-id'), true)
    assert.equal(tokens.has('admin-id'), false)
    await requestPasswordRecovery(User, 'another-admin', send)
    assert.equal(delivered[2].email, 'other@example.com')
    assert.equal(admin.role, 'admin')
    assert.equal(admin.username, 'admin')
    assert.equal(learner.role, 'user')
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  }
})

test('recovery hashes tokens, sends an expiring link, consumes it once and revokes sessions', async () => {
  const previous = { ...process.env }
  Object.assign(process.env, { RESEND_API_KEY: 'test-only', EMAIL_FROM: 'test@example.com', FRONTEND_URL: 'https://quiz.example.com' })
  try {
    let stored = {}, delivered
    const User = {
      findOne: async () => ({ _id: 'account' }),
      updateOne: async (filter, update) => { stored = { ...stored, ...update.$set } },
      findOneAndUpdate: async (filter, update) => {
        assert.ok(filter.passwordResetExpires.$gt instanceof Date)
        if (filter.passwordResetHash !== stored.passwordResetHash || stored.passwordResetExpires <= filter.passwordResetExpires.$gt) return null
        assert.deepEqual(update.$inc, { sessionVersion: 1 })
        assert.deepEqual(update.$unset, { passwordResetHash: 1, passwordResetExpires: 1 })
        stored = { password: update.$set.password }
        return { _id: 'account' }
      },
    }
    await requestPasswordRecovery(User, 'TEST@example.com', async (email, url) => { delivered = { email, url } })
    assert.equal(delivered.email, 'test@example.com')
    assert.ok(delivered.url.startsWith('https://quiz.example.com/#reset-password/'))
    const token = new URL(delivered.url).hash.split('/')[1]
    assert.match(token, /^[a-f0-9]{64}$/)
    assert.notEqual(stored.passwordResetHash, token)
    assert.equal(stored.passwordResetHash, createHash('sha256').update(token).digest('hex'))
    assert.ok(stored.passwordResetExpires.getTime() > Date.now() + 14 * 60000)
    await assert.rejects(resetPassword(User, 'b'.repeat(64), 'new-password'), /invalid or has expired/)
    await resetPassword(User, token, 'new-password')
    assert.equal(await bcrypt.compare('new-password', stored.password), true)
    await assert.rejects(resetPassword(User, token, 'other-password'), /invalid or has expired/)
  } finally {
    for (const key of ['RESEND_API_KEY', 'EMAIL_FROM', 'FRONTEND_URL']) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  }
})

test('unknown accounts do not send mail; expired links and missing mail configuration fail safely', async () => {
  const previous = { ...process.env }
  Object.assign(process.env, { RESEND_API_KEY: 'test-only', EMAIL_FROM: 'test@example.com', FRONTEND_URL: 'https://quiz.example.com' })
  try {
    let mailSent = false
    await requestPasswordRecovery({ findOne: async () => null }, 'unknown@example.com', async () => { mailSent = true })
    assert.equal(mailSent, false)
    await assert.rejects(resetPassword({ findOneAndUpdate: async filter => {
      assert.ok(filter.passwordResetExpires.$gt.getTime() <= Date.now())
      return null
    } }, 'a'.repeat(64), 'new-password'), /invalid or has expired/)
    let cleanup
    const originalError = console.error
    console.error = () => {}
    try {
      await requestPasswordRecovery({
        findOne: async () => ({ _id: 'account' }),
        updateOne: async (filter, update) => { if (update.$unset) cleanup = { filter, update } },
      }, 'test@example.com', async () => { throw new Error('test delivery failure') })
    } finally { console.error = originalError }
    assert.equal(cleanup.filter._id, 'account')
    assert.match(cleanup.filter.passwordResetHash, /^[a-f0-9]{64}$/)
    assert.deepEqual(cleanup.update.$unset, { passwordResetHash: 1, passwordResetExpires: 1 })
    delete process.env.RESEND_API_KEY
    await assert.rejects(requestPasswordRecovery({}, 'test@example.com'), { status: 503 })
  } finally {
    for (const key of ['RESEND_API_KEY', 'EMAIL_FROM', 'FRONTEND_URL']) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  }
})
