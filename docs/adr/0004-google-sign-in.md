# 4. Sign learners in with Google

- Status: Accepted
- Date: 2026-12-15
- Issue: #14
- Amends: ADR 2 (how a new device gets its device token)

## Context

ADR 2 gives every new phone an invitation link the admin creates, and leaves revoking devices to the admin. In use, each phone change needed the admin twice: once to revoke the old phone and once to invite the new one. The goal now is that day-to-day sign-in and sign-out need no admin command; the admin only decides who may use koke (A1).

ADR 2 set Sign in with Google aside because it was unknown whether it works inside the iPhone home-screen app. The spike in `docs/spikes/google-signin-pwa.md` settled that: Google's page opens in a sheet over the PWA, Google accepts it, and the redirect back lands in the PWA with the PWA's own cookie store, so a cookie set on the callback response is the PWA's login.

## Decision

A new device signs in with Google. Everything after sign-in stays as ADR 2 describes it: the device token in `__Host-koke`, `devices`, read-only PCs, and the PC pairing code, which remains a second way in for a PC. Invitation links keep working until a separate issue removes them.

### Who may sign in

- `google_accounts` holds at most one Google account per `user_id`: the address the admin registered and, after the first sign-in, Google's `sub`.
- The admin registers an address with `allow`. Without an existing `user_id` it creates the account in the same batch, so a newly approved learner starts from their first sign-in with nothing more from the admin.
- A sign-in matches by `sub` first. Only a row whose `sub` is still empty can match by address, and the match stores the `sub`. From then on the address no longer matters, so a changed or recycled address cannot take over an account.
- An address matches only if Google verified it and vouches for its current owner: a Gmail address, or one on a Google Workspace domain (the ID token's `hd`). Another address on a Google account, such as a school or ISP address, may have changed hands since Google verified it, so it is treated as unregistered. Learners sign in with Gmail or Workspace accounts.
- An address nobody registered is refused and nothing about it is stored. Requests for access are #62.

### Flow

1. `GET /auth/google?device=phone|pc` sets a short-lived `__Host-koke-oauth` cookie holding a random `state`, a random `nonce` and the device kind, and redirects to Google with scopes `openid email`.
2. Google redirects to `GET /auth/google/callback`. The Worker checks `state` against the cookie, exchanges the code with the client secret, and checks the ID token's issuer, audience, expiry and `nonce`.
3. A match issues a device token of the kind from step 1 and redirects to `/`. Otherwise it redirects to `/` with a reason, and no device is created.

The ID token's signature is not checked: it comes straight from Google's token endpoint over TLS in exchange for the client secret, which OpenID Connect Core 3.1.3.7 accepts in place of a signature check.

A valid device cookie wins over a sign-in, as with invitation codes in ADR 2: koke never switches accounts implicitly.

### Device kind

The client says which kind it wants. The home-screen app asks for `phone`; any other browser asks for `pc`, which is read-only (L7). An iPhone browser tab that is not the home-screen app is not offered sign-in at all: it is asked to add koke to the home screen first. Otherwise a cookie set in Safari could be carried into the home-screen app as a read-only device. That check uses the User-Agent, so an iPad, which reports itself as a Mac, counts as a PC.

The client's word is enough here. A learner who forges `phone` from a PC only gets write access to their own records, which they already have on their phone.

### Signing out

A learner signs a device out from koke itself. It does what the admin's `revoke-device` does for that one device: the token stops working, its push subscriptions go, and for a phone, so do the PCs paired from it and its unused pairing codes. Changing phones becomes: sign out on the old phone, sign in on the new one.

## Why

| Need | How it is met |
|---|---|
| No admin step for a new phone or PC | Google sign-in issues the device token. |
| No admin step to stop an old phone | The learner signs it out. |
| Only approved people get in | Only a registered address or a linked `sub` gets a device token. |
| No account switch by accident | A valid cookie wins, as in ADR 2. |

## Consequences

- **A lost phone still needs the admin.** Nobody can sign it out from the phone itself, so the admin runs `revoke-device`. This is expected to be rare.
- **The admin maintains a Google OAuth client** with scopes `openid email`, published and without a logo (a logo triggers Google's brand verification). Its ID and secret are Worker secrets, outside the repository.
- **koke stores learners' Google addresses** in `google_accounts`. The address is used only to match the first sign-in.
- **`revoke-user` also removes the Google link**, so it still shuts every way in. Letting the learner back in means registering the address again.
- **Supervised (Family Link) accounts were not tested.** If a parent has to allow third-party sign-in, setup needs that step.
