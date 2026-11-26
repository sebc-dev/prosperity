import { describe, expect, it } from 'vitest';
import { buildContextView, orderOtherMembers } from './context-view.ts';

const ALICE = '01900000-0000-7000-8000-00000000000a';
const BEA = '01900000-0000-7000-8000-00000000000b';
const CARL = '01900000-0000-7000-8000-00000000000c';
const DENIS = '01900000-0000-7000-8000-00000000000d';
const HOUSEHOLD = { name: 'Foyer Dupont' };

const SELF = {
  id: BEA,
  displayName: 'Béa',
  email: 'bea@example.test',
  role: 'admin',
  locale: 'en-GB',
  timezone: 'Europe/London',
} as const;

describe('buildContextView : identité de l’appelant', () => {
  it('rend l’identité complète, le foyer en euros et les préférences du membre', () => {
    expect(buildContextView(HOUSEHOLD, SELF, [])).toEqual({
      member: { id: BEA, display_name: 'Béa', email: 'bea@example.test', role: 'admin' },
      household: { name: 'Foyer Dupont', currency: 'EUR' },
      other_members: [],
      preferences: { locale: 'en-GB', timezone: 'Europe/London' },
      accounts: [],
      write_policy: { status: 'not_configured' },
    });
  });

  it('rend write_policy et accounts constants, quel que soit le membre', () => {
    for (const role of ['admin', 'member'] as const) {
      const view = buildContextView(HOUSEHOLD, { ...SELF, role }, [
        { id: ALICE, displayName: 'Alice' },
      ]);
      expect(view.write_policy).toEqual({ status: 'not_configured' });
      expect(view.accounts).toEqual([]);
      expect(view.member.role).toBe(role);
    }
  });
});

describe('buildContextView : other_members', () => {
  it('ne porte que display_name pour chaque autre membre', () => {
    const view = buildContextView(HOUSEHOLD, SELF, [
      { id: ALICE, displayName: 'Alice' },
      { id: CARL, displayName: 'Carl' },
    ]);
    expect(view.other_members).toEqual([{ display_name: 'Alice' }, { display_name: 'Carl' }]);
    for (const other of view.other_members) {
      expect(Object.keys(other)).toEqual(['display_name']);
    }
  });

  it('retire l’appelant même si la liste reçue le contient', () => {
    const view = buildContextView(HOUSEHOLD, SELF, [
      { id: BEA, displayName: 'Béa' },
      { id: ALICE, displayName: 'Alice' },
    ]);
    expect(view.other_members).toEqual([{ display_name: 'Alice' }]);
  });

  it('range par nom avec la collation française', () => {
    const view = buildContextView(HOUSEHOLD, SELF, [
      { id: ALICE, displayName: 'Zoé' },
      { id: CARL, displayName: 'Emma' },
      { id: DENIS, displayName: 'Éléonore' },
    ]);
    expect(view.other_members).toEqual([
      { display_name: 'Éléonore' },
      { display_name: 'Emma' },
      { display_name: 'Zoé' },
    ]);
  });

  it('garde deux homonymes, sans modifier la liste reçue', () => {
    const input = [
      { id: DENIS, displayName: 'Camille' },
      { id: ALICE, displayName: 'Zoé' },
      { id: CARL, displayName: 'Camille' },
    ];
    const view = buildContextView(HOUSEHOLD, SELF, input);
    expect(view.other_members).toEqual([
      { display_name: 'Camille' },
      { display_name: 'Camille' },
      { display_name: 'Zoé' },
    ]);
    expect(input.map((other) => other.id)).toEqual([DENIS, ALICE, CARL]);
  });
});

describe('orderOtherMembers', () => {
  const camilleD = { id: DENIS, displayName: 'Camille' };
  const camilleC = { id: CARL, displayName: 'Camille' };

  it('ordonne deux homonymes par identifiant croissant, quel que soit l’ordre d’entrée', () => {
    expect(orderOtherMembers([camilleD, camilleC])).toEqual([camilleC, camilleD]);
    expect(orderOtherMembers([camilleC, camilleD])).toEqual([camilleC, camilleD]);
  });

  it('range par nom avant l’identifiant, avec la collation française', () => {
    const zoe = { id: ALICE, displayName: 'Zoé' };
    const eleonore = { id: BEA, displayName: 'Éléonore' };
    const emma = { id: CARL, displayName: 'Emma' };
    expect(orderOtherMembers([zoe, emma, eleonore])).toEqual([eleonore, emma, zoe]);
  });

  it('ne modifie pas la liste reçue et rend une liste vide pour une liste vide', () => {
    const input = [camilleD, camilleC];
    orderOtherMembers(input);
    expect(input).toEqual([camilleD, camilleC]);
    expect(orderOtherMembers([])).toEqual([]);
  });
});
