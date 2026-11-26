// Script navigateur des pages d'admin (bootstrap du premier admin, connexion, déconnexion).
// Servi tel quel par /assets/admin.js, sous la CSP `script-src 'self'` : pas de module, pas de CDN.
// `SimpleWebAuthnBrowser` vient de /assets/webauthn-browser.js, chargé juste avant.
(function () {
  'use strict';

  var errorBox = document.getElementById('error');

  var MESSAGES = {
    invalid_secret: 'Secret d’amorçage refusé.',
    invalid_input: 'Un des champs est vide, trop long ou mal formé.',
    invalid_challenge: 'La demande a expiré : recommencez.',
    verification_failed: 'La passkey n’a pas pu être vérifiée.',
    not_found: 'La création du foyer n’est pas disponible.',
    forbidden_origin: 'Cette page doit être utilisée depuis son adresse d’origine.',
    login_failed: 'Connexion refusée : la passkey n’a pas pu être vérifiée.',
    not_admin: 'Ce compte n’est pas administrateur.',
  };

  function showError(message) {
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
    return fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (response) {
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

  var actions = { bootstrap: bootstrap, login: login, logout: logout };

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
    run().catch(function (error) {
      setBusy(false);
      showError(
        error && error.name === 'NotAllowedError'
          ? 'Opération annulée ou refusée par votre appareil.'
          : 'Échec : ' + (error && error.message ? error.message : 'erreur inconnue'),
      );
    });
  });
})();
