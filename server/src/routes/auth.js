import { Router } from 'express'
import { z } from 'zod'
import jwt from 'jsonwebtoken'
import { randomBytes } from 'node:crypto'
import { OAuth2Client } from 'google-auth-library'
import User from '../models/User.js'
import asyncHandler from '../middleware/asyncHandler.js'
import rateLimit from 'express-rate-limit'
import { recoveryMessage, requestPasswordRecovery, resetPassword } from '../passwordRecovery.js'

const router = Router()
const googleClient = new OAuth2Client()
const googleCredentialSchema = z.object({
  credential: z.string().min(1).max(10000),
})
const registrationCredentialsSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(100),
})
const loginCredentialsSchema = z.object({
  identifier: z.string().trim().min(3).max(254).optional(),
  email: z.string().trim().email().max(254).optional(),
  password: z.string().min(8).max(100),
}).refine(input => input.identifier || input.email, { path: ['identifier'], message: 'Enter your email or username.' })

function createToken(user) {
  if (!process.env.JWT_SECRET) {
    const error = new Error('Authentication is not configured on this server.')
    error.status = 503
    throw error
  }
  return jwt.sign({ sub: user.id, version: user.sessionVersion || 0 }, process.env.JWT_SECRET, { expiresIn: '7d' })
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role }
}

router.post('/register', asyncHandler(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(2).max(60),
    ...registrationCredentialsSchema.shape,
  }).parse(req.body)
  const user = await User.create(input)
  res.status(201).json({ token: createToken(user), user: publicUser(user) })
}))

router.post('/login', asyncHandler(async (req, res) => {
  const input = loginCredentialsSchema.parse(req.body)
  const identity = (input.identifier || input.email).toLowerCase()
  const lookup = identity.includes('@') ? { email: identity } : { username: identity }
  const user = await User.findOne(lookup).select('+password +sessionVersion')
  if (!user || !(await user.comparePassword(input.password))) {
    return res.status(401).json({ message: 'Email, username, or password is incorrect.' })
  }
  res.json({ token: createToken(user), user: publicUser(user) })
}))

const recoveryLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false, message: { message: 'Too many recovery requests. Please try again in 15 minutes.' } })
router.post('/forgot-password', recoveryLimit, asyncHandler(async (req, res) => {
  const emailInput = z.string().trim().email().max(254)
  const usernameInput = z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9._-]+$/)
  const input = z.object({
    identifier: z.union([emailInput, usernameInput]).optional(),
    email: emailInput.optional(),
  }).refine(value => value.identifier || value.email).parse(req.body)
  await requestPasswordRecovery(User, input.identifier || input.email)
  res.json({ message: recoveryMessage })
}))
router.post('/reset-password', recoveryLimit, asyncHandler(async (req, res) => {
  const { token, password } = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/), password: z.string().min(8).max(100) }).parse(req.body)
  await resetPassword(User, token, password)
  res.json({ message: 'Your password has been reset. Please sign in with your new password.' })
}))

router.post('/google', asyncHandler(async (req, res) => {
  const { credential } = googleCredentialSchema.parse(req.body)
  if (!process.env.GOOGLE_CLIENT_ID) {
    const error = new Error('Google sign-in is not configured on this server.')
    error.status = 503
    throw error
  }

  let ticket
  try {
    ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    })
  } catch {
    return res.status(401).json({ message: 'Google sign-in could not be verified.' })
  }

  const profile = ticket.getPayload()
  if (!profile?.sub || !profile.email || profile.email_verified !== true) {
    return res.status(401).json({ message: 'Google must provide a verified email address.' })
  }

  const email = profile.email.toLowerCase()
  let user = await User.findOne({ googleId: profile.sub }).select('+sessionVersion')
  if (!user) {
    user = await User.findOne({ email }).select('+sessionVersion')
    if (user) {
      user.googleId = profile.sub
      await user.save()
    } else {
      user = await User.create({
        name: profile.name || email.split('@')[0],
        email,
        googleId: profile.sub,
        password: randomBytes(32).toString('base64url'),
      })
    }
  }

  res.json({ token: createToken(user), user: publicUser(user) })
}))

export default router
