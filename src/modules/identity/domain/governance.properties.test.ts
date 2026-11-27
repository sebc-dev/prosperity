import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import { decidePromotion, decideRevocation } from './governance.ts';
import type { GovernedMember } from './governance.ts';

type Act = 'promote' | 'revoke';

interface Command {
  readonly act: Act;
  readonly actorIndex: number;
  readonly targetIndex: number;
}

const MAX_MEMBERS = 5;

const command: fc.Arbitrary<Command> = fc.record({
  act: fc.constantFrom('promote' as const, 'revoke' as const),
  actorIndex: fc.nat(MAX_MEMBERS - 1),
  targetIndex: fc.nat(MAX_MEMBERS - 1),
});

/** 1 à 5 membres, dont au moins un admin actif au départ (le foyer vient d'être créé). */
const household = fc
  .tuple(
    fc.array(
      fc.record({
        role: fc.constantFrom('admin' as const, 'member' as const),
        status: fc.constantFrom('active' as const, 'revoked' as const),
      }),
      { minLength: 0, maxLength: MAX_MEMBERS - 1 },
    ),
    fc.array(command, { maxLength: 30 }),
  )
  .map(([others, commands]) => ({
    members: [{ role: 'admin' as const, status: 'active' as const }, ...others].map(
      (member, index): GovernedMember => ({ id: `m${String(index)}`, ...member }),
    ),
    commands,
  }));

function activeAdmins(members: readonly GovernedMember[]): readonly GovernedMember[] {
  return members.filter((member) => member.role === 'admin' && member.status === 'active');
}

/** Applique un acte comme le fait l'application : décision du domaine, effet seulement si accepté. */
function apply(members: readonly GovernedMember[], { act, actorIndex, targetIndex }: Command) {
  const actor = members[actorIndex % members.length];
  const target = members[targetIndex % members.length];
  const accepted =
    act === 'promote'
      ? decidePromotion({ actor, target }).ok
      : decideRevocation({
          actor,
          target,
          activeAdminIds: activeAdmins(members).map((admin) => admin.id),
        }).ok;
  if (!accepted || target === undefined) {
    return { members, accepted };
  }
  const changed: GovernedMember =
    act === 'promote' ? { ...target, role: 'admin' } : { ...target, status: 'revoked' };
  return {
    members: members.map((member) => (member.id === target.id ? changed : member)),
    accepted,
  };
}

test.prop([household])(
  'aucune suite d’actes acceptés par le domaine ne laisse zéro admin actif',
  ({ members, commands }) => {
    let state: readonly GovernedMember[] = members;
    expect(activeAdmins(state).length).toBeGreaterThanOrEqual(1);
    for (const next of commands) {
      state = apply(state, next).members;
      expect(activeAdmins(state).length).toBeGreaterThanOrEqual(1);
    }
  },
);

test.prop([household])(
  'un acte refusé ne change rien, un acte accepté change exactement la cible',
  ({ members, commands }) => {
    let state: readonly GovernedMember[] = members;
    for (const next of commands) {
      const result = apply(state, next);
      const changedIds = result.members
        .filter((member, index) => member !== state[index])
        .map((member) => member.id);
      expect(changedIds).toHaveLength(result.accepted ? 1 : 0);
      state = result.members;
    }
  },
);
