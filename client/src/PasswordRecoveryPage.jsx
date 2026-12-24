import { useState } from 'react'
import { ArrowLeft, Moon, Sun } from 'lucide-react'
import { request } from './services/api.js'

export default function PasswordRecoveryPage({ token, theme, onToggleTheme, onLogin, onPasswordReset }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const reset = token !== undefined
  async function submit(event) {
    event.preventDefault()
    setError('')
    if (reset && !/^[a-f0-9]{64}$/.test(token)) return setError('This reset link is invalid. Request a new link from the login page.')
    if (reset && password !== confirmation) return setError('Your passwords do not match.')
    setBusy(true)
    try {
      const result = await request(`/auth/${reset ? 'reset-password' : 'forgot-password'}`, {
        method: 'POST', timeoutMs: 20000,
        body: JSON.stringify(reset ? { token, password } : { identifier: email.trim() }),
      })
      if (reset) {
        onPasswordReset()
        setPassword('')
        setConfirmation('')
      }
      setMessage(result.message)
    } catch (failure) {
      setError(failure.name === 'AbortError' ? 'The server is taking too long. Please try again shortly.' : failure.message)
    } finally { setBusy(false) }
  }
  return <main className="auth-page">
    <button className="icon-button auth-theme-toggle" type="button" onClick={onToggleTheme} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
    <div className="auth-wrap recovery-wrap">
      <button className="back-link auth-back" onClick={onLogin}><ArrowLeft size={16} /> Back to login</button>
      <section className="auth-card recovery-card">
        <div className="auth-form-panel">
          <p className="eyebrow">Account recovery</p>
          <h1>{reset ? 'Choose a new password' : 'Forgot your password?'}</h1>
          <p className="muted">{reset ? 'Use at least 8 characters. Reset links expire after 15 minutes.' : 'Enter your email or username. We’ll send a reset link to that account’s recovery email.'}</p>
          {message ? <><p className="recovery-success" role="status">{message}</p><button className="button button-primary auth-submit" onClick={onLogin}>Back to login</button></> : <form className="auth-form" onSubmit={submit}>
            {reset ? <>
              <label className="field-label">New password<input type="password" autoComplete="new-password" minLength={8} maxLength={100} required value={password} onChange={event => setPassword(event.target.value)} /></label>
              <label className="field-label">Confirm new password<input type="password" autoComplete="new-password" minLength={8} maxLength={100} required value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
            </> : <label className="field-label">Email or username<input type="text" autoComplete="username" minLength={3} maxLength={254} required value={email} onChange={event => setEmail(event.target.value)} placeholder="Email address or username" /></label>}
            {error && <p className="form-error" role="alert">{error}</p>}
            <button type="submit" className="button button-primary auth-submit" disabled={busy}>{busy ? 'Please wait…' : reset ? 'Reset password' : 'Send reset link'}</button>
          </form>}
          {!reset && <><p className="auth-note">Recovering an administrator account? Enter its username, such as admin, to use its configured backup email.</p><p className="auth-note">Signed up with Google? You can still use Continue with Google on the login page.</p></>}
        </div>
      </section>
    </div>
  </main>
}
