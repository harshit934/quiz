import { createHash, randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'

export const recoveryMessage = 'If that account exists, a password reset link will arrive at its recovery email shortly. You can also sign in with Google.'
const digest = token => createHash('sha256').update(token).digest('hex')

export function recoveryConfiguration() {
  const origin = process.env.FRONTEND_URL || process.env.CLIENT_URL?.split(',')[0]?.trim()
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM || !origin) {
    throw Object.assign(new Error('Password reset emails are not available yet. Please sign in with Google or contact the site administrator.'), { status: 503 })
  }
  const url = new URL(origin)
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw Object.assign(new Error('Password reset email configuration is invalid.'), { status: 503 })
  }
  return url
}

export async function requestPasswordRecovery(User, identifier, sendEmail = sendResetEmail) {
  const url = recoveryConfiguration()
  const identity = identifier.trim().toLowerCase()
  const user = await User.findOne(identity.includes('@') ? { email: identity } : { username: identity })
  if (!user) return
  // The server owner configures a backup only for the provisioned admin account.
  // Looking up a normal Gmail account must never recover a different account.
  const configuredAdmin = process.env.ADMIN_USERNAME?.trim().toLowerCase()
  const adminBackup = user.role === 'admin' && user.username === configuredAdmin
    ? process.env.ADMIN_RECOVERY_EMAIL?.trim().toLowerCase()
    : undefined
  const recipient = adminBackup || user.email || (identity.includes('@') ? identity : '')
  if (!recipient) return
  const token = randomBytes(32).toString('hex')
  const tokenHash = digest(token)
  const expires = new Date(Date.now() + 15 * 60 * 1000)
  await User.updateOne({ _id: user._id }, { $set: { passwordResetHash: tokenHash, passwordResetExpires: expires } })
  url.hash = `reset-password/${token}`
  try {
    await sendEmail(recipient, url.href)
  } catch {
    await User.updateOne({ _id: user._id, passwordResetHash: tokenHash }, { $unset: { passwordResetHash: 1, passwordResetExpires: 1 } })
    // Never disclose whether an email address belongs to an account.
    console.error('Password reset email delivery failed.')
  }
}

export async function resetPassword(User, token, password) {
  const passwordHash = await bcrypt.hash(password, 12)
  // Consume the token and change the password in a single atomic operation.
  const user = await User.findOneAndUpdate({ passwordResetHash: digest(token), passwordResetExpires: { $gt: new Date() } }, {
    $set: { password: passwordHash },
    $unset: { passwordResetHash: 1, passwordResetExpires: 1 },
    $inc: { sessionVersion: 1 },
  })
  if (!user) throw Object.assign(new Error('This reset link is invalid or has expired. Request a new link.'), { status: 400 })
}

async function sendResetEmail(email, resetUrl) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'User-Agent': 'Quizly/1.0' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM,
      to: [email],
      subject: 'Reset your Quizly password',
      text: `Use this link to choose a new Quizly password:\n\n${resetUrl}\n\nThis link expires in 15 minutes and can only be used once. If you did not request this, ignore this email.`,
    }),
  })
  if (!response.ok) throw new Error('Email delivery failed')
}
