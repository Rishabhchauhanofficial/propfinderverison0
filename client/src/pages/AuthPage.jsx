import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import {
  authConfig,
  emailOtpRequest,
  emailOtpVerify,
  errorMessage,
  firebasePhoneLogin,
  googleLogin,
  otpRequest,
  otpVerify,
  updateProfile,
} from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { ACTIVITY_CONSENT_TEXT, PUBLIC_ROLES } from '../utils/constants.js';
import { passwordProblem } from '../utils/validate.js';
import Logo from '../components/Logo.jsx';
import GoogleButton from '../components/GoogleButton.jsx';

/*
 * Login / sign-up for every account type. Methods (shown when the server has them set up):
 *   Continue with Google · Mobile OTP (Firebase SMS, or test mode) · Email OTP · Email & password
 * Google and OTP create the account on first use; a new account then picks its name and type
 * (buyer, tenant, owner, agent, builder) on the "Welcome" step.
 */

/** Only allow same-site relative redirects, e.g. "/dashboard". */
function safeRedirect(value) {
  if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')) return value;
  return '/';
}

const FALLBACK_CONFIG = { password: true, google: null, emailOtp: null, phoneOtp: null };

/** Seconds left before "Resend" is allowed. */
function useCountdown() {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return undefined;
    const t = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  return [left, setLeft];
}

export default function AuthPage({ mode = 'login' }) {
  const isLogin = mode === 'login';
  const { user, login, register, setSession, updateUser, sessionEnded, clearSessionEnded } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const redirect = safeRedirect(params.get('redirect'));

  const [cfg, setCfg] = useState(null);
  const [method, setMethod] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [welcome, setWelcome] = useState(false); // new account: choose name + type

  // ----- phone -----
  const [phoneStage, setPhoneStage] = useState('phone'); // 'phone' | 'code'
  const [phone, setPhone] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [devPhoneCode, setDevPhoneCode] = useState('');
  const confirmation = useRef(null);

  // ----- email code -----
  const [emailStage, setEmailStage] = useState('email'); // 'email' | 'code'
  const [otpEmail, setOtpEmail] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [emailDelivery, setEmailDelivery] = useState('');
  const [devEmailCode, setDevEmailCode] = useState('');
  const [resendIn, setResendIn] = useCountdown();

  // ----- password -----
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '', role: params.get('role') || 'buyer', company: '', shareActivity: false });
  const setF = (field, value) => setForm((f) => ({ ...f, [field]: value }));

  // ----- welcome step -----
  const [profile, setProfile] = useState({ name: '', role: params.get('role') || 'buyer', company: '', shareActivity: false });

  useEffect(() => {
    let cancelled = false;
    authConfig()
      .then((c) => !cancelled && setCfg({ ...FALLBACK_CONFIG, ...c }))
      .catch(() => !cancelled && setCfg(FALLBACK_CONFIG));
    return () => {
      cancelled = true;
    };
  }, []);

  const tabs = cfg
    ? [
        cfg.phoneOtp && ['phone', 'Mobile OTP'],
        cfg.emailOtp && ['email', 'Email OTP'],
        ['password', isLogin ? 'Password' : 'Email & password'],
      ].filter(Boolean)
    : [];
  // Default: mobile OTP to log in, email & password to register (it asks for the account type up front).
  const active = method || (cfg ? (isLogin ? tabs[0][0] : 'password') : '');

  if (user && !welcome) return <Navigate to={redirect} replace />;

  const withRedirect = (base) => `${base}${params.get('redirect') ? `?redirect=${encodeURIComponent(redirect)}` : ''}`;
  const pick = (m) => {
    setMethod(m);
    setError('');
  };

  /** Every sign-in method ends here. */
  function signedIn(data) {
    clearSessionEnded();
    const u = setSession(data);
    if (data?.isNew) {
      setProfile((p) => ({ ...p, name: /^User \d{4}$/.test(u?.name || '') ? '' : u?.name || '' }));
      setWelcome(true);
      setBusy(false);
      return;
    }
    navigate(redirect, { replace: true });
  }

  async function run(fn, fallback) {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(err?.response ? errorMessage(err, fallback) : err?.message || fallback);
      setBusy(false);
    }
  }

  // ---------- Google ----------
  const onGoogle = (credential) => run(async () => signedIn(await googleLogin(credential)), 'Google sign-in failed.');

  // ---------- phone ----------
  const firebase = cfg?.phoneOtp?.provider === 'firebase' ? cfg.phoneOtp.firebase : null;
  const tenDigits = phone.replace(/\D/g, '').slice(-10);

  function sendPhone(e) {
    e?.preventDefault();
    if (tenDigits.length !== 10) return setError('Enter a valid 10-digit mobile number.');
    return run(async () => {
      if (firebase) {
        const { sendPhoneCode } = await import('../utils/firebasePhone.js');
        confirmation.current = await sendPhoneCode(firebase, `+91${tenDigits}`, 'phone-send-btn');
        setDevPhoneCode('');
      } else {
        const res = await otpRequest(tenDigits);
        setDevPhoneCode(res.devCode || '');
      }
      setPhoneCode('');
      setPhoneStage('code');
      setBusy(false);
    }, 'Could not send the code.');
  }

  function verifyPhone(e) {
    e.preventDefault();
    if (phoneCode.length < 4) return setError('Enter the code you received.');
    return run(async () => {
      if (firebase) {
        const { confirmPhoneCode } = await import('../utils/firebasePhone.js');
        const idToken = await confirmPhoneCode(confirmation.current, phoneCode);
        signedIn(await firebasePhoneLogin(idToken));
      } else {
        signedIn(await otpVerify({ phone: tenDigits, code: phoneCode }));
      }
    }, 'Could not verify the code.');
  }

  // ---------- email code ----------
  function sendEmailCode(e) {
    e?.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(otpEmail.trim())) return setError('Enter a valid email address.');
    return run(async () => {
      const res = await emailOtpRequest(otpEmail.trim());
      setEmailDelivery(res.delivery);
      setDevEmailCode(res.devCode || '');
      setResendIn(res.resendAfterSec || 30);
      setEmailCode('');
      setEmailStage('code');
      setBusy(false);
    }, 'Could not send the code.');
  }

  function verifyEmailCode(e) {
    e.preventDefault();
    if (emailCode.length !== 6) return setError('Enter the 6-digit code.');
    return run(async () => signedIn(await emailOtpVerify({ email: otpEmail.trim(), code: emailCode })), 'Could not verify the code.');
  }

  // ---------- password ----------
  function submitPassword(e) {
    e.preventDefault();
    const email = form.email.trim();
    if (!email || !form.password) return setError('Enter your email and password.');
    if (!isLogin) {
      if (!form.name.trim()) return setError('Enter your full name.');
      if (passwordProblem(form.password)) return setError(passwordProblem(form.password));
    }
    return run(async () => {
      if (isLogin) await login({ email, password: form.password });
      else await register({ name: form.name.trim(), email, phone: form.phone.trim(), password: form.password, role: form.role, company: form.company.trim(), shareActivity: form.shareActivity === true });
      clearSessionEnded();
      navigate(redirect, { replace: true });
    }, isLogin ? 'Could not sign you in.' : 'Could not create your account.');
  }

  // ---------- welcome (new Google / OTP accounts) ----------
  function saveWelcome(e) {
    e.preventDefault();
    if (!profile.name.trim()) return setError('Enter your name.');
    return run(async () => {
      const data = await updateProfile({ name: profile.name.trim(), role: profile.role, company: profile.company.trim(), ...(profile.shareActivity ? { shareActivity: true } : {}) });
      updateUser(data);
      navigate(redirect === '/' && ['owner', 'agent', 'builder'].includes(profile.role) ? '/dashboard' : redirect, { replace: true });
    }, 'Could not save your details.');
  }

  const roleCards = (value, onChange) => (
    <fieldset className="form-field radio-cards radio-cards--compact">
      <legend className="form-field__label">I am a</legend>
      {PUBLIC_ROLES.map((r) => (
        <label key={r.value} className={`radio-card${value === r.value ? ' is-active' : ''}`}>
          <input type="radio" name="role" value={r.value} checked={value === r.value} onChange={() => onChange(r.value)} />
          <strong>{r.label}</strong>
        </label>
      ))}
    </fieldset>
  );

  const errorBox = error && <div className="alert alert--error" role="alert">{error}</div>;

  if (welcome) {
    return (
      <div className="auth-wrap">
        <Helmet>
          <title>Welcome | nookdoor</title>
          <meta name="robots" content="noindex" />
        </Helmet>
        <div className="auth-card">
          <Link to="/" className="auth-card__brand" aria-label="nookdoor home"><Logo size={36} /></Link>
          <h1 className="auth-card__title">Welcome to nookdoor</h1>
          <p className="muted auth-card__sub">Your account is ready. Tell us who you are so we show the right tools.</p>
          <form className="form-stack" onSubmit={saveWelcome} noValidate>
            <label className="form-field">
              <span className="form-field__label">Your name</span>
              <input className="input" autoComplete="name" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} autoFocus />
            </label>
            {roleCards(profile.role, (role) => setProfile({ ...profile, role }))}
            {['agent', 'builder'].includes(profile.role) && (
              <label className="form-field">
                <span className="form-field__label">{profile.role === 'builder' ? 'Developer / company name' : 'Agency name (optional)'}</span>
                <input className="input" value={profile.company} onChange={(e) => setProfile({ ...profile, company: e.target.value })} />
              </label>
            )}
            <label className="check consent">
              <input type="checkbox" checked={profile.shareActivity} onChange={(e) => setProfile({ ...profile, shareActivity: e.target.checked })} />
              <span className="small"><strong>Optional:</strong> {ACTIVITY_CONSENT_TEXT}</span>
            </label>
            {errorBox}
            <button type="submit" className="btn btn--primary btn--block btn--lg" disabled={busy}>{busy ? 'Saving…' : 'Continue'}</button>
            <button type="button" className="link-btn" onClick={() => navigate(redirect, { replace: true })}>Skip for now</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-wrap">
      <Helmet>
        <title>{isLogin ? 'Sign in | nookdoor' : 'Create account | nookdoor'}</title>
        <meta name="robots" content="noindex" />
      </Helmet>

      <div className="auth-card">
        <Link to="/" className="auth-card__brand" aria-label="nookdoor home"><Logo size={36} /></Link>
        <h1 className="auth-card__title">{isLogin ? 'Login or Sign up' : 'Create your account'}</h1>
        <p className="muted auth-card__sub">
          {isLogin
            ? 'Buyers, tenants, owners, agents and builders all sign in here. New? An account is created for you.'
            : 'Join free to post properties, save searches and get AI price insights.'}
        </p>

        {sessionEnded && <div className="alert alert--info" role="status">You were signed out on this device. Please sign in again.</div>}

        {!cfg && <p className="muted small" role="status">Loading sign-in options…</p>}

        {cfg?.google && (
          <>
            <GoogleButton clientId={cfg.google.clientId} onCredential={onGoogle} text={isLogin ? 'continue_with' : 'signup_with'} />
            <div className="auth-or" role="separator"><span>or</span></div>
          </>
        )}

        {cfg && tabs.length > 1 && (
          <div className="auth-tabs" role="tablist" aria-label="Login method">
            {tabs.map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={active === key} className={`auth-tab${active === key ? ' is-active' : ''}`} onClick={() => pick(key)}>
                {label}
              </button>
            ))}
          </div>
        )}

        {/* ---------- Mobile OTP ---------- */}
        {active === 'phone' && phoneStage === 'phone' && (
          <form className="form-stack" onSubmit={sendPhone} noValidate>
            <label className="form-field">
              <span className="form-field__label">Mobile number</span>
              <div className="phone-input">
                <span className="phone-input__cc">+91</span>
                <input className="input" type="tel" autoComplete="tel-national" inputMode="numeric" placeholder="98xxxxxxxx" value={phone} onChange={(e) => setPhone(e.target.value)} autoFocus />
              </div>
            </label>
            {errorBox}
            <button id="phone-send-btn" type="submit" className="btn btn--primary btn--block btn--lg" disabled={busy}>{busy ? 'Sending…' : 'Send OTP'}</button>
            {!firebase && <p className="tiny muted">Test mode: SMS isn’t set up yet, so the code is shown on screen.</p>}
          </form>
        )}
        {active === 'phone' && phoneStage === 'code' && (
          <form className="form-stack" onSubmit={verifyPhone} noValidate>
            <p className="muted">
              Code sent to <strong>+91 {tenDigits}</strong>.{' '}
              <button type="button" className="link-btn" onClick={() => { setPhoneStage('phone'); setError(''); }}>Change</button>
            </p>
            {devPhoneCode && <div className="otp-demo" role="status">Test mode (no SMS sent): your code is <strong>{devPhoneCode}</strong>.</div>}
            <label className="form-field">
              <span className="form-field__label">Enter OTP</span>
              <input className="input input--otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="------" value={phoneCode} onChange={(e) => setPhoneCode(e.target.value.replace(/\D/g, ''))} autoFocus />
            </label>
            {errorBox}
            <button type="submit" className="btn btn--primary btn--block btn--lg" disabled={busy}>{busy ? 'Verifying…' : 'Verify & continue'}</button>
            <button id={firebase ? 'phone-send-btn' : undefined} type="button" className="link-btn" onClick={sendPhone} disabled={busy}>Resend OTP</button>
          </form>
        )}

        {/* ---------- Email OTP ---------- */}
        {active === 'email' && emailStage === 'email' && (
          <form className="form-stack" onSubmit={sendEmailCode} noValidate>
            <label className="form-field">
              <span className="form-field__label">Email</span>
              <input className="input" type="email" autoComplete="email" value={otpEmail} onChange={(e) => setOtpEmail(e.target.value)} autoFocus />
            </label>
            {errorBox}
            <button type="submit" className="btn btn--primary btn--block btn--lg" disabled={busy}>{busy ? 'Sending…' : 'Email me a code'}</button>
          </form>
        )}
        {active === 'email' && emailStage === 'code' && (
          <form className="form-stack" onSubmit={verifyEmailCode} noValidate>
            <p className="muted">
              {emailDelivery === 'email' ? 'We emailed a 6-digit code to ' : 'Code for '}
              <strong>{otpEmail.trim()}</strong>.{' '}
              <button type="button" className="link-btn" onClick={() => { setEmailStage('email'); setError(''); }}>Change</button>
            </p>
            {emailDelivery === 'email' && <p className="tiny muted">Not there? Check the spam or promotions folder.</p>}
            {devEmailCode && (
              <div className="otp-demo" role="status">
                {emailDelivery === 'failed' ? 'The email could not be sent (check the Gmail settings). ' : 'Test mode (email isn’t set up): '}
                your code is <strong>{devEmailCode}</strong>.
              </div>
            )}
            <label className="form-field">
              <span className="form-field__label">Enter the code</span>
              <input className="input input--otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="------" value={emailCode} onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, ''))} autoFocus />
            </label>
            {errorBox}
            <button type="submit" className="btn btn--primary btn--block btn--lg" disabled={busy}>{busy ? 'Verifying…' : 'Verify & continue'}</button>
            <button type="button" className="link-btn" onClick={sendEmailCode} disabled={busy || resendIn > 0}>
              {resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}
            </button>
          </form>
        )}

        {/* ---------- Email & password ---------- */}
        {active === 'password' && (
          <form className="form-stack" onSubmit={submitPassword} noValidate>
            {!isLogin && (
              <>
                <label className="form-field">
                  <span className="form-field__label">Full name</span>
                  <input className="input" autoComplete="name" value={form.name} onChange={(e) => setF('name', e.target.value)} required />
                </label>
                {roleCards(form.role, (role) => setF('role', role))}
                {['agent', 'builder'].includes(form.role) && (
                  <label className="form-field">
                    <span className="form-field__label">{form.role === 'builder' ? 'Developer / company name' : 'Agency name (optional)'}</span>
                    <input className="input" value={form.company} onChange={(e) => setF('company', e.target.value)} />
                  </label>
                )}
                <label className="form-field">
                  <span className="form-field__label">Phone (optional)</span>
                  <input className="input" type="tel" autoComplete="tel" value={form.phone} onChange={(e) => setF('phone', e.target.value)} placeholder="+91 98xxxxxxxx" />
                </label>
              </>
            )}
            <label className="form-field">
              <span className="form-field__label">Email</span>
              <input className="input" type="email" autoComplete="email" value={form.email} onChange={(e) => setF('email', e.target.value)} required />
            </label>
            <label className="form-field">
              <span className="form-field__label">Password</span>
              <input className="input" type="password" autoComplete={isLogin ? 'current-password' : 'new-password'} value={form.password} onChange={(e) => setF('password', e.target.value)} required />
              {!isLogin && <span className="hint">At least 8 characters, with a letter and a number.</span>}
              {isLogin && <Link to="/forgot-password" className="hint">Forgot password?</Link>}
            </label>
            {!isLogin && (
              <label className="check consent">
                <input type="checkbox" checked={form.shareActivity} onChange={(e) => setF('shareActivity', e.target.checked)} />
                <span className="small"><strong>Optional:</strong> {ACTIVITY_CONSENT_TEXT}</span>
              </label>
            )}
            {errorBox}
            <button type="submit" className="btn btn--primary btn--block btn--lg" disabled={busy}>
              {busy ? 'Please wait…' : isLogin ? 'Sign in' : 'Create account'}
            </button>
          </form>
        )}

        <p className="auth-card__switch muted">
          {isLogin ? (
            <>New to nookdoor? <Link to={withRedirect('/register')}>Create an account</Link></>
          ) : (
            <>Already registered? <Link to={withRedirect('/login')}>Sign in</Link></>
          )}
        </p>
      </div>
    </div>
  );
}
