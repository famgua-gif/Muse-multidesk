'use strict';
// Google's sign-in page offers passkeys / security keys. Windows refuses the
// platform authenticator for an unsigned executable, so instead of Windows
// Hello or a plain password the page gets "this request comes from ... an
// unverified app - insert your security key into the USB port". That dialog is
// native; nothing in the page can dismiss it.
//
// Turning WebAuthn off with a Chromium switch does not work - every candidate
// name (`WebAuthentication`, `WebAuthenticationPasskey`,
// `WebAuthenticationCable`, blink-features) is silently ignored, verified with
// tools/webauthn-probe.js. So the page's own API is neutralised instead:
//
//   * the capability probes report "no authenticator", which is how Google
//     decides whether to offer a passkey at all
//   * any explicit public-key request is refused before Windows sees it
//
// The patch has to run in the page's own world - a preload normally runs in an
// isolated world where its globals are invisible to Google's scripts - so it is
// injected with webFrame.executeJavaScript from a preload that runs at document
// start. Only installed on popup windows, and only when the setting is on.
const { webFrame, ipcRenderer } = require('electron');

const PATCH = `(() => {
  try {
    const tell = (what) => {
      try { window.dispatchEvent(new CustomEvent('muse:passkey-blocked', { detail: what })); } catch {}
    };
    let tries = 0;
    const install = () => {
      const PKC = window.PublicKeyCredential;
      // The global may not exist yet at document start; retry briefly instead of
      // giving up, but stay well ahead of an async page script.
      if (!PKC) {
        if (++tries < 200) setTimeout(install, 1);
        return;
      }
      const no = async () => false;
      const hide = (obj, name, value) => {
        try { Object.defineProperty(obj, name, { value, configurable: true, writable: true }); } catch {}
      };
      hide(PKC, 'isConditionalMediationAvailable', no);
      hide(PKC, 'isUserVerifyingPlatformAuthenticatorAvailable', no);
      hide(PKC, 'isExternalCTAP2SecurityKeySupported', no);
      hide(PKC, 'getClientCapabilities', async () => ({}));

      const creds = navigator.credentials;
      if (!creds) return;
      const get = creds.get.bind(creds);
      const create = creds.create.bind(creds);
      const guard = (name, original) => (opts) => {
        if (opts && opts.publicKey) {
          tell(name);
          return Promise.reject(new DOMException('passkey disabled by the launcher', 'NotAllowedError'));
        }
        return original(opts);
      };
      try {
        Object.defineProperty(creds, 'get', { value: guard('get', get), configurable: true, writable: true });
        Object.defineProperty(creds, 'create', { value: guard('create', create), configurable: true, writable: true });
      } catch {}
    };
    install();
  } catch {}
})();`;

// CustomEvents cross the isolated-world boundary, so the patch reports back
// through a DOM event and the preload forwards it to the popup log. That way a
// suppression is visible in popuplog.txt instead of being an invisible guess.
window.addEventListener('muse:passkey-blocked', (e) => {
  try {
    ipcRenderer.send('popup:passkey-blocked', String((e && e.detail) || 'call'));
  } catch {}
});

try {
  webFrame.executeJavaScript(PATCH, false);
} catch {}
