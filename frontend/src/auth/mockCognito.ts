import type { Tier } from '../tiers';
import { AuthError, type CognitoApi, type Tokens } from './cognito';

/**
 * Pretend Cognito + account plans for `npm run dev:mock`. Everything lives in memory; the email code is always
 * 123456. Only loaded in mock mode, so none of this reaches the real site.
 */
export const MOCK_CODE = '123456';

interface MockUser { password: string; confirmed: boolean; tier: Tier }
const users = new Map<string, MockUser>();
const clean = (email: string) => email.trim().toLowerCase();
const wait = () => new Promise((r) => setTimeout(r, 300));

function token(email: string): Tokens {
  const payload = btoa(JSON.stringify({ sub: `mock-${email}`, email }));
  return { idToken: `mock.${payload}.sig`, refreshToken: `refresh:${email}`, expiresAt: Date.now() + 60 * 60 * 1000 };
}

function checkCode(code: string) {
  if (code.trim() !== MOCK_CODE) throw new AuthError('CodeMismatchException', `That code isn't right. (Mock mode: the code is ${MOCK_CODE}.)`);
}

export const mockCognito: CognitoApi = {
  async signUp(email, password) {
    await wait();
    if (users.has(clean(email))) throw new AuthError('UsernameExistsException', 'There is already an account with this email. Try signing in instead.');
    if (password.length < 8) throw new AuthError('InvalidPasswordException', 'The password needs at least 8 characters.');
    users.set(clean(email), { password, confirmed: false, tier: 'free' });
  },
  async confirmSignUp(email, code) {
    await wait();
    checkCode(code);
    const u = users.get(clean(email));
    if (u) u.confirmed = true;
  },
  async resendCode() { await wait(); },
  async signIn(email, password) {
    await wait();
    const u = users.get(clean(email));
    if (!u || u.password !== password) throw new AuthError('NotAuthorizedException', 'Wrong email or password.');
    if (!u.confirmed) throw new AuthError('NOT_CONFIRMED', 'Please enter the code we emailed you to finish setting up your account.');
    return token(clean(email));
  },
  async refresh(refreshToken) { return token(refreshToken.replace(/^refresh:/, '')); },
  async forgotPassword() { await wait(); },
  async resetPassword(email, code, password) {
    await wait();
    checkCode(code);
    const u = users.get(clean(email));
    if (u) u.password = password;
  },
  async signOut() {},
};

/** Mock GET /api/me and POST /api/me/plan, keyed by the email inside the mock token. */
export function mockMe(email: string | undefined, setTo?: Tier): { user: { id: string; email?: string } | null; tier: Tier } {
  const u = email ? users.get(email) : undefined;
  if (!email || !u) return { user: null, tier: 'free' };
  if (setTo) u.tier = setTo;
  return { user: { id: `mock-${email}`, email }, tier: u.tier };
}
