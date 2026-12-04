import { z } from 'zod';
import type { Ref } from './auth.js';
import type { Role } from './roles.js';

/** Longest chat message, in characters. */
export const CHAT_MESSAGE_MAX = 2000;
/** How many of the latest messages a chat loads at once. */
export const CHAT_PAGE = 200;
/** A scrambled message: 4 bytes per character at most, plus IV and tag. */
export const CHAT_CIPHERTEXT_MAX = Math.ceil(((CHAT_MESSAGE_MAX * 4 + 64) * 4) / 3) + 32;

/** One message in the chat on a claim or advance. */
export interface ChatMessage {
  id: number;
  author: Ref;
  /** The role the author wrote in, e.g. accounts. */
  authorRole: Role;
  /** Scrambled text when keyId is set; plain text for messages sent before encryption. */
  body: string;
  /** The chat key it was encrypted with, or null for an old unencrypted message. */
  keyId: string | null;
  createdAt: string;
}

/** The chat on a claim or advance, oldest message first. */
export interface ChatThread {
  messages: ChatMessage[];
  /** False until the claim or advance has been submitted. */
  canPost: boolean;
  /** Whether the chat has a key yet; the first message creates it. */
  hasKey: boolean;
  /** How the reader's device opens the key; null when it has no copy yet. */
  key: ChatKeyAccess | null;
}

/** A new message, encrypted in the sender's browser. */
export const postChatMessageSchema = z.object({
  keyId: z.uuid(),
  body: z
    .string()
    .min(1, 'Write a message')
    .max(CHAT_CIPHERTEXT_MAX, `Keep it under ${CHAT_MESSAGE_MAX} characters`)
    .regex(/^[A-Za-z0-9_\-.]+$/, 'Messages must be encrypted'),
});

export const chatQuerySchema = z.object({
  /** Only messages newer than this id, for polling. */
  after: z.coerce.number().int().min(0).optional(),
});

/** One claim or advance in the chat panel: who it belongs to and the latest message on it. */
export interface ChatConversation {
  kind: 'voucher' | 'advance';
  id: string;
  /** EXP-2026-00001 or ADV-2026-00001. */
  number: string | null;
  purpose: string | null;
  employee: Ref;
  lastMessage: { body: string; keyId: string | null; author: Ref; createdAt: string } | null;
  /** How the reader's device opens the chat key, to show the last message. */
  key: ChatKeyAccess | null;
  /** True while the reader has an unread chat notification on it. */
  unread: boolean;
  /** The latest message, or when it was submitted if nobody has written yet. */
  activityAt: string;
}

/** The chat panel's list, most recent conversation first. */
export interface ChatInbox {
  conversations: ChatConversation[];
  /** How many conversations have unread messages. */
  unread: number;
}

/** How many conversations the chat panel lists at most. */
export const CHAT_INBOX_LIMIT = 40;

/*
 * End-to-end encryption. Every browser or app install has its own key pair; its private key never
 * leaves the device. Each chat has one random key, wrapped (encrypted) separately for every device
 * of everyone in the chat, and for the Accounts and Director teams, whose own team key is wrapped
 * for each member's devices. The server only ever stores public keys, wrapped keys and scrambled
 * messages. Keys and ciphertext travel as base64url text.
 */

/** Teams that share one key, so new members can read chats started before they joined. */
export const CHAT_TEAMS = ['accounts', 'director'] as const;
export type ChatTeam = (typeof CHAT_TEAMS)[number];

/** Base64url text, as the keys and scrambled messages are sent. */
const b64 = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_\-.]+$/, 'Not a valid key');

/** A P-256 public key, raw and base64url encoded (65 bytes). */
export const chatPublicKeySchema = b64(120);
/** A key wrapped for one device or team: ephemeral key, IV and ciphertext. */
export const chatWrappedKeySchema = b64(1200);

export const registerChatDeviceSchema = z.object({
  publicKey: chatPublicKeySchema,
  /** e.g. "Chrome on Windows", so people can tell their devices apart. */
  label: z.string().trim().max(120).optional(),
});

/** How the reader's device gets at a chat's key. */
export type ChatKeyAccess =
  | { keyId: string; via: 'device'; wrapped: string }
  | {
      keyId: string;
      via: 'team';
      team: ChatTeam;
      /** The team's private key, wrapped for the reader's device. */
      teamWrapped: string;
      /** The chat key, wrapped for the team. */
      wrapped: string;
    };

/** A device or team a key should be wrapped for. */
export interface ChatKeyTarget {
  deviceId?: string;
  team?: ChatTeam;
  publicKey: string;
}

/** One wrapped copy of a key, for a device or a team. */
export const chatShareSchema = z
  .object({
    deviceId: z.uuid().optional(),
    team: z.enum(CHAT_TEAMS).optional(),
    wrapped: chatWrappedKeySchema,
  })
  .refine((s) => !!s.deviceId !== !!s.team, 'Share with a device or a team');

/** POST /vouchers/:id/chat/key: start the chat's key, wrapped for everyone in it. */
export const createChatKeySchema = z.object({
  device: z.uuid(),
  shares: z.array(chatShareSchema).min(1).max(500),
});

/** POST /chat-keys/teams/:team: the first member creates the team key. */
export const createChatTeamSchema = z.object({
  device: z.uuid(),
  publicKey: chatPublicKeySchema,
  /** The team's private key, wrapped for the creator's device. */
  wrapped: chatWrappedKeySchema,
});

/** POST /chat-keys/shares: pass keys on to devices and teams that don't have them yet. */
export const chatSharesSchema = z.object({
  device: z.uuid(),
  teams: z
    .array(
      z.object({ team: z.enum(CHAT_TEAMS), deviceId: z.uuid(), wrapped: chatWrappedKeySchema }),
    )
    .max(500)
    .default([]),
  chats: z
    .array(z.object({ keyId: z.uuid() }).and(chatShareSchema))
    .max(2000)
    .default([]),
});

/** GET /chat-keys/teams: the teams the caller belongs to. */
export interface ChatTeamKey {
  team: ChatTeam;
  /** Null until a member's app creates the team key. */
  publicKey: string | null;
  /** The team's private key for the caller's device, or null until a teammate shares it. */
  wrapped: string | null;
}

/** GET /chat-keys/pending: keys the caller's device can pass on. */
export interface ChatPendingShares {
  teams: { team: ChatTeam; access: string; devices: ChatKeyTarget[] }[];
  chats: { access: ChatKeyAccess; targets: ChatKeyTarget[] }[];
}

export const chatDeviceQuerySchema = z.object({ device: z.uuid().optional() });
