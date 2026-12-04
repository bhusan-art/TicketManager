import type {
  ChatKeyAccess,
  ChatKeyTarget,
  ChatPendingShares,
  ChatTeamKey,
} from '@ticketmanager/shared';
import { useEffect } from 'react';
import { ApiError, apiGet, apiPost } from './api';
import {
  cryptoAvailable,
  importTeamPrivate,
  newChatKey,
  newDeviceKeys,
  newTeamKeys,
  unwrap,
  wrapFor,
} from './chatCrypto';

/*
 * This device's chat keys. The device key pair lives in IndexedDB, one per signed-in person, and
 * the private key cannot be exported. Chat and team keys are fetched wrapped from the server and
 * only ever unwrapped in memory.
 */

export interface ChatDevice {
  id: string;
  privateKey: CryptoKey;
  publicKey: string;
}

const DB_NAME = 'ticketmanager-chat';
const STORE = 'devices';
/** Used when IndexedDB isn't there (some private windows, tests): keys last until reload. */
const memory = new Map<string, ChatDevice>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function loadDevice(userId: string): Promise<ChatDevice | null> {
  const db = await openDb();
  if (!db) return memory.get(userId) ?? null;
  return new Promise((resolve) => {
    const req = db.transaction(STORE).objectStore(STORE).get(userId);
    req.onsuccess = () => resolve((req.result as ChatDevice | undefined) ?? null);
    req.onerror = () => resolve(null);
  });
}

async function saveDevice(userId: string, device: ChatDevice) {
  const db = await openDb();
  if (!db) {
    memory.set(userId, device);
    return;
  }
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(device, userId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => {
      memory.set(userId, device);
      resolve();
    };
  });
}

function deviceLabel() {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const app = /TicketManagerAndroid|; wv\)/.test(ua)
    ? 'Android app'
    : /Electron/.test(ua)
      ? 'Windows app'
      : /Edg\//.test(ua)
        ? 'Edge'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Firefox\//.test(ua)
            ? 'Firefox'
            : /Safari\//.test(ua)
              ? 'Safari'
              : 'Browser';
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS/.test(ua)
          ? 'Mac'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${app} on ${os}` : app;
}

const devices = new Map<string, Promise<ChatDevice>>();

async function setUpDevice(userId: string): Promise<ChatDevice> {
  const stored = await loadDevice(userId);
  if (stored) {
    try {
      await apiGet(`/chat-keys/devices/${stored.id}`);
      return stored;
    } catch (err) {
      // Anything but "not registered" (offline, server busy): keep using it.
      if (!(err instanceof ApiError && err.status === 404)) return stored;
    }
  }
  const keys = await newDeviceKeys();
  const { id } = await apiPost<{ id: string }>('/chat-keys/devices', {
    publicKey: keys.publicKey,
    label: deviceLabel(),
  });
  const device = { id, ...keys };
  await saveDevice(userId, device);
  return device;
}

/** This device's chat keys for the signed-in person, registering them the first time. */
export function chatDevice(userId: string): Promise<ChatDevice> {
  let p = devices.get(userId);
  if (!p) {
    p = setUpDevice(userId);
    devices.set(userId, p);
    p.catch(() => devices.delete(userId));
  }
  return p;
}

const chatKeyCache = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
const teamKeyCache = new Map<string, Promise<{ bytes: Uint8Array<ArrayBuffer>; key: CryptoKey }>>();

function openTeamKey(device: ChatDevice, teamWrapped: string) {
  const cacheKey = `${device.id}:${teamWrapped}`;
  let p = teamKeyCache.get(cacheKey);
  if (!p) {
    p = unwrap(device.privateKey, teamWrapped).then(async (bytes) => ({
      bytes,
      key: await importTeamPrivate(bytes),
    }));
    teamKeyCache.set(cacheKey, p);
    p.catch(() => teamKeyCache.delete(cacheKey));
  }
  return p;
}

/** Unwraps a chat key with this device's key, directly or through a team key. */
export function openChatKey(device: ChatDevice, access: ChatKeyAccess) {
  const cacheKey = `${device.id}:${access.keyId}`;
  let p = chatKeyCache.get(cacheKey);
  if (!p) {
    p =
      access.via === 'device'
        ? unwrap(device.privateKey, access.wrapped)
        : openTeamKey(device, access.teamWrapped).then((t) => unwrap(t.key, access.wrapped));
    chatKeyCache.set(cacheKey, p);
    p.catch(() => chatKeyCache.delete(cacheKey));
  }
  return p;
}

async function wrapForAll(secret: Uint8Array<ArrayBuffer>, targets: ChatKeyTarget[]) {
  return Promise.all(
    targets.map(async (t) => ({
      deviceId: t.deviceId,
      team: t.team,
      wrapped: await wrapFor(t.publicKey, secret),
    })),
  );
}

/**
 * Starts a chat's key, wrapped for everyone in the chat and for the Accounts and Director teams.
 * Returns false when someone else started it first; reload the chat to pick theirs up.
 */
export async function createChatKey(path: string, device: ChatDevice): Promise<boolean> {
  const targets = await apiGet<ChatKeyTarget[]>(`${path}/chat/recipients`);
  if (!targets.some((t) => t.deviceId === device.id)) {
    targets.push({ deviceId: device.id, publicKey: device.publicKey });
  }
  const key = newChatKey();
  try {
    const { id } = await apiPost<{ id: string }>(`${path}/chat/key`, {
      device: device.id,
      shares: await wrapForAll(key, targets),
    });
    chatKeyCache.set(`${device.id}:${id}`, Promise.resolve(key));
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) return false;
    throw err;
  }
}

/** Creates the team key for any team of the caller's that has none yet. */
async function setUpTeams(device: ChatDevice) {
  const teams = await apiGet<ChatTeamKey[]>(`/chat-keys/teams?device=${device.id}`);
  for (const t of teams) {
    if (t.publicKey) continue;
    const keys = await newTeamKeys();
    try {
      await apiPost(`/chat-keys/teams/${t.team}`, {
        device: device.id,
        publicKey: keys.publicKey,
        wrapped: await wrapFor(device.publicKey, keys.privateBytes as Uint8Array<ArrayBuffer>),
      });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 409)) throw err;
    }
  }
}

/**
 * Passes keys this device holds on to people's other devices, new devices and new team members,
 * so they can read chats too. Runs in the background while the app is open.
 */
export async function shareChatKeys(userId: string) {
  if (!cryptoAvailable()) return;
  const device = await chatDevice(userId);
  await setUpTeams(device);
  const pending = await apiGet<ChatPendingShares>(`/chat-keys/pending?device=${device.id}`);
  if (pending.teams.length === 0 && pending.chats.length === 0) return;

  const teams = await Promise.all(
    pending.teams.map(async (t) => {
      const { bytes } = await openTeamKey(device, t.access);
      return (await wrapForAll(bytes, t.devices)).map((s) => ({
        team: t.team,
        deviceId: s.deviceId!,
        wrapped: s.wrapped,
      }));
    }),
  );
  const chats = await Promise.all(
    pending.chats.map(async (c) => {
      try {
        const key = await openChatKey(device, c.access);
        return (await wrapForAll(key, c.targets)).map((s) => ({ keyId: c.access.keyId, ...s }));
      } catch {
        return []; // A key this device can't open is skipped, not fatal.
      }
    }),
  );
  await apiPost('/chat-keys/shares', {
    device: device.id,
    teams: teams.flat(),
    chats: chats.flat(),
  });
}

/** How often the app passes on keys while it is open, in ms. */
export const KEY_SHARE_MS = 60_000;

/** Keeps passing chat keys on in the background while the app is open and visible. */
export function useChatKeySharing(userId: string) {
  useEffect(() => {
    if (!cryptoAvailable()) return;
    let running = false;
    const run = () => {
      if (running || document.visibilityState === 'hidden') return;
      running = true;
      shareChatKeys(userId)
        .catch(() => {}) // Tried again on the next tick.
        .finally(() => (running = false));
    };
    const first = window.setTimeout(run, 1500);
    const timer = window.setInterval(run, KEY_SHARE_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [userId]);
}

/** For tests: forget cached devices and keys. */
export function resetChatKeys() {
  devices.clear();
  chatKeyCache.clear();
  teamKeyCache.clear();
  memory.clear();
}
