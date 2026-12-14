import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isTrustedOrigin } from '../src/utils.ts';

const worker = 'https://disposapoll.geterco.workers.dev';

describe('isTrustedOrigin', () => {
  it('allows the worker itself and the Pages site', () => {
    assert.equal(isTrustedOrigin(worker, worker), true);
    assert.equal(isTrustedOrigin(worker, 'https://disposapoll.pages.dev'), true);
    assert.equal(isTrustedOrigin(worker, 'https://abc123.disposapoll.pages.dev'), true);
  });

  it('rejects other sites and non-https Pages lookalikes', () => {
    assert.equal(isTrustedOrigin(worker, 'https://evil.example'), false);
    assert.equal(isTrustedOrigin(worker, 'https://disposapoll.pages.dev.evil.example'), false);
    assert.equal(isTrustedOrigin(worker, 'http://disposapoll.pages.dev'), false);
    assert.equal(isTrustedOrigin(worker, 'not a url'), false);
  });
});
