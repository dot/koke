# Spike: Sign in with Google from an iOS home-screen PWA

Issue: #14. Use cases: L1, L7, L10.
Date: 2026-12-15. Device: iPhone (iOS version not recorded).
Setup: the throwaway Worker in `spikes/google-signin/`, on a custom hostname apart from koke's, with a real Google OAuth client (scopes `openid email`, app published, no logo). Signed in with an ordinary, unsupervised Google account.

## Question

`docs/spikes/ios-pwa-storage.md` showed that leaving the home-screen PWA for another origin and tapping a link back returns to the PWA with its cookie. It left three things open (#14): whether an HTTP redirect back, as OAuth does, behaves the same; whether Google accepts sign-in inside the in-app browser sheet the PWA opens; and whether a real Google sign-in completes end to end.

## Result

| Check | Result |
|---|---|
| Google's sign-in page opens from the PWA | yes, in an in-app browser sheet over the PWA |
| Google accepts sign-in in that sheet (no `disallowed_useragent`) | yes: account chooser, then redirect back with a code |
| The HTTP redirect to `/callback` lands in the PWA itself | yes: the sheet closed and `/callback` rendered in the PWA; `display-mode: standalone` and `navigator.standalone` were both `true`, with no sheet toolbar |
| The cookie store at `/callback` is the PWA's | yes: same `__Host-jar` id as the PWA's home screen, and the `state` cookie set in the PWA before leaving was present and matched |
| A cookie set by the `/callback` response is the PWA's login afterwards | yes: the PWA's top page showed the login with `via: callback` |
| The login survives swiping the app away and relaunching | yes |

`state`, `nonce` and `email_verified` all checked out. The fallback of handing the login back through a tapped link (`/adopt`) was not needed.

## What this means for #14

- **Google sign-in works as the way in for L1.** The OAuth round trip needs nothing beyond a normal web flow: a `state` cookie before leaving, the code exchange at `/callback`, and the device cookie set on that response.
- **No handoff code is needed after sign-in.** The redirect response's cookie reaches the PWA directly, unlike Safari-to-PWA in the invitation flow, which needed the manifest's `start_url`.
- **The OAuth client needs only `openid email`**, published, without a logo: a logo would trigger Google's brand verification.

## Not covered

- Supervised (Family Link) accounts: whether a parent must allow third-party sign-in, and where, was not checked. If it blocks sign-in, L1 needs a step for the parent.
- Signing in with Google from a PC browser. No PWA is involved there, so it is an ordinary web sign-in.
- How long the cookie survives over weeks without use.
- The exact iOS version.
