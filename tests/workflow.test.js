import test from 'node:test';
import assert from 'node:assert/strict';
import { resetDbForTests, listNotifications, listAgentLogs, getItemById } from '../src/db.js';
import { evaluateCandidateMatch } from '../src/engine/matcher.js';
import {
  runIngestionAgent,
  evaluateVerificationAnswers,
  completeRecovery
} from '../src/agents/workflow.js';
import { createAppServer } from '../src/server.js';

test('Multimodal matcher scores matching items high and unrelated items low', () => {
  const lost = {
    type: 'lost',
    title: 'Silver MacBook Pro 14',
    description: 'Lost my silver Apple MacBook laptop in a grey sleeve near the library.',
    category: 'electronics',
    brand: 'Apple',
    color: 'Silver',
    location_name: 'Central Library',
    latitude: 37.7749,
    longitude: -122.4194,
    occurred_at: '2026-12-10T08:00:00.000Z',
    image_features: {
      dominantHex: '#94a3b8',
      aspectRatio: 1.4,
      histogram: [0.3, 0.3, 0.2, 0.1, 0.05, 0.05, 0, 0, 0, 0, 0, 0]
    }
  };

  const foundGood = {
    type: 'found',
    title: 'Apple Laptop in Grey Sleeve',
    description: 'Found a silver MacBook notebook computer left on a desk at Central Library.',
    category: 'electronics',
    brand: 'Apple',
    color: 'Grey',
    location_name: 'Central Library 2nd Floor',
    latitude: 37.7750,
    longitude: -122.4193,
    occurred_at: '2026-12-10T10:00:00.000Z',
    image_features: {
      dominantHex: '#9ca3af',
      aspectRatio: 1.4,
      histogram: [0.29, 0.31, 0.2, 0.1, 0.05, 0.05, 0, 0, 0, 0, 0, 0]
    }
  };

  const foundBad = {
    type: 'found',
    title: 'Red Umbrella',
    description: 'Found a bright red folding umbrella outside the train station.',
    category: 'accessories',
    brand: 'Totes',
    color: 'Red',
    location_name: 'Airport Terminal',
    latitude: 37.6213,
    longitude: -122.3790,
    occurred_at: '2026-12-01T10:00:00.000Z',
    image_features: {
      dominantHex: '#ef4444',
      aspectRatio: 0.7,
      histogram: [0, 0, 0, 0, 0, 0, 0.5, 0.5, 0, 0, 0, 0]
    }
  };

  const goodScore = evaluateCandidateMatch(lost, foundGood);
  const badScore = evaluateCandidateMatch(lost, foundBad);

  assert.ok(goodScore.overall_score >= 0.75, `Expected good match >= 0.75, got ${goodScore.overall_score}`);
  assert.ok(badScore.overall_score < 0.35, `Expected bad match < 0.35, got ${badScore.overall_score}`);
});

test('Autonomous agentic workflow: ingest -> match -> verify -> schedule -> recover', async () => {
  resetDbForTests(':memory:');

  const lostRes = await runIngestionAgent({
    type: 'lost',
    title: 'Black Sony WH-1000XM5 Headphones',
    description: 'Lost black Sony wireless noise cancelling headphones in hard zip case.',
    category: 'electronics',
    brand: 'Sony',
    color: 'Black',
    location_name: 'Student Union Cafe',
    latitude: 37.7812,
    longitude: -122.4110,
    occurred_at: '2026-12-10T09:00:00.000Z',
    reporter_name: 'Alex',
    reporter_contact: 'alex@example.com'
  });

  assert.equal(lostRes.matches.length, 0);

  const foundRes = await runIngestionAgent({
    type: 'found',
    title: 'Black Sony Wireless Headphones in Case',
    description: 'Found black Sony over-ear headphones in a hard zip case at Student Union.',
    category: 'electronics',
    brand: 'Sony',
    color: 'Black',
    hidden_details: 'Gold star sticker inside the zip case and serial ending 8842',
    location_name: 'Student Union Cafe',
    latitude: 37.7813,
    longitude: -122.4111,
    occurred_at: '2026-12-10T10:30:00.000Z',
    reporter_name: 'Sam',
    reporter_contact: 'sam@example.com'
  });

  assert.equal(foundRes.matches.length, 1);
  const match = foundRes.matches[0];
  assert.equal(match.status, 'VERIFICATION_PENDING');
  assert.ok(match.verification_questions.length >= 2);

  // Notifications should be sent to both owner and finder
  const notifs = listNotifications();
  assert.ok(notifs.length >= 2);

  // Verify with correct answers
  const answers = {
    q1: 'It has a gold star sticker inside the zip case and serial 8842',
    q2: 'Student Union Cafe around 9am',
    q3: 'Black wireless headphones in hard zip case'
  };
  const verifiedMatch = await evaluateVerificationAnswers(match.id, answers);
  assert.equal(verifiedMatch.status, 'RECOVERY_SCHEDULED');
  assert.match(verifiedMatch.handoff_code, /^\d{6}$/);

  // Wrong PIN should throw
  assert.throws(() => completeRecovery(match.id, '000000'), /Invalid 6-digit recovery PIN/);

  // Correct PIN completes recovery
  const recoveredMatch = completeRecovery(match.id, verifiedMatch.handoff_code);
  assert.equal(recoveredMatch.status, 'RECOVERED');
  assert.equal(getItemById(lostRes.item.id).status, 'RECOVERED');
  assert.equal(getItemById(foundRes.item.id).status, 'RECOVERED');

  const logs = listAgentLogs();
  const agentNames = new Set(logs.map((l) => l.agent_name));
  assert.ok(agentNames.has('IngestionAgent'));
  assert.ok(agentNames.has('MatchingAgent'));
  assert.ok(agentNames.has('VerificationAgent'));
  assert.ok(agentNames.has('RecoveryAgent'));
});

test('HTTP API end-to-end flow', async () => {
  resetDbForTests(':memory:');
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);

    const postLost = await fetch(`${base}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'lost',
        title: 'Blue Patagonia Backpack',
        description: 'Navy blue Patagonia daypack with laptop sleeve',
        location_name: 'Science Building',
        reporter_name: 'Jordan',
        reporter_contact: 'jordan@example.com'
      })
    });
    assert.equal(postLost.status, 201);

    const postFound = await fetch(`${base}/api/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'found',
        title: 'Navy Patagonia Daypack',
        description: 'Found a blue Patagonia backpack near Science Building',
        hidden_details: 'Red keychain zipper pull and calculus textbook inside',
        location_name: 'Science Building Lobby',
        reporter_name: 'Taylor',
        reporter_contact: 'taylor@example.com'
      })
    }).then((r) => r.json());

    assert.equal(postFound.matches.length, 1);
    const matchId = postFound.matches[0].id;
    // Ensure hidden_details is masked on public match payload before verification
    assert.equal(postFound.matches[0].found_item.hidden_details, '[Protected for ownership verification]');

    const verified = await fetch(`${base}/api/matches/${matchId}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answers: {
          q1: 'Red keychain zipper pull and calculus textbook inside',
          q2: 'Science Building earlier today',
          q3: 'Navy blue backpack'
        }
      })
    }).then((r) => r.json());

    assert.equal(verified.status, 'RECOVERY_SCHEDULED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
