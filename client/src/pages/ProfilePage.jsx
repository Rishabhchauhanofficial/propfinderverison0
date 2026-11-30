import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { changePassword, endSession, errorMessage, listSessions, myActivity, setActivitySharing, updateProfile } from '../api/client.js';
import ActivityView from '../components/ActivityView.jsx';
import { useAsync } from '../hooks/useUi.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { ACTIVITY_CONSENT_TEXT, PUBLIC_ROLES } from '../utils/constants.js';

/** Opt-in sharing of the last 30 days of activity with listers the user contacts, and the user's own view of it. */
function ActivitySharing() {
  const { user, updateUser } = useAuth();
  const toast = useToast();
  const res = useAsync(myActivity, []);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const enabled = res.data ? res.data.sharing : !!user.activitySharing?.enabled;
  async function toggle(next) {
    if (!next && !window.confirm('Stop sharing? Your recorded activity will be deleted.')) return;
    setBusy(true);
    try {
      const r = await setActivitySharing(next);
      updateUser({ ...user, activitySharing: { enabled: r.enabled, consentedAt: r.consentedAt } });
      res.reload();
      toast.show(next ? 'Sharing turned on.' : 'Sharing turned off and your activity was deleted.', 'success');
    } catch (err) {
      toast.show(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel" aria-labelledby="sharing-title">
      <h2 id="sharing-title" className="panel__title">Share my activity with listers</h2>
      <label className="check consent">
        <input type="checkbox" checked={enabled} disabled={busy || res.status === 'loading'} onChange={(e) => toggle(e.target.checked)} />
        <span className="small">{ACTIVITY_CONSENT_TEXT}</span>
      </label>
      <p className="tiny muted">Only listers you have contacted can see it. Your activity on other listers' properties is shown to them in general terms only (for example "a 3 BHK apartment in Baner, Pune"), never the listing itself.</p>
      {enabled && res.data && (
        <>
          <button type="button" className="link-btn small" onClick={() => setShow((v) => !v)}>{show ? 'Hide' : 'See'} what is shared</button>
          {show && <ActivityView data={res.data} />}
        </>
      )}
    </section>
  );
}

const METHOD_LABEL = { password: 'Password', register: 'Sign-up', reset: 'Reset link', google: 'Google', 'email-otp': 'Email code', 'phone-otp': 'Mobile OTP' };
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

/** Where this account is signed in, with logout per device and everywhere. */
function Devices() {
  const { logout, logoutEverywhere } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [rows, setRows] = useState(null);
  const load = () => listSessions().then((d) => setRows(d.sessions || [])).catch(() => setRows([]));
  useEffect(() => {
    load();
  }, []);

  async function end(row) {
    if (row.current) {
      await logout();
      navigate('/', { replace: true });
      return;
    }
    try {
      await endSession(row.id);
      toast.show(`Signed out of ${row.device}.`, 'success');
      load();
    } catch (err) {
      toast.show(errorMessage(err), 'error');
    }
  }

  async function everywhere() {
    if (!window.confirm('Sign out of nookdoor on every device, including this one?')) return;
    await logoutEverywhere().catch(() => {});
    navigate('/login', { replace: true });
  }

  return (
    <section className="card card--pad" style={{ marginTop: 16 }} aria-labelledby="devices-title">
      <h2 id="devices-title" className="panel__title">Where you're signed in</h2>
      {!rows && <p className="muted small">Loading…</p>}
      {rows && (
        <ul className="device-list">
          {rows.map((r) => (
            <li key={r.id}>
              <span>
                <strong>{r.device}</strong>
                {r.current && <span className="tag-current">This device</span>}
                <br />
                <span className="small muted">{METHOD_LABEL[r.method] || r.method} · signed in {when(r.signedInAt)} · last active {when(r.lastSeenAt)}</span>
              </span>
              <button type="button" className="btn btn--outline btn--sm" onClick={() => end(r)}>{r.current ? 'Log out' : 'Sign out'}</button>
            </li>
          ))}
        </ul>
      )}
      <p style={{ marginTop: 12 }}>
        <button type="button" className="btn btn--outline" onClick={everywhere}>Log out of all devices</button>
      </p>
    </section>
  );
}

export default function ProfilePage() {
  const { user, updateUser } = useAuth();
  const toast = useToast();
  const [form, setForm] = useState({ name: user.name, phone: user.phone || '', company: user.company || '', city: user.city || '', role: user.role });
  const [prefs, setPrefs] = useState({ leads: true, siteVisits: true, savedSearches: true, reviews: true, ...(user.notificationPrefs || {}) });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [busy, setBusy] = useState(false);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await updateProfile({ ...form, ...(user.role === 'admin' ? { role: undefined } : {}), notificationPrefs: prefs });
      updateUser(r);
      toast.show('Profile saved.', 'success');
    } catch (err) {
      toast.show(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="container page-narrow section">
      <Helmet><title>Profile & settings | nookdoor</title><meta name="robots" content="noindex" /></Helmet>
      <header className="page-head"><h1>Profile & settings</h1><p className="muted">{user.hasRealEmail === false || user.email.endsWith('.local') ? `Mobile ${user.phone || ''}` : user.email}</p>
        <ul className="login-methods" aria-label="Sign-in methods">
          <li className={user.passwordSet ? 'on' : ''}>Password {user.passwordSet ? '✓' : '(not set)'}</li>
          {user.hasRealEmail !== false && <li className={user.emailVerified ? 'on' : ''}>Email {user.emailVerified ? 'verified ✓' : 'not verified'}</li>}
          {user.phone && <li className={user.phoneVerified ? 'on' : ''}>Mobile {user.phoneVerified ? 'verified ✓' : 'not verified'}</li>}
        </ul></header>

      <form className="card card--pad form-grid" onSubmit={save}>
        <label className="form-field"><span className="form-field__label">Full name</span><input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label className="form-field"><span className="form-field__label">Phone</span><input className="input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /><span className="hint">Shared only with listers you contact, or buyers who contact you.</span></label>
        <label className="form-field"><span className="form-field__label">City</span><input className="input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></label>
        <label className="form-field"><span className="form-field__label">Agency / company</span><input className="input" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} /></label>
        {user.role !== 'admin' && (
          <fieldset className="form-field form-field--full radio-cards">
            <legend className="form-field__label">Account type</legend>
            {PUBLIC_ROLES.map((r) => (
              <label key={r.value} className={`radio-card${form.role === r.value ? ' is-active' : ''}`}>
                <input type="radio" name="role" value={r.value} checked={form.role === r.value} onChange={() => setForm({ ...form, role: r.value })} />
                <strong>{r.label}</strong>
                <span className="small muted">{r.hint}</span>
              </label>
            ))}
          </fieldset>
        )}
        <fieldset className="form-field form-field--full">
          <legend className="form-field__label">In-app notifications</legend>
          {[['leads', 'New leads and enquiries'], ['siteVisits', 'Site-visit requests and updates'], ['savedSearches', 'New matches for saved searches'], ['reviews', 'Replies and reviews']].map(([k, l]) => (
            <label key={k} className="check"><input type="checkbox" checked={prefs[k]} onChange={(e) => setPrefs({ ...prefs, [k]: e.target.checked })} /> {l}</label>
          ))}
          <span className="hint">Notifications appear under the bell icon.</span>
        </fieldset>
        <div className="form-field--full"><button className="btn btn--primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button></div>
      </form>

      <ActivitySharing />

      {user.hasRealEmail !== false && !user.email.endsWith('.local') && (
        <form
          className="card card--pad form-grid"
          style={{ marginTop: 16 }}
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const r = await changePassword(pw);
              setPw({ currentPassword: '', newPassword: '' });
              if (r?.user) updateUser(r);
              toast.show(r?.endedSessions ? `Password saved. Signed out of ${r.endedSessions} other device(s).` : 'Password saved.', 'success');
            } catch (err) {
              toast.show(errorMessage(err), 'error');
            }
          }}
        >
          <h2 className="form-field--full panel__title">{user.passwordSet ? 'Change password' : 'Set a password'}</h2>
          {!user.passwordSet && <p className="form-field--full small muted">You sign in with Google or a one-time code. Add a password to also sign in with your email and password.</p>}
          {user.passwordSet && <label className="form-field"><span className="form-field__label">Current password</span><input className="input" type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></label>}
          <label className="form-field"><span className="form-field__label">New password</span><input className="input" type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></label>
          <div className="form-field--full"><button className="btn btn--outline" type="submit">{user.passwordSet ? 'Update password' : 'Set password'}</button><span className="hint"> Other devices are signed out when the password changes.</span></div>
        </form>
      )}

      <Devices />
    </div>
  );
}
