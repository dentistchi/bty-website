# BTY independent push release

This source implements independent BTY notifications. No provider credential, production
migration, app upload, public download link, or device receipt is established by local tests.

## Installation and distribution

The native iPhone app is `dentistchi/bty-native-app`, bundle `com.btyarena.app`.
Employees install a beta through a real **TestFlight invitation**, and a released app through
its **App Store link**. A website can link to those destinations. A plain `.ipa` download is
not the normal employee installation path. No existing BTY TestFlight or App Store link was
found in the source; do not substitute a placeholder or the karaoke app's link.
Set the verified HTTPS invitation/store address as `NEXT_PUBLIC_BTY_IOS_APP_URL` in the
actual web build environment to enable the native download button on `/install`.

The optional Home Screen web app is a separate installation method, not the native binary.
iOS 16.4 or later supports Web Push after installing the website on the Home Screen and
granting notification permission from a user action. Teams alone cannot display an independent
BTY OS app identity. The install page must label these choices accurately.

## Source and database order

This work depends on PR #107 (`5ff325c7`), including its shared announcement content and private
conversation flow. Merge and verify that prerequisite before integrating this push change.

Before the new Worker is enabled, apply in order, using the approved database deployment path:

1. `20261215220000_bty_track_shared_content.sql` (PR #107, if not already applied).
2. `20261215230000_bty_independent_push.sql` (this change).

Check actual migration history and source hashes before applying anything. No old captures,
announcements, subscriptions, or reminder jobs are backfilled. New explicit saves default to
24 hours later; resaving a removed item starts a fresh delay. Track-only captures do not
become saved items. The owner can select another future reminder or cancel it.

## Provider setup

`BTY_PUSH_ENABLED` is deliberately `false` in `wrangler.toml`. A disabled push tick performs no
queue or directory queries. Preserve the hourly Microsoft sync and the separate minute delivery
tick. Do not activate delivery before the following transport-specific checks are complete.

Native iOS requires server-only `APNS_TEAM_ID`, `APNS_KEY_ID`, and the PKCS#8 contents of
`APNS_PRIVATE_KEY`. Match the Apple team, `com.btyarena.app` Push capability, provisioning, and
signed archive's `aps-environment`. Debug uses sandbox; TestFlight/App Store uses production.
Install the newly built push-capable BTY binary. An old build with only LocalNotifications
cannot register remote push. See the native repository's `docs/IOS_PUSH_RELEASE.md`.

Web Push requires stable server-only `VAPID_PRIVATE_KEY`, public `VAPID_PUBLIC_KEY`, and a
`VAPID_SUBJECT` contact URI. The public key is intentionally returned by `/api/bty/push/config`.
Create keys only in the deployment environment, outside version control, for example:

```sh
node scripts/generate-push-vapid.mjs --output /secure/server-only/bty-push.env --subject https://arena.btydaily.com
```

The generator refuses to overwrite a file, sets owner-only permissions and prints no private
key. Upload private values through the existing secret mechanism. Never use `NEXT_PUBLIC_`
variables for private keys. Keep the VAPID pair stable across deployments; do not rotate it as
a build side effect.

## Required end-to-end evidence

Start with controlled accounts and only their explicitly authorized test notifications:

- Install using the actual employee download link; log in and explicitly enable BTY alerts.
- Confirm the settings show registration only after server acceptance, including denied and
  unsupported older native builds. Capture no token or private content in screenshots or logs.
- Save a new item: no immediate saved reminder. Schedule a future time, close the app, receive
  the BTY-branded notification and tap directly to that exact owned saved item. Removal or
  completion before dispatch must suppress its pending reminder.
- Create a Track and respond from the other account. The recipient opens the exact request;
  a new written response or private follow-up opens the correct party's conversation.
- Test cold start, login required, changed account, revoked permission, token replacement,
  and reinstall. A foreign or deleted notification must not expose another person's content.
- Sign out during an in-flight registration and verify server unbinding precedes session loss.
  Failed registration cleanup must stay visible instead of claiming a clean sign-out.

APNs requires HTTP/2/TLS. Local mocked fetch and the local Workers runtime do not prove the
production egress protocol or device receipt. Verify an actual APNs response in the deployed
runtime and an actual device notification. Test Web Push independently in an installed iPhone
web app. Provider HTTP 200 means **accepted**, not **displayed** or **read**. iOS notification and
Focus settings remain authoritative over display and sound.

## Delivery semantics

Events are inserted in the source transaction, leased from a durable queue, and revalidated
against current ownership, completion, category settings, subscription binding and expiry
immediately before send. Only configured, successfully prepared transports are claimed.
Definitive transient failures retry within a bound. A send with unknown outcome is not blindly
replayed. An already accepted OS notification cannot be recalled transactionally.

Lock-screen payloads contain generic BTY copy and an opaque notification ID/locale, never a
Teams source body, clinical details or a reply. Taps resolve the notification using the current
authenticated account, and do not mark any Track acknowledged or answered by themselves.
