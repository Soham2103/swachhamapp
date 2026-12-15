import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, session } from '../api';

/** Same as the mobile app: strip +91 / leading 0 down to 10 digits. */
function normalizeMobile(m: string) {
  let c = m.replace(/\D/g, '');
  if (c.length === 12 && c.startsWith('91')) c = c.slice(2);
  if (c.length === 11 && c.startsWith('0')) c = c.slice(1);
  return c;
}

type Step = 'mobile' | 'otp' | 'password';

export default function Login() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>('mobile');
  const [mobile, setMobile] = useState('');
  const [otp, setOtp] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [preAuthToken, setPreAuthToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(fn: () => Promise<void>) {
    setError(''); setBusy(true);
    try { await fn(); } catch (e: any) { setError(e.message || 'Something went wrong'); }
    finally { setBusy(false); }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (step === 'mobile') {
      const m = normalizeMobile(mobile);
      if (m.length !== 10) return setError('Enter a valid 10-digit mobile number.');
      run(async () => {
        await api('POST', '/api/auth/super-admin/send-otp', { body: { mobile: m } });
        setStep('otp');
      });
    } else if (step === 'otp') {
      run(async () => {
        const r = await api<{ isSuperAdmin: boolean; preAuthToken: string | null }>(
          'POST', '/api/auth/super-admin/verify-otp',
          { body: { mobile: normalizeMobile(mobile), otp: otp.replace(/\D/g, '') } }
        );
        if (!r.isSuperAdmin || !r.preAuthToken) throw new Error('This number is not registered as a super admin.');
        setPreAuthToken(r.preAuthToken);
        setStep('password');
      });
    } else {
      run(async () => {
        const r = await api<{ accessToken: string; user: unknown }>(
          'POST', '/api/auth/super-admin/login', { body: { username, password, preAuthToken } }
        );
        session.save(r.accessToken, r.user);
        navigate('/', { replace: true });
      });
    }
  };

  return (
    <div className="login-wrap">
      <form className="card login" onSubmit={submit}>
        <h1>Swachham</h1>
        <p className="muted">Super Admin sign in</p>
        {step === 'mobile' && (
          <label>Registered mobile number
            <input autoFocus inputMode="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="98xxxxxxxx" />
          </label>
        )}
        {step === 'otp' && (
          <label>OTP sent to {normalizeMobile(mobile)}
            <input autoFocus inputMode="numeric" value={otp} onChange={(e) => setOtp(e.target.value)} placeholder="6-digit code" />
          </label>
        )}
        {step === 'password' && (
          <>
            <label>Username<input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" /></label>
            <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></label>
          </>
        )}
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy}>
          {busy ? 'Please wait…' : step === 'mobile' ? 'Send OTP' : step === 'otp' ? 'Verify OTP' : 'Sign in'}
        </button>
        {step !== 'mobile' && (
          <button type="button" className="link" onClick={() => { setStep('mobile'); setOtp(''); setError(''); }}>
            Start over
          </button>
        )}
      </form>
    </div>
  );
}
