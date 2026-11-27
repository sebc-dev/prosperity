// Script navigateur des pages d'admin (bootstrap du premier admin, connexion, déconnexion, invitations, révocation, promotion, rattachement et réactivation de membres).
// Servi tel quel par /assets/admin.js, sous la CSP `script-src 'self'` : pas de module, pas de CDN.
// `SimpleWebAuthnBrowser` vient de /assets/webauthn-browser.js, chargé juste avant.
(function () {
  'use strict';

  var MESSAGES = {
    invalid_secret: 'Secret d’amorçage refusé.',
    invalid_input: 'Un des champs est vide, trop long ou mal formé.',
    invalid_challenge: 'La demande a expiré : recommencez.',
    verification_failed: 'La passkey n’a pas pu être vérifiée.',
    not_found: 'La création du foyer n’est pas disponible.',
    forbidden_origin: 'Cette page doit être utilisée depuis son adresse d’origine.',
    login_failed: 'Connexion refusée : la passkey n’a pas pu être vérifiée.',
    not_admin: 'Ce compte n’est pas administrateur.',
    step_up_required: 'La vérification de votre passkey a été refusée : recommencez.',
    forbidden: 'Opération refusée.',
    email_taken: 'Cette étiquette d’email est déjà portée par un membre.',
    invitation_final: 'Cette invitation est déjà utilisée ou révoquée.',
    already_revoked: 'Ce membre est déjà révoqué.',
    last_admin: 'Impossible : ce membre est le dernier administrateur actif du foyer.',
    already_admin: 'Ce membre est déjà administrateur.',
    target_revoked: 'Ce membre est révoqué : il ne peut pas être promu.',
    invalid_duration: 'La durée du lien doit être comprise entre 1 et 168 heures.',
    member_revoked: 'Ce membre est révoqué : utilisez « Réactiver ».',
    member_active: 'Ce membre est actif : aucune réactivation n’est nécessaire.',
  };

  // La boîte d'erreur est relue à chaque appel : la page est remplacée après une création.
  function showError(message) {
    var errorBox = document.getElementById('error');
    if (errorBox) {
      errorBox.textContent = message;
    }
  }

  function setBusy(busy) {
    document.querySelectorAll('button[data-action]').forEach(function (button) {
      button.disabled = busy;
    });
  }

  function field(id) {
    var input = document.getElementById(id);
    return input instanceof HTMLInputElement ? input : null;
  }

  function valueOf(id) {
    var input = field(id);
    return input ? input.value : '';
  }

  // Les POST partent de cette origine : le navigateur pose `Origin` et `Sec-Fetch-Site`, que le serveur exige.
  function postJson(path, body) {
    return post(path, body, 'json');
  }

  // `kind` : 'json' pour une réponse JSON, 'text' pour une page HTML rendue par le serveur.
  function post(path, body, kind) {
    return fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (response) {
      if (response.ok && kind === 'text') {
        return response.text();
      }
      return response.json().then(
        function (data) {
          if (!response.ok) {
            var code = data && data.error ? data.error : '';
            throw new Error(
              Object.prototype.hasOwnProperty.call(MESSAGES, code)
                ? MESSAGES[code]
                : response.status === 429
                  ? 'Trop d’essais : patientez une minute.'
                  : 'erreur ' + response.status,
            );
          }
          return data;
        },
        function () {
          throw new Error('réponse inattendue du serveur (' + response.status + ')');
        },
      );
    });
  }

  // Le secret quitte le champ dès l'envoi : il ne reste pas dans la page.
  function bootstrap() {
    var request = {
      secret: valueOf('secret'),
      householdName: valueOf('household-name'),
      displayName: valueOf('display-name'),
      email: valueOf('email'),
    };
    var secretField = field('secret');
    if (secretField) {
      secretField.value = '';
    }
    return postJson('/bootstrap/options', request)
      .then(function (optionsJSON) {
        return SimpleWebAuthnBrowser.startRegistration({ optionsJSON: optionsJSON });
      })
      .then(function (registration) {
        return postJson('/bootstrap/verify', registration);
      })
      .then(function () {
        location.assign('/');
      });
  }

  // Connexion : assertion de la passkey (UV exigée par le serveur), puis page des membres.
  function login() {
    return postJson('/login/options', {})
      .then(function (optionsJSON) {
        return SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: optionsJSON });
      })
      .then(function (assertion) {
        return postJson('/login/verify', assertion);
      })
      .then(function () {
        location.assign('/');
      });
  }

  function logout() {
    return postJson('/logout', {}).then(function () {
      location.assign('/login');
    });
  }

  // Step-up : une assertion fraîche de la passkey de l'admin, liée à cet acte et à ses paramètres.
  function stepUp(action, params) {
    return postJson('/stepup/options', { action: action, params: params }).then(
      function (optionsJSON) {
        return SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: optionsJSON });
      },
    );
  }

  // La réponse de création est une page qui porte le code : elle remplace le corps, sans scripts
  // (le script de cette page reste actif, ses écouteurs sont portés par le document).
  function showPage(pageHtml) {
    var parsed = new DOMParser().parseFromString(pageHtml, 'text/html');
    parsed.querySelectorAll('script').forEach(function (script) {
      script.remove();
    });
    document.body.replaceChildren.apply(
      document.body,
      Array.from(parsed.body.childNodes).map(function (node) {
        return document.importNode(node, true);
      }),
    );
  }

  function createInvitation() {
    var params = { emailLabel: valueOf('invite-email'), displayName: valueOf('invite-name') };
    return stepUp('invitation.create', params)
      .then(function (assertion) {
        return post(
          '/invitations',
          { emailLabel: params.emailLabel, displayName: params.displayName, assertion: assertion },
          'text',
        );
      })
      .then(showPage);
  }

  function revokeInvitation(button) {
    var id = button.getAttribute('data-id') || '';
    return stepUp('invitation.revoke', { invitationId: id })
      .then(function (assertion) {
        return postJson('/invitations/' + encodeURIComponent(id) + '/revoke', {
          assertion: assertion,
        });
      })
      .then(function () {
        location.assign('/invitations');
      });
  }

  // Révocation d'un membre : step-up lié à l'acte et à l'identifiant de la cible, puis l'acte ;
  // la page est rechargée pour montrer le nouveau statut.
  function revokeMember(button) {
    var id = button.getAttribute('data-id') || '';
    return stepUp('member.revoke', { memberId: id })
      .then(function (assertion) {
        return postJson('/members/' + encodeURIComponent(id) + '/revoke', {
          assertion: assertion,
        });
      })
      .then(function () {
        location.assign('/');
      });
  }

  // Promotion : un acte séparé de la révocation, avec son propre step-up lié à l'identifiant de la cible.
  function promoteMember(button) {
    var id = button.getAttribute('data-id') || '';
    return stepUp('member.promote', { memberId: id })
      .then(function (assertion) {
        return postJson('/members/' + encodeURIComponent(id) + '/promote', {
          assertion: assertion,
        });
      })
      .then(function () {
        location.assign('/');
      });
  }

  // Lien de rattachement (nouvel appareil d'un membre actif) : step-up lié à l'acte, au membre et à la
  // durée ; la réponse est la page qui porte le code, affiché une seule fois.
  function issueLink(button) {
    var id = button.getAttribute('data-id') || '';
    var hours = valueOf('link-hours').trim();
    return stepUp('reattachment.issue', { memberId: id, hours: hours })
      .then(function (assertion) {
        return post(
          '/members/' + encodeURIComponent(id) + '/reattachment-link',
          { hours: hours, assertion: assertion },
          'text',
        );
      })
      .then(showPage);
  }

  // Réactivation d'un membre révoqué : un lien à usage unique, affiché une seule fois.
  function reactivateMember(button) {
    var id = button.getAttribute('data-id') || '';
    return stepUp('member.reactivate', { memberId: id })
      .then(function (assertion) {
        return post(
          '/members/' + encodeURIComponent(id) + '/reactivate',
          { assertion: assertion },
          'text',
        );
      })
      .then(showPage);
  }

  var actions = {
    bootstrap: bootstrap,
    login: login,
    logout: logout,
    'create-invitation': createInvitation,
    'revoke-invitation': revokeInvitation,
    'revoke-member': revokeMember,
    'promote-member': promoteMember,
    'issue-link': issueLink,
    'reactivate-member': reactivateMember,
  };

  document.addEventListener('click', function (event) {
    var button =
      event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    var name = button ? button.getAttribute('data-action') : null;
    if (name === null || !Object.prototype.hasOwnProperty.call(actions, name)) {
      return;
    }
    var run = actions[name];
    showError('');
    setBusy(true);
    run(button).catch(function (error) {
      setBusy(false);
      showError(
        error && error.name === 'NotAllowedError'
          ? 'Opération annulée ou refusée par votre appareil.'
          : 'Échec : ' + (error && error.message ? error.message : 'erreur inconnue'),
      );
    });
  });
})();
