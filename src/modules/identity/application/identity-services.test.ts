import { describe, expect, it } from 'vitest';
import { createFakeMemberDirectory } from '../../../../test/support/identity-fakes.ts';
import type { FakeDirectoryOptions } from '../../../../test/support/identity-fakes.ts';
import { buildContextView } from '../domain/context-view.ts';
import { createIdentityServices } from './identity-services.ts';

const ALICE = '01900000-0000-7000-8000-00000000000a';
const BEA = '01900000-0000-7000-8000-00000000000b';
const CARL = '01900000-0000-7000-8000-00000000000c';
const DENIS = '01900000-0000-7000-8000-00000000000d';
const HOUSEHOLD = { name: 'Foyer Dupont', currency: 'EUR' } as const;

function servicesWith(options: FakeDirectoryOptions) {
  return createIdentityServices({ directory: createFakeMemberDirectory(options) });
}

describe('resolveActivePrincipal', () => {
  const services = servicesWith({
    household: HOUSEHOLD,
    members: [
      { id: ALICE, displayName: 'Alice', role: 'admin' },
      { id: BEA, displayName: 'Béa', role: 'member' },
      { id: DENIS, displayName: 'Denis', status: 'revoked' },
    ],
  });

  it('rend le principal d’un membre actif avec son rôle', async () => {
    expect(await services.resolveActivePrincipal(ALICE)).toEqual({
      memberId: ALICE,
      role: 'admin',
    });
    expect(await services.resolveActivePrincipal(BEA)).toEqual({ memberId: BEA, role: 'member' });
  });

  it('ne rend rien pour un membre absent ou révoqué', async () => {
    expect(await services.resolveActivePrincipal(CARL)).toBeUndefined();
    expect(await services.resolveActivePrincipal(DENIS)).toBeUndefined();
  });
});

describe('getHouseholdContext', () => {
  it('rend household-not-initialized quand le foyer n’est pas amorcé', async () => {
    const services = servicesWith({ members: [{ id: ALICE, displayName: 'Alice' }] });
    expect(await services.getHouseholdContext({ memberId: ALICE, role: 'member' })).toEqual({
      ok: false,
      error: 'household-not-initialized',
    });
  });

  it('rend member-not-found pour un membre révoqué ou inconnu', async () => {
    const services = servicesWith({
      household: HOUSEHOLD,
      members: [{ id: DENIS, displayName: 'Denis', status: 'revoked' }],
    });
    expect(await services.getHouseholdContext({ memberId: DENIS, role: 'member' })).toEqual({
      ok: false,
      error: 'member-not-found',
    });
    expect(await services.getHouseholdContext({ memberId: CARL, role: 'member' })).toEqual({
      ok: false,
      error: 'member-not-found',
    });
  });

  it('assemble la vue D-16 depuis les données du membre relues dans l’annuaire', async () => {
    const services = servicesWith({
      household: HOUSEHOLD,
      members: [
        {
          id: BEA,
          displayName: 'Béa',
          email: 'bea@example.test',
          role: 'admin',
          locale: 'en-GB',
          timezone: 'Europe/London',
        },
      ],
    });
    // Le rôle du principal fourni n'est pas celui de la base : la vue suit la base (D-16).
    expect(await services.getHouseholdContext({ memberId: BEA, role: 'member' })).toEqual({
      ok: true,
      value: {
        member: { id: BEA, display_name: 'Béa', email: 'bea@example.test', role: 'admin' },
        household: { name: 'Foyer Dupont', currency: 'EUR' },
        other_members: [],
        preferences: { locale: 'en-GB', timezone: 'Europe/London' },
        accounts: [],
        write_policy: { status: 'not_configured' },
      },
    });
  });
});

describe('other_members', () => {
  it('exclut l’appelant, ignore les révoqués et ne porte que display_name', async () => {
    const services = servicesWith({
      household: HOUSEHOLD,
      members: [
        { id: ALICE, displayName: 'Alice', email: 'alice@example.test', role: 'admin' },
        { id: BEA, displayName: 'Béa' },
        { id: CARL, displayName: 'Carl' },
        { id: DENIS, displayName: 'Denis', status: 'revoked' },
      ],
    });
    const result = await services.getHouseholdContext({ memberId: BEA, role: 'member' });
    expect(result.ok && result.value.other_members).toEqual([
      { display_name: 'Alice' },
      { display_name: 'Carl' },
    ]);
    expect(JSON.stringify(result)).not.toContain('alice@example.test');
    expect(JSON.stringify(result)).not.toContain('admin');
  });

  it('retire l’appelant même si l’annuaire le renvoie parmi les autres', async () => {
    const services = servicesWith({
      household: HOUSEHOLD,
      includeCallerInOthers: true,
      members: [
        { id: ALICE, displayName: 'Alice' },
        { id: BEA, displayName: 'Béa' },
      ],
    });
    const result = await services.getHouseholdContext({ memberId: BEA, role: 'member' });
    expect(result.ok && result.value.other_members).toEqual([{ display_name: 'Alice' }]);
  });

  it('trie par nom affiché, puis par identifiant pour deux homonymes', async () => {
    const services = servicesWith({
      household: HOUSEHOLD,
      members: [
        { id: ALICE, displayName: 'Zoé' },
        { id: DENIS, displayName: 'Camille' },
        { id: CARL, displayName: 'Camille' },
        { id: BEA, displayName: 'Béa' },
      ],
    });
    const viewed = await services.getHouseholdContext({ memberId: BEA, role: 'member' });
    expect(viewed.ok && viewed.value.other_members).toEqual([
      { display_name: 'Camille' },
      { display_name: 'Camille' },
      { display_name: 'Zoé' },
    ]);
  });
});

describe('délégation à buildContextView', () => {
  it('rend exactement la vue du domaine pour les données de l’annuaire', async () => {
    const services = servicesWith({
      household: HOUSEHOLD,
      members: [
        { id: ALICE, displayName: 'Alice', email: 'alice@example.test', role: 'admin' },
        { id: BEA, displayName: 'Béa', email: 'bea@example.test' },
        { id: CARL, displayName: 'Carl' },
        { id: DENIS, displayName: 'Denis', status: 'revoked' },
      ],
    });
    const result = await services.getHouseholdContext({ memberId: BEA, role: 'member' });
    expect(result).toEqual({
      ok: true,
      value: buildContextView(
        HOUSEHOLD,
        {
          id: BEA,
          displayName: 'Béa',
          email: 'bea@example.test',
          role: 'member',
          locale: 'fr-FR',
          timezone: 'Europe/Paris',
        },
        [
          { id: ALICE, displayName: 'Alice' },
          { id: CARL, displayName: 'Carl' },
        ],
      ),
    });
  });
});
