import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { getOrCreateAccount, isTier, setTier, tierOf } from '../../backend/shared/accounts.js';

const ddb = mockClient(DynamoDBDocumentClient);
const USER = { id: 'u1', email: 'pat@example.com' };
const existing = { userId: 'u1', email: 'pat@example.com', tier: 'premium', createdAt: '2026-11-01T00:00:00Z' };

beforeEach(() => { ddb.reset(); });

describe('getOrCreateAccount', () => {
  it('returns the stored account', async () => {
    ddb.on(GetCommand).resolves({ Item: existing });
    expect(await getOrCreateAccount(USER)).toEqual(existing);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('creates a Free account the first time, without overwriting one made meanwhile', async () => {
    ddb.on(GetCommand).resolves({});
    const account = await getOrCreateAccount(USER);
    expect(account).toMatchObject({ userId: 'u1', email: 'pat@example.com', tier: 'free' });
    const put = ddb.commandCalls(PutCommand)[0].args[0].input;
    expect(put.ConditionExpression).toBe('attribute_not_exists(userId)');
    expect(put.Item).toMatchObject({ userId: 'u1', tier: 'free' });
  });

  it("uses the other request's account when two first requests race", async () => {
    ddb.on(GetCommand).resolvesOnce({}).resolves({ Item: existing });
    ddb.on(PutCommand).rejects(Object.assign(new Error('exists'), { name: 'ConditionalCheckFailedException' }));
    expect(await getOrCreateAccount(USER)).toEqual(existing);
  });

  it('keeps the stored email in step with Cognito', async () => {
    ddb.on(GetCommand).resolves({ Item: existing });
    const account = await getOrCreateAccount({ id: 'u1', email: 'new@example.com' });
    expect(account.email).toBe('new@example.com');
    expect(ddb.commandCalls(UpdateCommand)[0].args[0].input.ExpressionAttributeValues).toEqual({ ':e': 'new@example.com' });
  });
});

describe('tierOf', () => {
  it('is Free for anonymous listeners and never reads the table', async () => {
    expect(await tierOf(null)).toBe('free');
    expect(ddb.calls()).toHaveLength(0);
  });

  it("is the account's plan for a signed-in listener", async () => {
    ddb.on(GetCommand).resolves({ Item: existing });
    expect(await tierOf(USER)).toBe('premium');
  });
});

describe('setTier', () => {
  it('writes the new plan', async () => {
    ddb.on(GetCommand).resolves({ Item: existing });
    const account = await setTier(USER, 'corporate');
    expect(account.tier).toBe('corporate');
    const update = ddb.commandCalls(UpdateCommand)[0].args[0].input;
    expect(update.Key).toEqual({ userId: 'u1' });
    expect(update.ExpressionAttributeValues?.[':t']).toBe('corporate');
  });
});

describe('isTier', () => {
  it('accepts only the four plans', () => {
    expect(['free', 'basic', 'premium', 'corporate'].every(isTier)).toBe(true);
    expect(isTier('gold')).toBe(false);
    expect(isTier(undefined)).toBe(false);
  });
});
