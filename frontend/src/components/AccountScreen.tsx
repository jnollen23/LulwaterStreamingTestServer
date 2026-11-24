import { useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthContext';
import { AuthError } from '../auth/cognito';
import { startCheckout } from '../payments';
import { PAID_TIERS, TIERS, type Tier } from '../tiers';

type Checkout = { tier: Tier; state: 'checking' } | { tier: Tier; state: 'done' } | { tier: Tier; state: 'failed'; error: string };

/** Which sign-in form is showing while signed out. */
type Step = 'signin' | 'signup' | 'confirm' | 'forgot' | 'reset';

const MIN_PASSWORD = 8;

interface Props {
  /** Why the listener was sent here (e.g. from Add to playlist); null when they tapped the tab. */
  note: string | null;
}

/** Account: sign in (or create an account), the listener's plan, and the three subscriptions. */
export function AccountScreen({ note }: Props) {
  const auth = useAuth();
  const { user, tier } = auth;
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [subscribeNote, setSubscribeNote] = useState<string | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const subscribe = async (to: Tier) => {
    if (!user) {
      setSubscribeNote(`Sign in or create an account first, then you can subscribe to ${TIERS[to].name}.`);
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    setCheckout({ tier: to, state: 'checking' });
    const result = await startCheckout(to, auth.getToken);
    if (result.ok) {
      await auth.refreshAccount();
      setCheckout({ tier: result.tier, state: 'done' });
    } else {
      setCheckout({ tier: to, state: 'failed', error: result.error });
    }
  };

  return (
    <div className="screen page account">
      <h2>Account</h2>
      {note && <p className="warn">{note}</p>}

      {!auth.enabled ? (
        <p className="card-sub">Signing in isn't available right now. Free listening works without an account.</p>
      ) : user ? (
        <div className="card signed-in">
          <span className="card-sub">Signed in as</span>
          <b className="account-email">{user.email}</b>
        </div>
      ) : (
        <div ref={formRef}>
          {subscribeNote && <p className="warn">{subscribeNote}</p>}
          <SignInForms onSignedIn={() => setSubscribeNote(null)} />
        </div>
      )}

      <p className="card-sub">Your plan: <b className="plan-name">{TIERS[tier].name}</b></p>

      {PAID_TIERS.map((t) => {
        const info = TIERS[t];
        const current = t === tier;
        return (
          <div key={t} className={`card plan${current ? ' current' : ''}`}>
            <div className="plan-head"><b>{info.name}</b><span className="plan-price">${info.price}/month</span></div>
            <ul className="checks">{info.perks.map((perk) => <li key={perk}>{perk}</li>)}</ul>
            {current
              ? <div className="plan-badge">Your plan</div>
              : auth.enabled && <button className="primary-btn" onClick={() => subscribe(t)}>Subscribe to {info.name}</button>}
          </div>
        );
      })}

      <p className="card-sub">Free: {TIERS.free.perks.join(', ').toLowerCase()}.</p>
      {user && <button className="outline-btn" onClick={auth.logout}>Log out</button>}

      {checkout && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Payment">
          <div className="dialog checkout" aria-live="polite">
            {checkout.state === 'checking' && (
              <>
                <span className="spinner" aria-hidden="true" />
                <b>Checking payment…</b>
                <span className="card-sub">{TIERS[checkout.tier].name}, ${TIERS[checkout.tier].price}/month</span>
              </>
            )}
            {checkout.state === 'done' && (
              <>
                <span className="done-mark" aria-hidden="true">✓</span>
                <b>Great! You're subscribed.</b>
                <span className="card-sub">Your account is now <b className="plan-name">{TIERS[checkout.tier].name}</b>.</span>
                <button className="primary-btn" onClick={() => setCheckout(null)}>OK</button>
              </>
            )}
            {checkout.state === 'failed' && (
              <>
                <b>The payment didn't go through.</b>
                <span className="card-sub">{checkout.error}</span>
                <button className="primary-btn" onClick={() => setCheckout(null)}>OK</button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const TITLES: Record<Step, string> = {
  signin: 'Sign in',
  signup: 'Create an account',
  confirm: 'Check your email',
  forgot: 'Forgot password',
  reset: 'Choose a new password',
};

/** The signed-out forms. Big labelled fields, one thing per step, plain-language errors. */
function SignInForms({ onSignedIn }: { onSignedIn: () => void }) {
  const auth = useAuth();
  const [step, setStep] = useState<Step>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const goTo = (s: Step, message: string | null = null) => {
    setStep(s);
    setError(null);
    setInfo(message);
    setCode('');
    if (s === 'reset' || s === 'signup') setPassword('');
  };

  const run = (action: () => Promise<void>) => async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      if (err instanceof AuthError && err.code === 'NOT_CONFIRMED') {
        // Signed up earlier but never typed the code: send a fresh one and ask for it.
        await auth.resendCode(email).catch(() => {});
        goTo('confirm', `We've emailed a new code to ${email.trim()}.`);
      } else {
        setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const signIn = async () => {
    await auth.signIn(email, password);
    onSignedIn();
  };

  const submit = {
    signin: run(signIn),
    signup: run(async () => {
      if (password.length < MIN_PASSWORD) throw new Error(`The password needs at least ${MIN_PASSWORD} characters.`);
      await auth.signUp(email, password);
      goTo('confirm', `We've emailed a 6-digit code to ${email.trim()}.`);
    }),
    confirm: run(async () => {
      await auth.confirmSignUp(email, code);
      if (password) await signIn(); // just signed up: no need to type the password again
      else goTo('signin', 'Your account is ready. Please sign in.');
    }),
    forgot: run(async () => {
      await auth.forgotPassword(email);
      goTo('reset', `If there's an account for ${email.trim()}, we've emailed it a 6-digit code.`);
    }),
    reset: run(async () => {
      if (password.length < MIN_PASSWORD) throw new Error(`The password needs at least ${MIN_PASSWORD} characters.`);
      await auth.resetPassword(email, code, password);
      await signIn();
    }),
  }[step];

  const emailField = (
    <label className="field">
      <span>Email</span>
      <input type="email" autoComplete="email" inputMode="email" required value={email}
        onChange={(e) => setEmail(e.target.value)} disabled={busy} />
    </label>
  );
  const passwordField = (isNew: boolean) => (
    <>
      <label className="field">
        <span>{step === 'reset' ? 'New password' : 'Password'}</span>
        <input type={showPassword ? 'text' : 'password'} autoComplete={isNew ? 'new-password' : 'current-password'}
          required value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
        {isNew && <small className="card-sub">At least {MIN_PASSWORD} characters.</small>}
      </label>
      <label className="check-row">
        <input type="checkbox" checked={showPassword} onChange={(e) => setShowPassword(e.target.checked)} />
        Show password
      </label>
    </>
  );
  const codeField = (
    <label className="field">
      <span>6-digit code from the email</span>
      <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" required value={code}
        onChange={(e) => setCode(e.target.value)} disabled={busy} />
    </label>
  );

  return (
    <form className="card auth-form" onSubmit={submit}>
      <b className="auth-title">{TITLES[step]}</b>
      {info && <p className="card-sub" role="status">{info}</p>}

      {(step === 'signin' || step === 'signup' || step === 'forgot') && emailField}
      {(step === 'confirm' || step === 'reset') && codeField}
      {step === 'signin' && passwordField(false)}
      {(step === 'signup' || step === 'reset') && passwordField(true)}

      {error && <p className="auth-error" role="alert">{error}</p>}

      <button className="primary-btn" type="submit" disabled={busy}>
        {busy ? 'Please wait…' : {
          signin: 'Sign in', signup: 'Create account', confirm: 'Confirm', forgot: 'Email me a code', reset: 'Save and sign in',
        }[step]}
      </button>

      <div className="auth-links">
        {step === 'signin' && (
          <>
            <button type="button" className="link-btn" onClick={() => goTo('signup')}>New here? Create an account</button>
            <button type="button" className="link-btn" onClick={() => goTo('forgot')}>Forgot password?</button>
          </>
        )}
        {step === 'signup' && <button type="button" className="link-btn" onClick={() => goTo('signin')}>I already have an account</button>}
        {step === 'confirm' && (
          <button type="button" className="link-btn" disabled={busy}
            onClick={run(async () => { await auth.resendCode(email); setInfo(`We've sent a new code to ${email.trim()}.`); })}>
            Send a new code
          </button>
        )}
        {step === 'reset' && (
          <button type="button" className="link-btn" disabled={busy} onClick={run(async () => {
            await auth.forgotPassword(email);
            setInfo(`We've sent a new code to ${email.trim()}.`);
          })}>Send a new code</button>
        )}
        {step !== 'signin' && step !== 'signup' && (
          <button type="button" className="link-btn" onClick={() => goTo('signin')}>Back to sign in</button>
        )}
      </div>
    </form>
  );
}
