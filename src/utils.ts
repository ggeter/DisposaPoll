// Utility Functions for DisposaPoll

import { HttpError } from './http.ts';

/**
 * Generate a UUID v4
 */
export function generateUUID(): string {
  return crypto.randomUUID();
}

/**
 * Generate a cryptographically secure random magic link code
 * @param length - Length of the code (default: 20)
 * @returns Alphanumeric code
 */
export function generateMagicLinkCode(length: number = 20): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const randomValues = new Uint8Array(length);
  crypto.getRandomValues(randomValues);
  
  return Array.from(randomValues)
    .map(value => chars[value % chars.length])
    .join('');
}

/**
 * Generate session fingerprint from request
 * Combines IP address and User-Agent for simple duplicate detection
 */
export async function generateSessionId(request: Request): Promise<string> {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const userAgent = request.headers.get('User-Agent') || 'unknown';
  const combined = `${ip}:${userAgent}`;
  
  return await hashString(combined);
}

/**
 * Simple hash function for session IDs
 */
async function hashString(str: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(str);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * CORS headers for API responses.
 * State-changing requests are only accepted from the worker's own origin.
 * Same-origin browser calls do not need these headers; they are echoed
 * back only when the caller is already this origin.
 */
export function corsHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };

  const origin = request.headers.get('Origin');
  if (origin && origin === new URL(request.url).origin) {
    headers['Access-Control-Allow-Origin'] = origin;
  }

  return headers;
}

/**
 * Reject browser mutations that originate on another site.
 * Requests with no Origin header (curl, server-to-server) are allowed.
 */
export function rejectCrossOrigin(request: Request): Response | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null;

  if (origin !== new URL(request.url).origin) {
    return errorResponse('Cross-origin request rejected', 403, request);
  }

  return null;
}

/**
 * Create JSON response with CORS headers
 */
export function jsonResponse(data: unknown, status: number = 200, request?: Request): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...(request ? corsHeaders(request) : {}),
    },
  });
}

/**
 * Create error response
 */
export function errorResponse(message: string, status: number = 400, request?: Request): Response {
  return jsonResponse({ error: message }, status, request);
}

/**
 * Validate request body exists and is JSON
 */
export async function parseRequestBody<T>(request: Request): Promise<T> {
  try {
    return await request.json() as T;
  } catch {
    throw new HttpError('Invalid JSON in request body', 400);
  }
}
