const assert = require('node:assert/strict');
const { test } = require('node:test');
const { startupView } = require('../build/model.js');

test('startup restores one eligible window and honors the reading window preference', () => {
  assert.equal(startupView(false, 'restore', []), 'shelf');
  assert.equal(startupView(true, 'restore', ['shelf', 'reader', 'settings'], 'settings'), 'reader');
  assert.equal(startupView(true, 'hide', ['reader', 'contents'], 'reader'), 'contents');
  assert.equal(startupView(true, 'hide', ['reader'], 'reader'), undefined);
  assert.equal(startupView(true, 'show', ['shelf'], 'shelf'), 'reader');
  assert.equal(startupView(true, 'restore', ['shelf', 'settings'], 'shelf'), 'shelf');
});
