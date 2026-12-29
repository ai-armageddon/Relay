# Destination access and the local upgrade

## What the owner controls

The first administrator is the owner. In **Settings → Team**, choose **Invite member**, check the exact destinations (using the group or channel name and ID to distinguish bots on the same platform), and create an invitation. Copy the link and share it privately with the intended recipient. Relay does not send invitations itself. The recipient opens the link and chooses a username and password; they are signed in as a non-admin member with only the selected destinations. No checked boxes means no delivery permissions.

Each invitation expires after seven days and can be redeemed only once, including when two people try to claim it at the same time. Failed validation or a taken username does not consume it. Relay stores only a digest of the random token, and the full link is shown only at creation. The fragment in the link is not sent as part of the page URL to the web server. Treat the link like a password: anyone with it can claim it first. The owner can revoke a pending invitation under Team. If a selected destination is disconnected before redemption, it is not granted. Use **Edit access** for an existing member; **Save access** replaces their selection. **Add login** remains available for manually provisioning an account. **Remove** immediately invalidates a member's sessions and extension key and cancels their unapproved pending work.

**Settings → Team activity** is visible only to the owner. It records completed account and board mutations (including login/logout, invitations, access changes, extension capture/undo, scheduling, deletion and immediate-send outcomes) with the account identity and timestamp. Older entries can be paged through; removing an account does not erase its previous activity. Route snapshots for post actions preserve the destination names. The log does not record passwords, invite tokens, extension keys, bot credentials, undo tokens, captured text, failed authorization attempts, page views, or autonomous delivery receipts; use History for delivery outcomes. Activity starts at upgrade, not retrospectively. Normal action records are written immediately after the operation; a process interruption or database write failure between the operation and logging may leave a gap. Invitations and redemption are logged in their own transaction. Keep the database private and include it in backups; the log is not tamper-proof against someone with database access.

For a Discord-only member, check the intended Discord channel and leave all other boxes unchecked. The owner retains every connected destination. A new bot or a reconnected channel needs a separate grant. The owner alone can manage logins, grant permissions, connect or check bots, discover Discord channels or Telegram chats and topics, and change the global pause, buffer or daily schedule. In daily mode, owner captures redistribute all automatic posts. A member capture can redistribute that member’s own fully accessible automatic posts. Other posts retain their reserved times.

When a destination list has five or more choices, use search to narrow it. Filtering a member’s access keeps existing choices outside the search. New **Team activity** entries for main destination changes and daily limits show the previous and new settings, using the channel names at the time of the change. Relay saves these entries in the same transaction as the setting. Older entries can have less detail.

| Action | Member behavior |
| --- | --- |
| Save from X or the portal | New posts start with your [default destinations](routing.md#choose-your-defaults). Each login starts with all its regular channels and can narrow this list. With no selected destination, the post stays on hold. A supplied selection may include only authorized IDs. A manual post can include multiple web links in one message. |
| Mark or remove a [highlight](routing.md#highlights) | Only the owner can configure the main destination. In the portal, members can change highlights when they can manage the entire post and have access to the main destination if configured. This applies to every post in a multi-selection. Extension keys cannot mark highlights or change defaults. |
| Review highlights and daily limits | Only the owner sees the workspace forecast, channel counts and limits. Adding a capped destination to a linked pair can move both posts. Members need access to both entire posts to make that change. |
| Pair consecutive posts | Both posts must be your own, captured within five minutes of each other and still on automatic scheduling with identical pending destinations under your control. The pair occupies one time slot. Each post keeps its own delivery permissions. |
| Link existing posts in the portal | Members can link two unpaired posts when they control all destinations on both cards. The person confirming the schedule authorizes both sets of pending deliveries. Members can move the pair between days only if they created both posts and still control all their destinations. |
| Delete a sent bot message | Only the owner can do this in History. Members see the deletion status for their own destinations. Extension keys cannot delete sent messages. |
| Manage a post with only allowed destinations | Members can change the destination selection, schedule, hold, retry and remove it. This includes posts shared by another user through those destinations. |
| Manage a mixed post | Only the permitted routes appear. The member can toggle their allowed routes while the post is queued or held. They cannot change its shared time, hold, retry, undo or delete the whole post. Removing the last visible route hides the card if protected routes remain. The owner can still manage the full post. |
| View hidden destinations and history | A post with only unassigned routes is hidden. An unrouted draft is visible only to its creator and the owner. Delivered routes and errors are filtered using current permissions. |
| Use an extension key | The key can test its connection, capture X posts, pair recent X captures, undo recent captures and check the IDs and removal eligibility of its user’s active X posts. The green check can remove that user’s own pending, fully accessible queued or held post, including after Undo expires. Posts with another user’s authorized routes or delivery receipts require portal review. The key cannot read content, arbitrary web links, other users’ captures, History or settings. A new key is unnecessary after permission changes. |

The server checks every request after reading its body. The frontend normally refreshes every five seconds and on returning to the tab. Previously seen information cannot be recalled. Entries from unrelated destinations can share the same original X URL without disclosing one another. Relay prevents duplicate active assignments to the same destination.

## Passwords and recovery

Relay sends no email, so recovery goes through the owner or the server.

- **Change password** in Settings requires the current password. It keeps the current session and signs out every other session for that login. The extension key keeps working. The shared demo login cannot be changed.
- For a member who forgot their password, the owner chooses **Reset password** under Team and shares the link privately. It expires after 24 hours and works once. Creating another link replaces the previous one, and the owner can revoke an unused link. The member opens it signed out, chooses a new password, and is signed in; their other sessions end. Grants, queued and held posts, pending deliveries and the extension key are unchanged, unlike removing and re-inviting them. Relay stores only a digest of the token. Treat the link like a password.
- The owner cannot use a reset link. If the owner password is lost, use the recovery command on the server. It works for any login, signs out that login's sessions and records `account.password-reset` with the source `server`. It needs the existing `relay.sqlite` and `bot.key`, never initializes state, and refuses while Relay holds the database. Use the service's `NODE_ENV` and `DATA_DIR`.

```sh
# Stop the service first, then:
DATA_DIR=/absolute/path/to/data node server/recover.js <username>
```

With Docker Compose, using the same `PUBLIC_URL` as `docker compose up`:

```sh
docker compose stop relay
docker compose run --rm -it relay node server/recover.js <username>
docker compose start relay
```

The command prompts twice with hidden input. Piped input uses the first line. Password attempts, changes and reset redemptions share the per-address login limit. Activity records changes, reset links and redemptions, never passwords or tokens.

## Revocation and scheduling

Relay records the account that authorized each pending destination. Adding or removing a destination alone leaves unchanged routes with their original authorization. Explicitly scheduling or retrying approves the remaining unsent routes as the acting user. The shared scheduling controls are available only if all routes are visible to the actor.

- Removing a grant cancels pending or failed work authorized by that member for that destination, including work added by their extension. An independent owner selection stays intact. With no pending work left, an undelivered post moves to On hold. Confirmed deliveries remain in history.
- Regranting access does not revive canceled deliveries. The owner or an authorized member must deliberately select and schedule new work.
- Removing access also removes that channel from the member’s custom defaults. A later grant includes the channel in new captures only if the member uses **All regular channels** or adds it back. Saving an outdated access form cannot restore a revoked grant from another tab.
- Removing a login invalidates its sessions, key and outstanding delivery permissions. Revoking only a key prevents future use of that key. It does not cancel otherwise authorized posts.
- The worker rechecks permissions immediately before each provider request. A request already in flight can complete. Revocation cannot recall a message. Check a provider before retrying an interrupted send.

## Apply to an existing persistent local workspace

The running service has its own loaded code. Refreshing an old tab alone cannot enable these checks. Keep the frontend and server together. A new frontend paired with an older server would present controls the older API cannot enforce.

1. From the checkout, with existing dependencies, use `npm run stage:local`. It creates a new directory beneath `output/local-upgrades/` containing a matching portal and server. It does not read the workspace, install packages, replace the shared `dist/` or start a process. Each run prints the new directory. A staged directory is already available if this step has been completed.
2. Identify the intended persistent instance, its existing absolute data directory, port, working directory and launch configuration. Do not point the upgrade at a demo, a different workspace or a live database. If no administrator was ever set up, this existing-workspace package will refuse to initialize one.
3. During a maintenance window, allow pending requests to finish, stop **only the intended instance**, and make a private offline copy of its complete data directory including `relay.sqlite`, any SQLite sidecars and the matching `bot.key`. Retain the old application files as well. Do not output or send file contents to anyone. An in-memory demo cannot be backed up this way.
4. From the staged directory, use the original service user and environment. Replace the example path and port below with your existing values. Keep initialization and delivery disabled. Preserve the original HTTPS origin if the workspace uses a reverse proxy.

```sh
HOST=127.0.0.1 PORT=YOUR_EXISTING_PORT DATA_DIR=/absolute/path/to/existing/data \
  RELAY_INITIALIZE=false RELAY_DELIVERY_ENABLED=false node server/start.js
```

5. The first launch adds any missing access table and delivery authorization column, plus the invitation and activity tables. **Existing destination grants are retained** if the workspace already has the access table. When upgrading a pre-grant workspace, existing members start without grants. Older posts with no authorization column have only a creator, so Relay attributes each legacy route to that creator. Pending routes from members without grants or deleted users lose approval. Their posts stay available for review, usually on hold. Owner work, confirmed history, existing keys and the saved buffer are retained. New workspaces still default to five minutes. Review the queue against your private backup if you need the earlier routing choices.
6. Check the local `/healthz` endpoint and hard-refresh or reopen all portal tabs. Sign in as the owner using the existing login. Confirm the delivery-disabled banner and review **Team**, scheduled posts, held posts and history. Grant each member only the intended destinations. Explicitly reselect and schedule approved held posts. No replacement Chrome extension or new bot credentials are needed for these changes.
7. Once satisfied, enable delivery only when ready for overdue items to send. Change `RELAY_DELIVERY_ENABLED` to `true` in the intended instance's launcher and perform a controlled restart. Never run two service processes on the same database.

To roll back, stop the upgraded instance, preserve a copy of its state, and restore the original code **and its matching pre-upgrade data backup** together. Earlier code cannot enforce the new permissions. Keep delivery disabled and reconcile any activity since the backup before restarting normal service.

## Login autofill

Normal sign-in still uses the username and current-password fields. The Discord and Telegram connection dialog uses separate controls outside the login form. Chromium masks the token visually, and the dialog ignores unexpected replacements. The portal checks that values still match deliberate edits before looking up chats, verifying a destination or saving a connection. Browsers without the masking feature use a password control with password-manager ignore hints.

If saved login information appears in a bot dialog, cancel it without choosing lookup, verification or connection. Reopen the upgraded page and make sure the fields start empty. If a third-party manager overrides these controls, disable its autofill for the bot fields before proceeding. Never share autofilled values or screenshots containing them.

## Isolated verification

`npm run test:offline` runs account, single-use invitation, concurrent redemption, expiry, revocation, activity pagination, role, scheduling, migration, delivery, onboarding and package tests with synthetic fixtures. The invitation tests use the actual request handler and an in-memory SQLite database, without opening a listener or contacting any provider. The [Chromium check](../tests/browser/access.js) uses an isolated local build in `output/playwright/access/dist/`. Copy the staged `dist/` into that test directory, then use the installed Playwright CLI in a new, nonpersistent Chromium session with `run-code --filename tests/browser/access.js`. It intercepts every request, uses mock form values and never signs into a real service or stores passwords. It tests the login field pairing, both bot forms, replacement events, silent value changes, permissions editor and member views. A particular password manager's real vault is outside that test.

The [invitation UI fixture](../tests/browser/invites.js) similarly uses a staged build copied to `output/playwright/invites/dist/` and `run-code --filename tests/browser/invites.js` in a fresh nonpersistent Chromium session. It intercepts all requests and verifies selecting a single channel, showing a synthetic link, signing up, and rendering the restricted member interface. Neither browser fixture connects to the real portal.
