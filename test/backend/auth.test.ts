import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getUser, resetVerifierForTests } from '../../backend/shared/auth.js';

vi.mock('aws-jwt-verify', () => ({ CognitoJwtVerifier: { create: vi.fn() } }));

const verify = vi.fn();
const event = (authorization?: string) =>
  ({ headers: authorization ? { authorization } : {} }) as unknown as APIGatewayProxyEventV2;

beforeEach(() => {
  resetVerifierForTests();
  vi.stubEnv('USER_POOL_ID', 'us-east-2_pool');
  vi.stubEnv('USER_POOL_CLIENT_ID', 'client');
  verify.mockReset();
  vi.mocked(CognitoJwtVerifier.create).mockReturnValue({ verify } as never);
});

describe('getUser', () => {
  it('is anonymous without a bearer token', async () => {
    expect(await getUser(event())).toBeNull();
    expect(await getUser(event('Basic abc'))).toBeNull();
    expect(verify).not.toHaveBeenCalled();
  });

  it('checks ID tokens for this pool and app', async () => {
    verify.mockResolvedValue({ sub: 'u1', email: 'pat@example.com' });
    expect(await getUser(event('Bearer tok'))).toEqual({ id: 'u1', email: 'pat@example.com', groups: undefined });
    expect(verify).toHaveBeenCalledWith('tok');
    expect(CognitoJwtVerifier.create).toHaveBeenCalledWith({ userPoolId: 'us-east-2_pool', clientId: 'client', tokenUse: 'id' });
  });

  it('passes on Cognito groups', async () => {
    verify.mockResolvedValue({ sub: 'u1', 'cognito:groups': ['admin'] });
    expect((await getUser(event('Bearer tok')))?.groups).toEqual(['admin']);
  });

  it('treats an expired or forged token as anonymous', async () => {
    verify.mockRejectedValue(new Error('Token expired'));
    expect(await getUser(event('Bearer tok'))).toBeNull();
  });

  it('is anonymous when the site was deployed without accounts', async () => {
    vi.stubEnv('USER_POOL_ID', '');
    expect(await getUser(event('Bearer tok'))).toBeNull();
    expect(CognitoJwtVerifier.create).not.toHaveBeenCalled();
  });
});
