// Script navigateur des pages d'autorisation (login par passkey, entrée par invitation, consentement).
// Servi tel quel par /assets/interaction.js, sous la CSP `script-src 'self'` : pas de module, pas de CDN.
// `SimpleWebAuthnBrowser` vient de /assets/webauthn-browser.js, chargé juste avant.
(function () {
  'use strict';

  var base = document.body.getAttribute('data-interaction');
  var errorBox = document.getElementById('error');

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

  // Les POST partent de cette origine : le navigateur pose `Origin` et `Sec-Fetch-Site`, que le serveur exige.
  function postJson(path, body) {
    return fetch(base + path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (response) {
      return response.json().then(
        function (data) {
          if (!response.ok) {
            throw new Error(data && data.error ? data.error : 'erreur ' + response.status);
          }
          return data;
        },
        function () {
          throw new Error('réponse inattendue du serveur (' + response.status + ')');
        },
      );
    });
  }

  // La redirection rendue par le serveur mène au client (claude.ai) ou à la suite de l'autorisation.
  function follow(result) {
    var target;
    try {
      target = new URL(result.redirectTo);
    } catch (error) {
      throw new Error('redirection invalide');
    }
    if (target.protocol !== 'https:') {
      throw new Error('redirection invalide');
    }
    location.assign(target.href);
  }

  function loginWithPasskey() {
    return postJson('/passkey/options', {})
      .then(function (optionsJSON) {
        return SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: optionsJSON });
      })
      .then(function (assertion) {
        return postJson('/passkey/verify', assertion);
      })
      .then(follow);
  }

  // Entrée par code : le code est contrôlé sans être consommé (options d'enrôlement), la passkey
  // est créée, puis l'enrôlement consomme le code et ouvre la session du membre (nouveau membre pour
  // une invitation ; même membre pour un rattachement).
  function redeemInvitation() {
    var field = document.getElementById('invitation-code');
    var code = field && 'value' in field ? String(field.value).trim() : '';
    if (code === '') {
      return Promise.reject(new Error('saisissez le code reçu'));
    }
    return postJson('/code/check', { code: code })
      .then(function (optionsJSON) {
        return SimpleWebAuthnBrowser.startRegistration({ optionsJSON: optionsJSON });
      })
      .then(function (registration) {
        return postJson('/code/register', registration);
      })
      .then(follow);
  }

  function showInvitation() {
    var panel = document.getElementById('invitation');
    if (panel) {
      panel.hidden = false;
    }
    var field = document.getElementById('invitation-code');
    if (field) {
      field.focus();
    }
    return Promise.resolve().then(function () {
      setBusy(false);
    });
  }

  var actions = {
    'passkey-login': loginWithPasskey,
    'invitation-show': showInvitation,
    'invitation-redeem': redeemInvitation,
    'consent-accept': function () {
      return postJson('/consent', {}).then(follow);
    },
    'consent-abort': function () {
      return postJson('/abort', {}).then(follow);
    },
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
    run().catch(function (error) {
      setBusy(false);
      showError(
        error && error.name === 'NotAllowedError'
          ? 'Connexion annulée ou refusée par votre appareil.'
          : error && error.message === 'invitation_unusable'
            ? 'Ce code est inutilisable : demandez un nouveau code à votre administrateur.'
            : 'Échec : ' + (error && error.message ? error.message : 'erreur inconnue'),
      );
    });
  });
})();
