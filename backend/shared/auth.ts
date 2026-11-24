import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { CognitoJwtVerifier } from 'aws-jwt-verify';

export interface User {
  id: string;
  email?: string;
  groups?: string[];
}

type Verifier = { verify: (token: string) => Promise<Record<string, unknown>> };
let verifier: Verifier | null | undefined;

/** Checks Cognito ID tokens. Built once per Lambda container; it downloads and caches the pool's public keys. */
function getVerifier(): Verifier | null {
  if (verifier !== undefined) return verifier;
  const userPoolId = process.env.USER_POOL_ID;
  const clientId = process.env.USER_POOL_CLIENT_ID;
  verifier = userPoolId && clientId
    ? CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: 'id' }) as unknown as Verifier
    : null;
  return verifier;
}

/**
 * The signed-in listener, or null for anonymous (free) listening.
 *
 * The website sends the Cognito ID token as `Authorization: Bearer <token>`. A missing, expired or forged token
 * just means anonymous: free listening never needs an account, and the website refreshes its token on its own.
 * Routes marked `requireAuth: true` in api/routes.ts reject anonymous callers with 401.
 */
export async function getUser(event: APIGatewayProxyEventV2): Promise<User | null> {
  const header = event.headers?.authorization ?? event.headers?.Authorization;
  const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const v = token && getVerifier();
  if (!token || !v) return null;
  try {
    const claims = await v.verify(token);
    const groups = claims['cognito:groups'];
    return {
      id: String(claims.sub),
      email: typeof claims.email === 'string' ? claims.email : undefined,
      groups: Array.isArray(groups) ? groups.map(String) : undefined,
    };
  } catch {
    return null;
  }
}

/** Test hook: forget the cached verifier so new env vars / mocks take effect. */
export function resetVerifierForTests(): void {
  verifier = undefined;
}
