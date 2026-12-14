// Magic Link Service
// Handles generation and validation of magic links stored in KV

import { HttpError } from '../http.ts';
import { Env, MagicLinkData, MagicLinkMode } from '../types';
import { generateMagicLinkCode } from '../utils';

const THIRTY_DAYS_SECONDS = 30 * 24 * 60 * 60; // 30 days in seconds

export interface MagicLinkCodes {
  owner: string;
  viewer: string;
  taker: string;
}

/**
 * Allocate three unused magic link codes. Fails closed if KV already holds a candidate.
 */
export async function allocateMagicLinks(env: Env): Promise<MagicLinkCodes> {
  const codes = new Set<string>();
  while (codes.size < 3) {
    codes.add(await allocateCode(env));
  }

  const [owner, viewer, taker] = [...codes];
  return { owner, viewer, taker };
}

async function allocateCode(env: Env): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateMagicLinkCode();
    const existing = await env.MAGIC_LINKS.get(code);
    if (!existing) return code;
  }

  throw new HttpError('Could not allocate a magic link', 500);
}

/**
 * Persist magic links after the poll row exists.
 * Rolls back any keys written in this call if a later write fails.
 */
export async function storeMagicLinks(env: Env, pollId: string, codes: MagicLinkCodes): Promise<void> {
  const entries = Object.entries(codes) as [MagicLinkMode, string][];
  const written: string[] = [];

  try {
    for (const [mode, code] of entries) {
      const existing = await env.MAGIC_LINKS.get(code);
      if (existing) {
        throw new HttpError('Could not allocate a magic link', 500);
      }

      const linkData: MagicLinkData = {
        pollId,
        mode,
        createdAt: Date.now(),
      };

      await env.MAGIC_LINKS.put(code, JSON.stringify(linkData), {
        expirationTtl: THIRTY_DAYS_SECONDS,
      });
      written.push(code);
    }
  } catch (error) {
    await deleteMagicLinks(env, written);
    throw error;
  }
}

/**
 * Validate a magic link code and return poll ID and mode
 */
export async function validateMagicLink(
  env: Env,
  code: string
): Promise<MagicLinkData | null> {
  if (!code) return null;

  const data = await env.MAGIC_LINKS.get(code);
  if (!data) return null;

  try {
    const parsed = JSON.parse(data) as MagicLinkData;
    if (!parsed.pollId || !parsed.mode) return null;
    return parsed;
  } catch (error) {
    console.error('Failed to parse magic link data:', error);
    return null;
  }
}

/**
 * Reset TTL for magic links when a poll is used.
 * Skips a key that already belongs to a different poll.
 */
export async function refreshMagicLinks(
  env: Env,
  pollId: string,
  codes: MagicLinkCodes
): Promise<void> {
  const promises = Object.entries(codes).map(async ([mode, code]) => {
    if (!code) return;

    const existingRaw = await env.MAGIC_LINKS.get(code);
    let createdAt = Date.now();
    if (existingRaw) {
      try {
        const existing = JSON.parse(existingRaw) as MagicLinkData;
        if (existing.pollId !== pollId) return;
        createdAt = existing.createdAt;
      } catch {
        // Replace an unreadable value with a fresh link for this poll.
      }
    }

    const linkData: MagicLinkData = {
      pollId,
      mode: mode as MagicLinkMode,
      createdAt,
    };

    await env.MAGIC_LINKS.put(code, JSON.stringify(linkData), {
      expirationTtl: THIRTY_DAYS_SECONDS,
    });
  });

  await Promise.all(promises);
}

/**
 * Delete magic links for a poll
 */
export async function deleteMagicLinks(env: Env, codes: string[]): Promise<void> {
  const uniqueCodes = [...new Set(codes.filter(code => code))];
  if (uniqueCodes.length === 0) return;
  await Promise.all(uniqueCodes.map(code => env.MAGIC_LINKS.delete(code)));
}
