import { interactionPolicy } from 'oidc-provider';

const PASSKEY_EACH_AUTHORIZATION = 'passkey_each_authorization';

/**
 * Politique d'interaction : celle d'`oidc-provider` plus, sur le prompt `login`, une vérification
 * qui demande une passkey à CHAQUE autorisation (D-15). Elle ne se fie jamais à une session
 * existante : seule la présence d'un résultat de login dans l'interaction en cours la satisfait
 * (même motif que le contrôle `max_age` du provider).
 */
export function createInteractionPolicy(): interactionPolicy.DefaultPolicy {
  const policy = interactionPolicy.base();
  policy
    .get('login')
    ?.checks.add(
      new interactionPolicy.Check(
        PASSKEY_EACH_AUTHORIZATION,
        'une passkey est exigée à chaque autorisation',
        (ctx) =>
          ctx.oidc.result?.login === undefined
            ? interactionPolicy.Check.REQUEST_PROMPT
            : interactionPolicy.Check.NO_NEED_TO_PROMPT,
      ),
    );
  return policy;
}
