// Admin routes and the owner check
const { test, describe } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');

describe('admin dashboard integration', () => {
  test('admin routes are wired in server.js with requireOwner', () => {
    const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    assert.ok(server.includes('/api/admin/system'), 'should have system endpoint');
    assert.ok(server.includes('/api/admin/players/:id'), 'should have player detail endpoint');
    assert.ok(server.includes('/api/admin/logs'), 'should have logs endpoint');
    assert.ok(server.includes('/api/admin/db-stats'), 'should have db-stats endpoint');
    assert.ok(server.includes('/api/admin/migrations'), 'should have migrations endpoint');
    assert.ok(server.includes('requireOwner'), 'should use requireOwner for auth');
  });
});
