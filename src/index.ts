// DisposaPoll Worker
// Main entry point for API routing and scheduled cleanup

import { runCleanup } from './cleanup';
import { HttpError } from './http.ts';
import { validateCreatePoll } from './validation.ts';
import { Env } from './types';
import { errorResponse, jsonResponse, parseRequestBody, rejectCrossOrigin, corsHeaders, generateSessionId } from './utils';
import { validateMagicLink } from './services/magicLinks';
import { createPoll, getPollById, updatePoll, deletePoll, copyPoll, getPollMagicLinks, touchPoll } from './services/polls';
import { submitResponse, hasParticipated } from './services/responses';
import { getAggregatedResults } from './services/results';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    if (method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(request) });
    }

    try {
      if (pathname.startsWith('/api/')) {
        return await handleApiRequest(request, env, pathname, method);
      }

      return env.ASSETS.fetch(request);
    } catch (error) {
      if (error instanceof HttpError) {
        return errorResponse(error.message, error.status, request);
      }
      console.error('Worker error:', error);
      return errorResponse('Internal server error', 500, request);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const deletedCount = await runCleanup(env);
    console.log(`Cleanup complete: Deleted ${deletedCount} inactive polls`);
  },
};

/**
 * Handle API requests
 */
async function handleApiRequest(
  request: Request,
  env: Env,
  pathname: string,
  method: string
): Promise<Response> {
  if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
    const rejected = rejectCrossOrigin(request);
    if (rejected) return rejected;
  }

  if (pathname === '/api/polls' && method === 'POST') {
    return await handleCreatePoll(request, env);
  }

  const pollMatch = pathname.match(/^\/api\/polls\/([^\/]+)$/);
  if (pollMatch && method === 'GET') {
    return await handleGetPoll(request, env, pollMatch[1]);
  }

  if (pollMatch && method === 'PUT') {
    return await handleUpdatePoll(request, env, pollMatch[1]);
  }

  if (pollMatch && method === 'DELETE') {
    return await handleDeletePoll(request, env, pollMatch[1]);
  }

  const copyMatch = pathname.match(/^\/api\/polls\/([^\/]+)\/copy$/);
  if (copyMatch && method === 'POST') {
    return await handleCopyPoll(request, env, copyMatch[1]);
  }

  if (pathname === '/api/responses' && method === 'POST') {
    return await handleSubmitResponse(request, env);
  }

  const resultsMatch = pathname.match(/^\/api\/results\/([^\/]+)$/);
  if (resultsMatch && method === 'GET') {
    return await handleGetResults(request, env, resultsMatch[1]);
  }

  if (pathname === '/api/validate' && method === 'POST') {
    return await handleValidateParticipation(request, env);
  }

  return errorResponse('Not found', 404, request);
}

/**
 * POST /api/polls - Create new poll
 */
async function handleCreatePoll(request: Request, env: Env): Promise<Response> {
  const body = await parseRequestBody<unknown>(request);
  const result = await createPoll(env, validateCreatePoll(body));

  return jsonResponse({
    success: true,
    poll: result.poll,
    magicLinks: result.magicLinks,
  }, 201, request);
}

/**
 * GET /api/polls/:code - Fetch poll by magic link
 */
async function handleGetPoll(request: Request, env: Env, code: string): Promise<Response> {
  const linkData = await validateMagicLink(env, code);
  if (!linkData) {
    return errorResponse('Invalid or expired magic link', 404, request);
  }

  await touchPoll(env, linkData.pollId);
  const poll = await getPollById(env, linkData.pollId);
  if (!poll) {
    return errorResponse('Poll not found', 404, request);
  }

  const response: {
    poll: typeof poll;
    mode: typeof linkData.mode;
    magicLinks?: { owner: string; viewer: string; taker: string };
  } = {
    poll,
    mode: linkData.mode,
  };

  if (linkData.mode === 'owner') {
    const magicLinks = await getPollMagicLinks(env, linkData.pollId);
    if (magicLinks) {
      response.magicLinks = magicLinks;
    }
  }

  return jsonResponse(response, 200, request);
}

/**
 * PUT /api/polls/:code - Update poll
 */
async function handleUpdatePoll(request: Request, env: Env, code: string): Promise<Response> {
  const linkData = await requireOwner(env, code, 'update');
  const body = await parseRequestBody<{ title?: string; description?: string }>(request);
  const updatedPoll = await updatePoll(env, linkData.pollId, body);

  if (!updatedPoll) {
    return errorResponse('Poll not found', 404, request);
  }

  return jsonResponse({
    success: true,
    poll: updatedPoll,
  }, 200, request);
}

/**
 * DELETE /api/polls/:code - Delete poll
 */
async function handleDeletePoll(request: Request, env: Env, code: string): Promise<Response> {
  const linkData = await requireOwner(env, code, 'delete');
  const deleted = await deletePoll(env, linkData.pollId);

  if (!deleted) {
    return errorResponse('Poll not found', 404, request);
  }

  return jsonResponse({
    success: true,
    message: 'Poll deleted successfully',
  }, 200, request);
}

/**
 * POST /api/polls/:code/copy - Clone poll
 */
async function handleCopyPoll(request: Request, env: Env, code: string): Promise<Response> {
  const linkData = await requireOwner(env, code, 'copy');
  await touchPoll(env, linkData.pollId);

  const result = await copyPoll(env, linkData.pollId);
  if (!result) {
    return errorResponse('Poll not found', 404, request);
  }

  return jsonResponse({
    success: true,
    poll: result.poll,
    magicLinks: result.magicLinks,
  }, 201, request);
}

/**
 * POST /api/responses - Submit poll answers
 */
async function handleSubmitResponse(request: Request, env: Env): Promise<Response> {
  const body = await parseRequestBody<{ pollCode?: unknown; answers?: unknown }>(request);
  if (typeof body.pollCode !== 'string' || body.pollCode === '') {
    return errorResponse('Poll code is required', 400, request);
  }

  const linkData = await validateMagicLink(env, body.pollCode);
  if (!linkData) {
    return errorResponse('Invalid or expired poll link', 404, request);
  }
  if (linkData.mode !== 'taker') {
    return errorResponse('Only the participant link can submit responses', 403, request);
  }

  const sessionId = await generateSessionId(request);
  const result = await submitResponse(env, {
    pollId: linkData.pollId,
    sessionId,
    answers: body.answers,
  });

  return jsonResponse({
    success: true,
    participantId: result.participantId,
    message: 'Response submitted successfully',
  }, 201, request);
}

/**
 * GET /api/results/:code - Fetch aggregated results
 */
async function handleGetResults(request: Request, env: Env, code: string): Promise<Response> {
  const linkData = await validateMagicLink(env, code);
  if (!linkData) {
    return errorResponse('Invalid or expired magic link', 404, request);
  }
  if (linkData.mode !== 'viewer' && linkData.mode !== 'owner') {
    return errorResponse('Only poll owner or viewer can access results', 403, request);
  }

  const results = await getAggregatedResults(env, linkData.pollId);
  if (!results) {
    return errorResponse('Poll not found', 404, request);
  }

  await touchPoll(env, linkData.pollId);
  return jsonResponse(results, 200, request);
}

/**
 * POST /api/validate - Check if user already participated
 */
async function handleValidateParticipation(request: Request, env: Env): Promise<Response> {
  const body = await parseRequestBody<{ pollCode?: unknown }>(request);
  if (typeof body.pollCode !== 'string' || body.pollCode === '') {
    return errorResponse('Poll code is required', 400, request);
  }

  const linkData = await validateMagicLink(env, body.pollCode);
  if (!linkData) {
    return errorResponse('Invalid or expired poll link', 404, request);
  }
  if (linkData.mode !== 'taker') {
    return errorResponse('Only the participant link can check participation', 403, request);
  }

  const sessionId = await generateSessionId(request);
  const alreadyParticipated = await hasParticipated(env, linkData.pollId, sessionId);

  return jsonResponse({ alreadyParticipated }, 200, request);
}

async function requireOwner(
  env: Env,
  code: string,
  action: 'update' | 'delete' | 'copy'
): Promise<{ pollId: string }> {
  const linkData = await validateMagicLink(env, code);
  if (!linkData) {
    throw new HttpError('Invalid or expired magic link', 404);
  }
  if (linkData.mode !== 'owner') {
    throw new HttpError(`Only poll owner can ${action} poll`, 403);
  }
  return { pollId: linkData.pollId };
}
