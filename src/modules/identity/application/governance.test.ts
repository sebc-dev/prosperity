import { describe, expect, it } from 'vitest';
import { fixedClock } from '../../../shared/clock.ts';
import type { GovernedMember } from '../domain/governance.ts';
import { promoteMember, revokeMember } from './governance.ts';
import type {
  GovernanceTransaction,
  GovernanceUnitOfWork,
  LockedMembers,
  MemberGovernanceStore,
} from './ports.ts';

const ALICE = '01900000-0000-7000-8000-00000000000a';
const BRUNO = '01900000-0000-7000-8000-00000000000b';
const CHLOE = '01900000-0000-7000-8000-00000000000c';
const NOW = Temporal.Instant.from('2026-06-01T12:00:00Z');

function member(id: string, override: Partial<GovernedMember> = {}): GovernedMember {
  return { id, role: 'member', status: 'active', ...override };
}

/** Faux en mémoire : chaque écriture est tracée dans l'ordre, sous une seule transaction. */
function fakeGovernance(members: readonly GovernedMember[]) {
  const trace: string[] = [];
  const locks: (readonly string[])[] = [];
  const store: MemberGovernanceStore = {
    lockMembers(ids): Promise<LockedMembers> {
      locks.push(ids);
      return Promise.resolve({
        requested: members.filter((candidate) => ids.includes(candidate.id)),
        activeAdminIds: members
          .filter((candidate) => candidate.role === 'admin' && candidate.status === 'active')
          .map((candidate) => candidate.id),
      });
    },
    markRevoked(memberId, now) {
      trace.push(`status:${memberId}:revoked@${now.toString()}`);
      return Promise.resolve();
    },
    disablePasskeys(memberId, now) {
      trace.push(`passkeys:${memberId}@${now.toString()}`);
      return Promise.resolve();
    },
    deleteOAuthPayloads(memberId) {
      trace.push(`payloads:${memberId}`);
      return Promise.resolve();
    },
    revokeAdminSessions(memberId, now) {
      trace.push(`sessions:${memberId}@${now.toString()}`);
      return Promise.resolve();
    },
    setRole(memberId, role) {
      trace.push(`role:${memberId}:${role}`);
      return Promise.resolve();
    },
  };
  const transactions: string[] = [];
  const tx: GovernanceTransaction = {
    members: store,
    audit: {
      append(entry) {
        const target = entry.targetMemberId ?? '-';
        const actor = entry.actor.kind === 'member' ? entry.actor.memberId : entry.actor.kind;
        trace.push(`audit:${entry.action}:${actor}->${target}@${entry.occurredAt.toString()}`);
        return Promise.resolve();
      },
    },
  };
  const unitOfWork: GovernanceUnitOfWork = {
    async transact(work) {
      transactions.push('begin');
      const result = await work(tx);
      transactions.push('commit');
      return result;
    },
  };
  const deps = { unitOfWork, clock: fixedClock(NOW) };
  return { deps, trace, locks, transactions };
}

const ADMIN_ALICE = member(ALICE, { role: 'admin' });
const ADMIN_CHLOE = member(CHLOE, { role: 'admin' });
const ACTOR = { memberId: ALICE, role: 'admin' } as const;

describe('revokeMember : succès', () => {
  it('écrit statut, passkeys, payloads, sessions puis audit, dans cet ordre et une transaction', async () => {
    const fake = fakeGovernance([ADMIN_ALICE, member(BRUNO)]);

    const result = await revokeMember(fake.deps, ACTOR, BRUNO);

    expect(result).toEqual({ ok: true, value: { memberId: BRUNO } });
    expect(fake.trace).toEqual([
      `status:${BRUNO}:revoked@2026-06-01T12:00:00Z`,
      `passkeys:${BRUNO}@2026-06-01T12:00:00Z`,
      `payloads:${BRUNO}`,
      `sessions:${BRUNO}@2026-06-01T12:00:00Z`,
      `audit:member.revoke:${ALICE}->${BRUNO}@2026-06-01T12:00:00Z`,
    ]);
    expect(fake.transactions).toEqual(['begin', 'commit']);
  });

  it('verrouille l’acteur et la cible, et juge sur ce que le verrou a relu', async () => {
    const fake = fakeGovernance([ADMIN_ALICE, member(BRUNO)]);

    await revokeMember(fake.deps, ACTOR, BRUNO);

    expect(fake.locks).toEqual([[ALICE, BRUNO]]);
  });

  it('accepte l’auto-révocation quand un autre admin reste actif, et trace l’acteur', async () => {
    const fake = fakeGovernance([ADMIN_ALICE, ADMIN_CHLOE]);

    const result = await revokeMember(fake.deps, ACTOR, ALICE);

    expect(result).toEqual({ ok: true, value: { memberId: ALICE } });
    expect(fake.trace.at(-1)).toBe(`audit:member.revoke:${ALICE}->${ALICE}@2026-06-01T12:00:00Z`);
  });
});

describe('revokeMember : refus sans aucune écriture', () => {
  it.each([
    ['acteur non admin', [member(ALICE), member(BRUNO)], ALICE, 'not-admin'],
    ['acteur révoqué', [member(ALICE, { role: 'admin', status: 'revoked' })], BRUNO, 'not-admin'],
    ['cible absente', [ADMIN_ALICE], BRUNO, 'target-not-found'],
    [
      'cible déjà révoquée',
      [ADMIN_ALICE, member(BRUNO, { status: 'revoked' })],
      BRUNO,
      'already-revoked',
    ],
    ['dernier admin (auto-révocation)', [ADMIN_ALICE, member(BRUNO)], ALICE, 'last-admin'],
  ] as const)('%s', async (_label, members, targetId, error) => {
    const fake = fakeGovernance(members);

    const result = await revokeMember(fake.deps, ACTOR, targetId);

    expect(result).toEqual({ ok: false, error });
    expect(fake.trace).toEqual([]);
  });

  it('lit l’acteur en base : un acteur du jeton devenu membre n’a plus de pouvoir', async () => {
    const fake = fakeGovernance([member(ALICE), member(BRUNO)]);

    const result = await revokeMember(fake.deps, { memberId: ALICE, role: 'admin' }, BRUNO);

    expect(result).toEqual({ ok: false, error: 'not-admin' });
    expect(fake.trace).toEqual([]);
  });
});

describe('promoteMember', () => {
  it('passe le rôle à admin puis écrit l’audit `member.promote`, en une transaction', async () => {
    const fake = fakeGovernance([ADMIN_ALICE, member(BRUNO)]);

    const result = await promoteMember(fake.deps, ACTOR, BRUNO);

    expect(result).toEqual({ ok: true, value: { memberId: BRUNO } });
    expect(fake.trace).toEqual([
      `role:${BRUNO}:admin`,
      `audit:member.promote:${ALICE}->${BRUNO}@2026-06-01T12:00:00Z`,
    ]);
    expect(fake.transactions).toEqual(['begin', 'commit']);
    expect(fake.locks).toEqual([[ALICE, BRUNO]]);
  });

  it.each([
    ['acteur non admin', [member(ALICE), member(BRUNO)], BRUNO, 'not-admin'],
    ['cible absente', [ADMIN_ALICE], BRUNO, 'target-not-found'],
    [
      'cible révoquée',
      [ADMIN_ALICE, member(BRUNO, { status: 'revoked' })],
      BRUNO,
      'target-revoked',
    ],
    ['cible déjà admin', [ADMIN_ALICE, ADMIN_CHLOE], CHLOE, 'already-admin'],
  ] as const)('refuse sans écrire : %s', async (_label, members, targetId, error) => {
    const fake = fakeGovernance(members);

    const result = await promoteMember(fake.deps, ACTOR, targetId);

    expect(result).toEqual({ ok: false, error });
    expect(fake.trace).toEqual([]);
  });
});
