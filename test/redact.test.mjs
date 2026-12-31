import test from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/redact.mjs';

const removed = [
  ['email', 'write to jane.doe+news@mail.example.co.uk today', 'jane'],
  ['email', 'https://admin:hunter2@example.com/path', 'hunter2@'],
  ['card', 'Card 4242 4242 4242 4242.', '4242'],
  ['card', 'card:4242424242424242', '4242'],
  ['card', '4242-4242-4242-4242 exp 12/29', '4242'],
  ['card', 'it is 4242 4242 4242 4242 12/29 cvv 123', '4242 4242'],
  ['card', 'ref 99 4242 4242 4242 4242', '4242'],
  ['card', 'amex 3782 822463 10005', '822463'],
  ['phone', 'call (514) 555-0134', '555'],
  ['phone', 'call +1 514 555 0134', '555'],
  ['phone', 'call 514.555.0134', '0134'],
  ['phone', 'call +14165550134', '4165'],
  ['phone', 'call +33 1 42 68 53 00', '42 68'],
  ['secret', 'key hp_live_EXAMPLE9k2mQ7xT4vB8 fails', 'EXAMPLE9k2'],
  ['secret', 'sk-proj-abc123DEF456ghi789', 'abc123'],
  ['secret', `xoxb-${'1234567890'}-abcdefghij`, '1234567890'],
  ['secret', `AKIA${'IOSFODNN7EXAMPLE'}`, 'IOSFODNN'],
  ['secret', 'Authorization: Bearer abcdef123456.ghijkl', 'ghijkl'],
  ['secret', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.dozjgNryP4J3jVmNHl0w5N', 'dozjg'],
  ['password', 'password: hunter2', 'hunter2'],
  ['password', 'PWD=correcthorse', 'correcthorse'],
  ['password', 'My password is Summit!2026 and it loops', 'Summit'],
  ['password', 'mot de passe: Tente2026', 'Tente2026'],
];

test('common personal and secret formats are removed and counted', () => {
  for (const [kind, input, mustGo] of removed) {
    const { text, counts } = redact(input);
    assert.ok(!text.includes(mustGo), `${input} -> ${text}`);
    assert.ok(text.includes(`[${kind} removed]`), `${input} -> ${text}`);
    assert.ok(counts[kind] >= 1, input);
  }
});

const kept = [
  'order #48213 and load 5521',
  'ticket HP-1042 cost $189.40',
  'version 2.6.0 released 2026-12-30T20:00:00Z',
  'tracking 9400111899223817428490',
  'the password is broken again',
  'token-based authentication with api-version-2024-10-01',
  'you get +100 points, +5 to 10 days',
  'server 192.168.100.200 port 8787',
  'idempotency-key support is missing',
];

test('ordinary support text is left alone', () => {
  for (const input of kept) assert.equal(redact(input).text, input);
});

test('long hostile input does not stall the patterns', () => {
  const started = performance.now();
  for (const unit of ['a', '1 ', 'a.', '+1', 'a@a.', '-', 'password ', 'sk_1']) redact(unit.repeat(20_000 / unit.length));
  assert.ok(performance.now() - started < 3000);
});
