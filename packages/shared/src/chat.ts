import { z } from 'zod';
import type { Ref } from './auth.js';
import type { Role } from './roles.js';

/** Longest chat message, in characters. */
export const CHAT_MESSAGE_MAX = 2000;
/** How many of the latest messages a chat loads at once. */
export const CHAT_PAGE = 200;

/** One message in the chat on a claim or advance. */
export interface ChatMessage {
  id: number;
  author: Ref;
  /** The role the author wrote in, e.g. accounts. */
  authorRole: Role;
  body: string;
  createdAt: string;
}

/** The chat on a claim or advance, oldest message first. */
export interface ChatThread {
  messages: ChatMessage[];
  /** False until the claim or advance has been submitted. */
  canPost: boolean;
}

export const postChatMessageSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, 'Write a message')
    .max(CHAT_MESSAGE_MAX, `Keep it under ${CHAT_MESSAGE_MAX} characters`),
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
  lastMessage: { body: string; author: Ref; createdAt: string } | null;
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
