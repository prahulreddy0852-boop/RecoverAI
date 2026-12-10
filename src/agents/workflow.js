import {
  createItem,
  createNotification,
  getItemById,
  getMatchById,
  listItems,
  listMatches,
  logAgentAction,
  updateItemStatus,
  updateMatch,
  upsertMatch
} from '../db.js';
import { callGeminiJson, isGeminiEnabled } from '../engine/gemini.js';
import {
  evaluateCandidateMatch,
  extractImageFeatures,
  extractStructuredAttributes,
  tokenize
} from '../engine/matcher.js';

const DEFAULT_MATCH_THRESHOLD = 0.52;

/**
 * 1. INGESTION AGENT
 * Enriches a newly reported lost/found item with structured attributes & image features,
 * stores it, and autonomously triggers the Matching Agent.
 */
export async function runIngestionAgent(rawInput) {
  let enriched = extractStructuredAttributes(rawInput);

  if (isGeminiEnabled()) {
    const aiResult = await callGeminiJson({
      prompt: `Analyze this ${rawInput.type} item report and return JSON with keys:
      category (one of: electronics, wallet, keys, bag, accessories, documents, clothing, other),
      brand (string or ""), color (string or ""), ai_tags (array of 5-8 concise lowercase tags).
      Title: ${rawInput.title}
      Description: ${rawInput.description}`,
      imageDataUrl: rawInput.image_data || null
    });
    if (aiResult && typeof aiResult === 'object') {
      enriched = {
        category: aiResult.category || enriched.category,
        brand: aiResult.brand || enriched.brand,
        color: aiResult.color || enriched.color,
        ai_tags: Array.isArray(aiResult.ai_tags) && aiResult.ai_tags.length ? aiResult.ai_tags : enriched.ai_tags
      };
    }
  }

  const imageFeatures = extractImageFeatures(rawInput.image_data, rawInput.image_features);

  const item = createItem({
    ...rawInput,
    category: enriched.category,
    brand: enriched.brand,
    color: enriched.color,
    ai_tags: enriched.ai_tags,
    image_features: imageFeatures
  });

  logAgentAction({
    agent_name: 'IngestionAgent',
    action: `Ingested ${item.type.toUpperCase()} report: "${item.title}"`,
    item_id: item.id,
    details: {
      category: item.category,
      brand: item.brand,
      color: item.color,
      ai_tags: item.ai_tags,
      hasImage: Boolean(item.image_data),
      geminiUsed: isGeminiEnabled()
    }
  });

  const matches = await runMatchingAgent(item);
  return { item, matches };
}

/**
 * 2. MATCHING AGENT
 * Autonomously compares a target item against all open opposite-type items,
 * creates candidate matches above threshold, and invokes the Verification Agent.
 */
export async function runMatchingAgent(targetItem, { threshold = DEFAULT_MATCH_THRESHOLD } = {}) {
  const oppositeType = targetItem.type === 'lost' ? 'found' : 'lost';
  const candidates = listItems({ type: oppositeType }).filter((c) => c.status !== 'RECOVERED');

  const createdOrUpdated = [];

  for (const candidate of candidates) {
    const lostItem = targetItem.type === 'lost' ? targetItem : candidate;
    const foundItem = targetItem.type === 'found' ? targetItem : candidate;

    const scores = evaluateCandidateMatch(lostItem, foundItem);

    if (scores.overall_score >= threshold) {
      const notes = buildMatchRationale(lostItem, foundItem, scores);
      const match = upsertMatch({
        lost_item_id: lostItem.id,
        found_item_id: foundItem.id,
        ...scores,
        agent_notes: notes
      });

      if (lostItem.status === 'OPEN') updateItemStatus(lostItem.id, 'MATCHED');
      if (foundItem.status === 'OPEN') updateItemStatus(foundItem.id, 'MATCHED');

      logAgentAction({
        agent_name: 'MatchingAgent',
        action: `Detected ${Math.round(scores.overall_score * 100)}% match between "${lostItem.title}" and "${foundItem.title}"`,
        item_id: targetItem.id,
        match_id: match.id,
        details: {
          overall_score: scores.overall_score,
          image_score: scores.image_score,
          text_score: scores.text_score,
          location_score: scores.location_score,
          time_score: scores.time_score
        }
      });

      let finalMatch = match;
      if (match.status === 'DETECTED') {
        finalMatch = await runVerificationAgent(match);
      }
      createdOrUpdated.push(finalMatch);
    }
  }

  return createdOrUpdated;
}

function buildMatchRationale(lostItem, foundItem, scores) {
  const parts = [];
  if (scores.text_score >= 0.6) parts.push('strong description & attribute alignment');
  if (scores.image_score >= 0.65) parts.push('high visual/color similarity');
  if (scores.location_score >= 0.7) {
    const dist = scores.score_breakdown?.distanceKm;
    parts.push(dist !== null ? `close proximity (${dist} km apart)` : 'matching location zone');
  }
  if (scores.time_score >= 0.7) parts.push('consistent timeline');
  if (!parts.length) parts.push('multi-signal candidate overlap');
  return `AI Match (${Math.round(scores.overall_score * 100)}%): ${parts.join(', ')}.`;
}

/**
 * 3. VERIFICATION AGENT
 * Generates non-leading ownership verification questions from the found item's
 * private/hidden details and notifies both users.
 */
export async function runVerificationAgent(matchOrId) {
  const match = typeof matchOrId === 'string' ? getMatchById(matchOrId) : matchOrId;
  if (!match) return null;

  const { lost_item: lostItem, found_item: foundItem } = match;
  let questions = generateLocalVerificationQuestions(lostItem, foundItem);

  if (isGeminiEnabled()) {
    const aiQuestions = await callGeminiJson({
      prompt: `You are an autonomous Lost & Found Ownership Verification Agent.
Generate 3 concise, non-leading verification questions to confirm the claimant owns the found item.
Do NOT reveal the hidden_details in the question text itself.
Found Item Title: ${foundItem.title}
Found Item Description: ${foundItem.description}
Found Item Hidden Details (secret): ${foundItem.hidden_details || 'None provided'}
Found Location: ${foundItem.location_name}
Return JSON: { "questions": [ { "id": "q1", "question": "...", "expectedHint": "..." } ] }`
    });
    if (aiQuestions?.questions?.length >= 2) {
      questions = aiQuestions.questions.map((q, idx) => ({
        id: q.id || `q${idx + 1}`,
        question: q.question,
        expectedHint: q.expectedHint || '',
        answer: '',
        score: null,
        feedback: ''
      }));
    }
  }

  const updated = updateMatch(match.id, {
    status: 'VERIFICATION_PENDING',
    verification_questions: questions
  });

  logAgentAction({
    agent_name: 'VerificationAgent',
    action: `Generated ${questions.length} ownership verification questions for match ${match.id}`,
    match_id: match.id,
    details: { questionCount: questions.length }
  });

  // Notify Lost Item Owner
  createNotification({
    recipient_contact: lostItem.reporter_contact,
    recipient_name: lostItem.reporter_name,
    item_id: lostItem.id,
    match_id: match.id,
    type: 'VERIFICATION_REQUIRED',
    title: `Potential match found for "${lostItem.title}" (${Math.round(match.overall_score * 100)}%)`,
    message: `Our AI found a potential match near ${foundItem.location_name}. Please answer ${questions.length} quick verification questions to prove ownership and unlock recovery.`
  });

  // Notify Finder
  createNotification({
    recipient_contact: foundItem.reporter_contact,
    recipient_name: foundItem.reporter_name,
    item_id: foundItem.id,
    match_id: match.id,
    type: 'MATCH_FOUND',
    title: `Owner candidate identified for "${foundItem.title}"`,
    message: `A matching lost report ("${lostItem.title}") was detected. The Verification Agent is currently confirming ownership.`
  });

  return updated;
}

function generateLocalVerificationQuestions(lostItem, foundItem) {
  const questions = [];
  const hidden = (foundItem.hidden_details || '').trim();

  if (hidden) {
    questions.push({
      id: 'q1',
      question: `Describe any unique mark, sticker, engraving, wallpaper, or contents associated with your ${foundItem.category !== 'other' ? foundItem.category : 'item'} that wasn't listed publicly.`,
      expectedHint: hidden,
      answer: '',
      score: null,
      feedback: ''
    });
  } else {
    questions.push({
      id: 'q1',
      question: `What specific brand, model, or distinctive feature identifies your ${foundItem.title}?`,
      expectedHint: `${foundItem.brand} ${foundItem.color} ${foundItem.description}`,
      answer: '',
      score: null,
      feedback: ''
    });
  }

  questions.push({
    id: 'q2',
    question: `Approximately where and when did you last have your ${lostItem.title}?`,
    expectedHint: `${foundItem.location_name} ${lostItem.location_name} ${lostItem.occurred_at}`,
    answer: '',
    score: null,
    feedback: ''
  });

  questions.push({
    id: 'q3',
    question: `Confirm the primary color or material of the item (and any protective case/accessory if applicable).`,
    expectedHint: `${foundItem.color || lostItem.color} ${foundItem.description}`,
    answer: '',
    score: null,
    feedback: ''
  });

  return questions;
}

/**
 * Evaluates claimant answers, updates match status, and autonomously triggers
 * the Recovery Agent if ownership is verified.
 */
export async function evaluateVerificationAnswers(matchId, answersMap) {
  const match = getMatchById(matchId);
  if (!match) throw new Error('Match not found');

  const questions = match.verification_questions || [];
  if (!questions.length) throw new Error('No verification questions found for this match');

  let evaluated = questions.map((q) => {
    const userAnswer = (answersMap[q.id] || '').trim();
    const { score, feedback } = scoreAnswerLocally(userAnswer, q.expectedHint, match);
    return { ...q, answer: userAnswer, score, feedback };
  });

  if (isGeminiEnabled()) {
    const aiEval = await callGeminiJson({
      prompt: `Evaluate the claimant's answers for Lost & Found ownership verification.
Found Item: ${match.found_item.title} - ${match.found_item.description}
Secret Hidden Details: ${match.found_item.hidden_details}
Questions and Answers:
${evaluated.map((q) => `- [${q.id}] Q: ${q.question} | Expected Hint: ${q.expectedHint} | User Answer: ${q.answer}`).join('\n')}
Return JSON: { "evaluations": [ { "id": "q1", "score": 0.0-1.0, "feedback": "..." } ] }`
    });
    if (aiEval?.evaluations?.length) {
      const byId = new Map(aiEval.evaluations.map((e) => [e.id, e]));
      evaluated = evaluated.map((q) => {
        const ai = byId.get(q.id);
        return ai
          ? { ...q, score: Number(Math.min(1, Math.max(0, ai.score)).toFixed(2)), feedback: ai.feedback || q.feedback }
          : q;
      });
    }
  }

  const avgScore = Number(
    (evaluated.reduce((sum, q) => sum + (q.score || 0), 0) / evaluated.length).toFixed(3)
  );
  const passed = avgScore >= 0.55;

  if (passed) {
    let updated = updateMatch(matchId, {
      status: 'VERIFIED',
      verification_questions: evaluated,
      verification_score: avgScore
    });
    updateItemStatus(match.lost_item_id, 'VERIFIED');
    updateItemStatus(match.found_item_id, 'VERIFIED');

    logAgentAction({
      agent_name: 'VerificationAgent',
      action: `Ownership VERIFIED (${Math.round(avgScore * 100)}% confidence) for match ${matchId}`,
      match_id: matchId,
      details: { avgScore }
    });

    // Autonomously trigger Recovery Agent
    updated = await runRecoveryAgent(updated);
    return updated;
  }

  const rejected = updateMatch(matchId, {
    status: 'REJECTED',
    verification_questions: evaluated,
    verification_score: avgScore
  });

  logAgentAction({
    agent_name: 'VerificationAgent',
    action: `Ownership verification FAILED (${Math.round(avgScore * 100)}%) for match ${matchId}`,
    match_id: matchId,
    details: { avgScore }
  });

  createNotification({
    recipient_contact: match.lost_item.reporter_contact,
    recipient_name: match.lost_item.reporter_name,
    item_id: match.lost_item_id,
    match_id: matchId,
    type: 'REJECTED',
    title: `Verification unsuccessful for "${match.lost_item.title}"`,
    message: `Your answers scored ${Math.round(avgScore * 100)}%, which is below our ownership threshold. If you believe this is an error, please submit additional details.`
  });

  return rejected;
}

function scoreAnswerLocally(answer, expectedHint, match) {
  if (!answer) {
    return { score: 0, feedback: 'No answer provided.' };
  }

  const ansTokens = new Set(tokenize(answer));
  const hintTokens = new Set(tokenize(`${expectedHint} ${match.found_item.hidden_details} ${match.found_item.color} ${match.found_item.brand}`));

  if (!hintTokens.size) {
    return answer.length >= 4
      ? { score: 0.75, feedback: 'Plausible detail provided.' }
      : { score: 0.3, feedback: 'Answer too brief.' };
  }

  let hits = 0;
  for (const t of ansTokens) {
    if (hintTokens.has(t)) hits++;
  }

  // Also check substring match for codes/numbers/dates
  const rawNumsAns = answer.match(/\d{2,}/g) || [];
  const rawNumsHint = `${expectedHint} ${match.found_item.hidden_details}`.match(/\d{2,}/g) || [];
  const numBonus = rawNumsAns.some((n) => rawNumsHint.includes(n)) ? 0.35 : 0;

  const ratio = ansTokens.size > 0 ? hits / Math.min(ansTokens.size, Math.max(2, hintTokens.size * 0.5)) : 0;
  const score = Number(Math.min(1, ratio * 0.8 + numBonus + (hits > 0 ? 0.2 : 0)).toFixed(2));

  const feedback =
    score >= 0.7
      ? 'Strong match with hidden item attributes.'
      : score >= 0.45
        ? 'Partial match with item records.'
        : 'Does not match recorded item details.';

  return { score, feedback };
}

/**
 * 4. RECOVERY AGENT
 * Proposes a safe public handoff location & time, generates a 6-digit PIN,
 * notifies both parties, and manages recovery completion.
 */
export async function runRecoveryAgent(matchOrId, { handoffLocation, handoffTime } = {}) {
  const match = typeof matchOrId === 'string' ? getMatchById(matchOrId) : matchOrId;
  if (!match) return null;

  const suggestedLocation =
    handoffLocation ||
    `${match.found_item.location_name} — Main Security / Help Desk`;

  const suggestedTime =
    handoffTime ||
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' (Local)';

  const handoffCode = match.handoff_code || String(Math.floor(100000 + Math.random() * 900000));

  const updated = updateMatch(match.id, {
    status: 'RECOVERY_SCHEDULED',
    handoff_location: suggestedLocation,
    handoff_time: suggestedTime,
    handoff_code: handoffCode
  });

  logAgentAction({
    agent_name: 'RecoveryAgent',
    action: `Scheduled safe handoff at "${suggestedLocation}" (PIN: ${handoffCode})`,
    match_id: match.id,
    details: { handoffLocation: suggestedLocation, handoffTime: suggestedTime }
  });

  createNotification({
    recipient_contact: match.lost_item.reporter_contact,
    recipient_name: match.lost_item.reporter_name,
    item_id: match.lost_item_id,
    match_id: match.id,
    type: 'RECOVERY_SCHEDULED',
    title: `Ownership Verified! Handoff scheduled for "${match.lost_item.title}"`,
    message: `Meet at ${suggestedLocation} (${suggestedTime}). Share your 6-digit Recovery PIN ${handoffCode} with ${match.found_item.reporter_name} to complete the return.`
  });

  createNotification({
    recipient_contact: match.found_item.reporter_contact,
    recipient_name: match.found_item.reporter_name,
    item_id: match.found_item_id,
    match_id: match.id,
    type: 'RECOVERY_SCHEDULED',
    title: `Owner verified for "${match.found_item.title}"`,
    message: `${match.lost_item.reporter_name} passed ownership verification. Handoff location: ${suggestedLocation} (${suggestedTime}). Ask the owner for Recovery PIN ${handoffCode} upon meetup.`
  });

  return updated;
}

export function completeRecovery(matchId, providedCode) {
  const match = getMatchById(matchId);
  if (!match) throw new Error('Match not found');

  if (String(providedCode).trim() !== String(match.handoff_code).trim()) {
    throw new Error('Invalid 6-digit recovery PIN');
  }

  const updated = updateMatch(matchId, { status: 'RECOVERED' });
  updateItemStatus(match.lost_item_id, 'RECOVERED');
  updateItemStatus(match.found_item_id, 'RECOVERED');

  logAgentAction({
    agent_name: 'RecoveryAgent',
    action: `Item recovery COMPLETED for "${match.lost_item.title}"`,
    match_id: matchId,
    details: { handoffLocation: match.handoff_location }
  });

  createNotification({
    recipient_contact: match.lost_item.reporter_contact,
    recipient_name: match.lost_item.reporter_name,
    item_id: match.lost_item_id,
    match_id: matchId,
    type: 'RECOVERED',
    title: `Item Recovered: "${match.lost_item.title}"`,
    message: `Your item has been marked as recovered. Thank you for using Lost & Found AI!`
  });

  createNotification({
    recipient_contact: match.found_item.reporter_contact,
    recipient_name: match.found_item.reporter_name,
    item_id: match.found_item_id,
    match_id: matchId,
    type: 'RECOVERED',
    title: `Return Completed: "${match.found_item.title}"`,
    message: `Thank you for returning "${match.found_item.title}" to its rightful owner!`
  });

  return updated;
}

/**
 * Re-runs the Matching Agent across all open items (e.g., manual "Scan Now" trigger).
 */
export async function runFullAutonomousScan() {
  const openLost = listItems({ type: 'lost' }).filter((i) => i.status !== 'RECOVERED');
  let totalMatches = 0;
  for (const item of openLost) {
    const found = await runMatchingAgent(item);
    totalMatches += found.length;
  }
  return { scannedItems: openLost.length, matchesProcessed: totalMatches, allMatches: listMatches() };
}
