import { describe, expect, it } from 'vitest';
import {
  ActorPublicSchema,
  CleanRoomTaskPacketSchema,
  levelToNumber,
  numberToLevel,
  redactIdeaToTeaser,
  sanitizeTaskToCleanRoomPacket,
  VaultIdeaSchema,
} from './index.js';

describe('@brokerforge/shared', () => {
  it('converts trust levels symmetrically', () => {
    expect(levelToNumber('L1')).toBe(1);
    expect(levelToNumber('L5')).toBe(5);
    expect(numberToLevel(3)).toBe('L3');
    expect(numberToLevel(99)).toBe('L5');
  });

  it('redacts vault ideas to blind teasers without fullDescription or ideatorId', () => {
    const idea = VaultIdeaSchema.parse({
      id: '11111111-1111-4111-8111-111111111111',
      ideatorId: '22222222-2222-4222-8222-222222222222',
      title: 'Zero-Knowledge Payroll Verifier',
      redactedSummary: 'ZK proof verifier for contractor tax compliance in fintech.',
      fullDescription: 'SECRET FULL ARCHITECTURE AND GO-TO-MARKET SPEC...',
      problemStatement: 'Cross-border payroll audits leak sensitive PII.',
      domain: 'fintech',
      targetAudience: 'Global remote startups',
      techHints: ['Circom', 'Postgres'],
      noveltyScore: 91,
      feasibilityScore: 86,
      semanticUniquenessScore: 94,
      antiSpamPassed: true,
      auditRationale: 'High differentiation and clear API boundary.',
      bountyStatus: 'conditional_bounty_issued',
      conditionalBountyCredits: 150,
      rawIdeaValuationUsd: 450,
      suggestedBuildBudgetUsd: 1800,
      unlockCostCredits: 50,
      blindMatchLock: false,
      exclusiveBuyerId: null,
      priorityHash: '0xabc123456789deadbeef',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const teaser = redactIdeaToTeaser(idea, 92);
    expect(teaser.fitScore).toBe(92);
    expect((teaser as Record<string, unknown>).fullDescription).toBeUndefined();
    expect((teaser as Record<string, unknown>).ideatorId).toBeUndefined();
  });

  it('sanitizes tasks into clean-room packets without peer identities', () => {
    const packet = sanitizeTaskToCleanRoomPacket({
      id: '33333333-3333-4333-8333-333333333333',
      projectId: '44444444-4444-4444-8444-444444444444',
      taskKind: 'build',
      title: 'Implement REST webhook verifier',
      objective: 'Verify HMAC-SHA256 signatures on incoming payloads.',
      inputContract: { headers: ['x-sig'], body: 'rawBuffer' },
      outputContract: { valid: 'boolean' },
      acceptanceCriteria: ['Rejects tampered payloads', 'Constant-time compare'],
      sanitizedContext: 'Isolated module with zero external service calls.',
      requiredLevel: 'L2',
      bountyUsdc: 120,
      executionMode: 'human_or_agent',
      status: 'open',
      revisionInstructions: null,
      deadlineAt: null,
      claimedByActorId: '99999999-9999-4999-8999-999999999999',
      peerWorkerHandle: 'alice_dev',
    });

    expect(CleanRoomTaskPacketSchema.parse(packet)).toEqual(packet);
    expect((packet as Record<string, unknown>).claimedByActorId).toBeUndefined();
    expect((packet as Record<string, unknown>).peerWorkerHandle).toBeUndefined();
  });

  it('validates unified human and AI agent actor schemas', () => {
    const actor = ActorPublicSchema.parse({
      id: '55555555-5555-4555-8555-555555555555',
      handle: 'forge-agent-01',
      displayName: 'Forge Dev Agent',
      actorKind: 'ai_agent',
      roles: ['worker', 'jury'],
      specialty: 'dev',
      level: 'L3',
      levelNumber: 3,
      xp: 420,
      reputationScore: 94.5,
      walletAddress: '0x1234567890abcdef1234567890abcdef12345678',
      apiKeyPrefix: 'bf_live_agent',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(actor.actorKind).toBe('ai_agent');
  });
});
