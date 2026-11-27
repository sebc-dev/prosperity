import { z } from 'zod';
import { adminStepUp } from './admin.ts';
import { startInvitationJourney } from './invitation-journey.ts';
import type { InvitationJourney } from './invitation-journey.ts';
import { seedMember, seedPasskey } from './members.ts';
import { answerConsent, createPkce, loginWithPasskey, redeemWithInvitation } from './oauth-flow.ts';
import type { Browser, Observed } from './oauth-flow.ts';
import type { VirtualAuthenticator } from './virtual-authenticator.ts';

const LINK_FORMAT = /ATT-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/u;

/** Réponse de l'admin à une demande de lien : le statut HTTP et, si émis, le code lu dans la page. */
interface AdminLinkResponse {
  readonly status: number;
  readonly code: string | undefined;
  readonly body: string;
  readonly headers: Observed['headers'];
}

/** Le parcours d'un membre qui entre dans Claude : un navigateur et ses étapes jusqu'au jeton. */
export type EnterStep = (
  browser: Browser,
  interactionUrl: string,
) => Promise<{ readonly page: Observed; readonly external: URL | undefined }>;

/** Foyer du parcours des invitations, plus Bob : membre actif avec une passkey sur l'origine publique. */
export interface ReattachmentJourney extends InvitationJourney {
  readonly bobId: string;
  /** La passkey que Bob possède déjà (appareil d'origine). */
  readonly bobDevice: VirtualAuthenticator;
  /** L'admin émet un lien de rattachement par la page des membres (step-up compris). */
  issueLinkByPage(memberId: string, hours?: string): Promise<AdminLinkResponse>;
  /** L'admin réactive un membre révoqué par la page des membres (step-up compris). */
  reactivateByPage(memberId: string): Promise<AdminLinkResponse>;
  /** L'admin révoque un membre par la page des membres (step-up compris) ; rend le statut HTTP. */
  revokeMemberByPage(memberId: string): Promise<number>;
  /**
   * Parcours OAuth complet : `/authorize`, `enter` (login ou code), consentement, échange du code ;
   * rend le jeton d'accès.
   */
  tokenVia(enter: EnterStep): Promise<string>;
  /** `get_household_context` : l'identifiant du membre vu par Claude avec ce jeton. */
  memberIdOf(accessToken: string): Promise<string>;
}

const Context = z.object({ member: z.object({ id: z.string() }) });

function linkResponse(response: Observed): AdminLinkResponse {
  return {
    status: response.status,
    code: LINK_FORMAT.exec(response.text)?.[0],
    body: response.text,
    headers: response.headers,
  };
}

type Actions = Pick<
  ReattachmentJourney,
  'issueLinkByPage' | 'reactivateByPage' | 'revokeMemberByPage'
>;

function adminActions(journey: InvitationJourney): Actions {
  const { admin } = journey;
  return {
    async issueLinkByPage(memberId, hours = '24') {
      const assertion = await adminStepUp(admin, 'reattachment.issue', { memberId, hours });
      const response = await admin.client.post(
        `/members/${memberId}/reattachment-link`,
        { hours, assertion },
        { cookie: admin.cookie },
      );
      return linkResponse({ ...response, url: '' });
    },
    async reactivateByPage(memberId) {
      const assertion = await adminStepUp(admin, 'member.reactivate', { memberId });
      const response = await admin.client.post(
        `/members/${memberId}/reactivate`,
        { assertion },
        { cookie: admin.cookie },
      );
      return linkResponse({ ...response, url: '' });
    },
    async revokeMemberByPage(memberId) {
      const assertion = await adminStepUp(admin, 'member.revoke', { memberId });
      const response = await admin.client.post(
        `/members/${memberId}/revoke`,
        { assertion },
        { cookie: admin.cookie },
      );
      return response.status;
    },
  };
}

/** Entrée par passkey existante : le login de la page. */
export function enterWithPasskey(authenticator: VirtualAuthenticator): EnterStep {
  return (browser, interactionUrl) => loginWithPasskey(browser, interactionUrl, authenticator);
}

/** Entrée par un code `INV-` ou `ATT-` : contrôle, enrôlement de l'authentificateur, redirection suivie. */
export function enterWithCode(authenticator: VirtualAuthenticator, code: string): EnterStep {
  return (browser, interactionUrl) =>
    redeemWithInvitation(browser, interactionUrl, authenticator, code);
}

export async function startReattachmentJourney(): Promise<ReattachmentJourney> {
  const journey = await startInvitationJourney();
  const bobDevice = journey.newAuthenticator();
  const bobId = await seedMember(journey.db, {
    displayName: 'Bob',
    email: 'bob@example.test',
    role: 'member',
  });
  await seedPasskey(journey.db, bobId, bobDevice);
  return {
    ...journey,
    bobId,
    bobDevice,
    ...adminActions(journey),
    async tokenVia(enter) {
      const browser = journey.newBrowser();
      const pkce = createPkce();
      const interaction = await journey.startAuthorization(browser, pkce);
      const entered = await enter(browser, interaction);
      // Un consentement déjà accordé (même client, même membre) mène directement au callback.
      const done =
        entered.external === undefined
          ? await answerConsent(browser, entered.page.url, 'consent')
          : entered;
      return journey.exchange(browser, pkce, done.external?.searchParams.get('code') ?? '');
    },
    async memberIdOf(accessToken) {
      return Context.parse(await journey.householdContext(accessToken)).member.id;
    },
  };
}
