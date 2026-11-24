import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { User } from './auth.js';
import type { Tier } from './plays.js';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});
const TABLE = () => process.env.ACCOUNTS_TABLE!;

/**
 * One row per listener account, keyed by the Cognito user id (`sub`). Cognito holds the email and password;
 * this table holds what the site decides: the plan. Later: the payment provider's customer id (written by its
 * webhook), playlists and favorites. Free listening has no row: anonymous listeners never touch this table.
 */
export interface Account {
  userId: string;
  email?: string;
  tier: Tier;
  createdAt: string;
  updatedAt?: string;
}

export const TIERS: readonly Tier[] = ['free', 'basic', 'premium', 'corporate'];
export const isTier = (v: unknown): v is Tier => typeof v === 'string' && (TIERS as readonly string[]).includes(v);

/** The listener's account, created on Free the first time they're seen (right after their first sign-in). */
export async function getOrCreateAccount(user: User): Promise<Account> {
  const found = (await db.send(new GetCommand({ TableName: TABLE(), Key: { userId: user.id } }))).Item as Account | undefined;
  if (found) {
    if (user.email && found.email !== user.email) {
      // Email changed in Cognito: keep the copy here current (it's what an admin searches by).
      await db.send(new UpdateCommand({
        TableName: TABLE(), Key: { userId: user.id },
        UpdateExpression: 'SET email = :e', ExpressionAttributeValues: { ':e': user.email },
      }));
      return { ...found, email: user.email };
    }
    return found;
  }
  const account: Account = { userId: user.id, email: user.email, tier: 'free', createdAt: new Date().toISOString() };
  try {
    await db.send(new PutCommand({
      TableName: TABLE(), Item: account, ConditionExpression: 'attribute_not_exists(userId)',
    }));
    return account;
  } catch (err) {
    // Two first requests at once: the other one created it, so read theirs.
    if ((err as Error).name !== 'ConditionalCheckFailedException') throw err;
    return (await db.send(new GetCommand({ TableName: TABLE(), Key: { userId: user.id } }))).Item as Account;
  }
}

/** The plan a request streams under: anonymous listeners are always Free. */
export async function tierOf(user: User | null): Promise<Tier> {
  return user ? (await getOrCreateAccount(user)).tier : 'free';
}

/** Changes a listener's plan. TODO(payments): the payment provider's webhook calls this once it exists. */
export async function setTier(user: User, tier: Tier): Promise<Account> {
  const account = await getOrCreateAccount(user);
  const updatedAt = new Date().toISOString();
  await db.send(new UpdateCommand({
    TableName: TABLE(), Key: { userId: user.id },
    UpdateExpression: 'SET tier = :t, updatedAt = :u', ExpressionAttributeValues: { ':t': tier, ':u': updatedAt },
  }));
  return { ...account, tier, updatedAt };
}
