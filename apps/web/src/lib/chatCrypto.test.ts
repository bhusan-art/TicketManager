import { describe, expect, it } from 'vitest';
import {
  decryptMessage,
  encryptMessage,
  importTeamPrivate,
  newChatKey,
  newDeviceKeys,
  newTeamKeys,
  unwrap,
  wrapFor,
} from './chatCrypto';

describe('chat encryption', () => {
  it('wraps a chat key for a device, and only that device can open it', async () => {
    const rahul = await newDeviceKeys();
    const neha = await newDeviceKeys();
    const key = newChatKey();
    const wrapped = await wrapFor(rahul.publicKey, key);
    expect(await unwrap(rahul.privateKey, wrapped)).toEqual(key);
    await expect(unwrap(neha.privateKey, wrapped)).rejects.toThrow();
  });

  it('reaches a team member through the team key', async () => {
    const team = await newTeamKeys();
    const member = await newDeviceKeys();
    const key = newChatKey();
    const forTeam = await wrapFor(team.publicKey, key);
    const teamForMember = await wrapFor(
      member.publicKey,
      team.privateBytes as Uint8Array<ArrayBuffer>,
    );
    const teamKey = await importTeamPrivate(await unwrap(member.privateKey, teamForMember));
    expect(await unwrap(teamKey, forTeam)).toEqual(key);
  });

  it('scrambles messages, and a message cannot be moved to another chat', async () => {
    const key = newChatKey();
    const body = await encryptMessage(key, 'k1', 'Please share the hotel bill ₹ 1,200');
    expect(body).not.toContain('hotel');
    expect(await decryptMessage(key, 'k1', body)).toBe('Please share the hotel bill ₹ 1,200');
    await expect(decryptMessage(key, 'k2', body)).rejects.toThrow();
    await expect(decryptMessage(newChatKey(), 'k1', body)).rejects.toThrow();
  });

  it('keeps device private keys non-extractable', async () => {
    const { privateKey } = await newDeviceKeys();
    expect(privateKey.extractable).toBe(false);
  });
});
