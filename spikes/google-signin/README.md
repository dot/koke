# Google sign-in spike (#14)

Throwaway Worker that checks whether Sign in with Google works from an iOS home-screen PWA: Google sends the browser back by HTTP redirect, and the question is whether that lands in the PWA with its cookie. Nothing is stored server-side; the login cookie only records which account signed in, masked.

Every page shows:

- whether it is rendered standalone (`display-mode` and `navigator.standalone`, which disagree inside the in-app browser sheet)
- an id for the cookie store it sees (`__Host-jar`), so the PWA and the sheet can be told apart
- the signed-in account, masked, and whether its cookie came from the redirect (`callback`) or from tapping back into the app (`adopt`)

## Setup

1. Deploy: `npm install && npm run deploy`.
2. Attach a hostname to the Worker outside this repository (Workers custom domain), as koke does.
3. In Google Cloud, create an OAuth client of type "Web application" with the redirect URI `https://<spike host>/callback`. Scopes: `openid email`.
4. Set the `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` secrets on the Worker in the dashboard.

Results go in `docs/spikes/google-signin-pwa.md`. Delete the Worker, its hostname and the redirect URI afterwards.
