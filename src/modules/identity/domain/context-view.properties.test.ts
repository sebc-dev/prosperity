import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import { buildContextView } from './context-view.ts';

interface GeneratedMember {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly role: 'admin' | 'member';
  readonly locale: string;
  readonly timezone: string;
}

const member: fc.Arbitrary<GeneratedMember> = fc.record({
  id: fc.uuid({ version: 7 }),
  displayName: fc.string({ minLength: 1, maxLength: 12 }),
  email: fc.emailAddress(),
  role: fc.constantFrom('admin' as const, 'member' as const),
  locale: fc.constantFrom('fr-FR', 'en-GB'),
  timezone: fc.constantFrom('Europe/Paris', 'Europe/London'),
});

/** 1 à 8 membres d'identifiants distincts, plus l'indice de l'appelant dans la liste. */
const household = fc
  .uniqueArray(member, { minLength: 1, maxLength: 8, selector: (m) => m.id })
  .chain((members) =>
    fc.record({ members: fc.constant(members), callerIndex: fc.nat(members.length - 1) }),
  );

function viewFor(members: readonly GeneratedMember[], callerIndex: number) {
  const self = members.at(callerIndex);
  if (self === undefined) {
    throw new Error('indice d’appelant hors de la liste générée');
  }
  const others = members.filter((_, index) => index !== callerIndex);
  return { self, others, view: buildContextView({ name: 'Foyer' }, self, others) };
}

test.prop([household])(
  'aucune entrée de other_members ne porte email, role ou id : seulement display_name',
  ({ members, callerIndex }) => {
    const { view } = viewFor(members, callerIndex);
    for (const entry of view.other_members) {
      expect(Object.keys(entry)).toEqual(['display_name']);
      expect(entry).not.toHaveProperty('email');
      expect(entry).not.toHaveProperty('role');
      expect(entry).not.toHaveProperty('id');
    }
  },
);

test.prop([household])(
  'other_members compte exactement les autres membres et l’appelant n’y figure jamais',
  ({ members, callerIndex }) => {
    const { self, others, view } = viewFor(members, callerIndex);
    expect(view.other_members).toHaveLength(others.length);
    const byName = (a: string, b: string): number => a.localeCompare(b, 'en');
    expect(view.other_members.map((o) => o.display_name).toSorted(byName)).toEqual(
      others.map((o) => o.displayName).toSorted(byName),
    );
    // Même si l'annuaire renvoyait l'appelant parmi les autres, il est retiré.
    const withSelf = buildContextView({ name: 'Foyer' }, self, members);
    expect(withSelf.other_members).toEqual(view.other_members);
  },
);

test.prop([household])(
  'la sortie ne contient ni l’email ni l’identifiant d’un autre membre',
  ({ members, callerIndex }) => {
    const { others, view } = viewFor(members, callerIndex);
    const raw = JSON.stringify(view);
    for (const other of others) {
      expect(raw).not.toContain(other.id);
      expect(raw).not.toContain(other.email);
    }
  },
);

test.prop([household])(
  'write_policy, accounts et devise sont constants pour tout appelant',
  ({ members, callerIndex }) => {
    const { self, view } = viewFor(members, callerIndex);
    expect(view.write_policy).toEqual({ status: 'not_configured' });
    expect(view.accounts).toEqual([]);
    expect(view.household).toEqual({ name: 'Foyer', currency: 'EUR' });
    expect(view.member.id).toBe(self.id);
    expect(view.member.role).toBe(self.role);
  },
);
