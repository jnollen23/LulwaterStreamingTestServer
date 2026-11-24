/**
 * The few Cognito calls the Account screen needs, sent straight from the browser to Cognito over HTTPS.
 * (Plain fetch instead of the Amplify library: Amplify keeps sign-ins in local storage, which the client doesn't want.)
 * Each call is one POST to the regional endpoint; errors come back as { __type, message }.
 */

export interface AuthConfig {
  region: string;
  userPoolId: string;
  clientId: string;
}

export interface Tokens {
  idToken: string;
  refreshToken: string;
  /** Epoch ms when the ID token stops working. */
  expiresAt: number;
}

/** What went wrong, in words for the listener. `code` lets the screen react (e.g. NOT_CONFIRMED -> ask for the code). */
export class AuthError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const MESSAGES: Record<string, string> = {
  NotAuthorizedException: 'Wrong email or password.',
  UserNotFoundException: 'Wrong email or password.',
  UsernameExistsException: 'There is already an account with this email. Try signing in instead.',
  UserNotConfirmedException: 'Please enter the code we emailed you to finish setting up your account.',
  CodeMismatchException: "That code isn't right. Check the email and try again.",
  ExpiredCodeException: 'That code has expired. Tap "Send a new code".',
  InvalidPasswordException: 'The password needs at least 8 characters.',
  LimitExceededException: 'Too many tries. Please wait a few minutes and try again.',
  TooManyRequestsException: 'Too many tries. Please wait a few minutes and try again.',
  TooManyFailedAttemptsException: 'Too many tries. Please wait a few minutes and try again.',
  CodeDeliveryFailureException: "We couldn't send the email. Check the address and try again.",
};

/** Short codes the screens check for. */
const CODES: Record<string, string> = { UserNotConfirmedException: 'NOT_CONFIRMED' };

export interface CognitoApi {
  signUp(email: string, password: string): Promise<void>;
  confirmSignUp(email: string, code: string): Promise<void>;
  resendCode(email: string): Promise<void>;
  signIn(email: string, password: string): Promise<Tokens>;
  refresh(refreshToken: string): Promise<Tokens>;
  forgotPassword(email: string): Promise<void>;
  resetPassword(email: string, code: string, password: string): Promise<void>;
  signOut(refreshToken: string): Promise<void>;
}

const clean = (email: string) => email.trim().toLowerCase();

export function cognitoApi(config: AuthConfig): CognitoApi {
  async function call<T>(action: string, body: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`https://cognito-idp.${config.region}.amazonaws.com/`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-amz-json-1.1',
          'x-amz-target': `AWSCognitoIdentityProviderService.${action}`,
        },
        body: JSON.stringify({ ClientId: config.clientId, ...body }),
      });
    } catch {
      throw new AuthError('NETWORK', "Couldn't reach the sign-in service. Check your internet connection.");
    }
    const data = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) {
      const type = String(data.__type ?? '').split('#').pop() ?? '';
      const message = MESSAGES[type] ?? (typeof data.message === 'string' ? data.message : 'Something went wrong. Please try again.');
      throw new AuthError(CODES[type] ?? type, message);
    }
    return data as T;
  }

  type AuthResult = { AuthenticationResult?: { IdToken: string; RefreshToken?: string; ExpiresIn: number } };
  const tokens = (r: AuthResult, keepRefresh?: string): Tokens => {
    const a = r.AuthenticationResult;
    if (!a) throw new AuthError('UNEXPECTED', 'Sign-in needs an extra step this site does not support yet.');
    return { idToken: a.IdToken, refreshToken: a.RefreshToken ?? keepRefresh ?? '', expiresAt: Date.now() + a.ExpiresIn * 1000 };
  };

  return {
    async signUp(email, password) {
      await call('SignUp', { Username: clean(email), Password: password, UserAttributes: [{ Name: 'email', Value: clean(email) }] });
    },
    async confirmSignUp(email, code) {
      await call('ConfirmSignUp', { Username: clean(email), ConfirmationCode: code.trim() });
    },
    async resendCode(email) {
      await call('ResendConfirmationCode', { Username: clean(email) });
    },
    async signIn(email, password) {
      return tokens(await call<AuthResult>('InitiateAuth', {
        AuthFlow: 'USER_PASSWORD_AUTH', AuthParameters: { USERNAME: clean(email), PASSWORD: password },
      }));
    },
    async refresh(refreshToken) {
      return tokens(await call<AuthResult>('InitiateAuth', {
        AuthFlow: 'REFRESH_TOKEN_AUTH', AuthParameters: { REFRESH_TOKEN: refreshToken },
      }), refreshToken);
    },
    async forgotPassword(email) {
      await call('ForgotPassword', { Username: clean(email) });
    },
    async resetPassword(email, code, password) {
      await call('ConfirmForgotPassword', { Username: clean(email), ConfirmationCode: code.trim(), Password: password });
    },
    async signOut(refreshToken) {
      await call('RevokeToken', { Token: refreshToken });
    },
  };
}

/** The claims inside a token (no checking here: the API verifies every token it receives). */
export function decodeToken(token: string): Record<string, unknown> {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
  } catch {
    return {};
  }
}
