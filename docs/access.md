# Destination access and the local upgrade

## What the owner controls

The first administrator is the owner. In **Settings → Team**, use **Add login** for a new member or **Edit access** for an existing one. Check the exact destinations, using the group or channel name and ID to distinguish bots on the same platform. **Save access** replaces that member’s selection. No checked boxes means no delivery permissions.

For a Discord-only member, check the intended Discord channel and leave all other boxes unchecked. The owner retains every connected destination. A new bot or a reconnected channel needs a separate grant. The owner alone can manage logins, grant permissions, connect or check bots, discover Telegram chats and change the global pause or buffer.

| Action | Member behavior |
| --- | --- |
| Save from X or the portal | Defaults to the member’s currently assigned destinations. With none, the post stays on hold. A supplied selection may include only authorized IDs. |
| Manage a post with only allowed destinations | Members can change the destination selection, schedule, hold, retry and remove it. This includes posts shared by another user through those destinations. |
| Manage a mixed post | Only the permitted routes appear. The member can toggle their allowed routes while the post is queued or held. They cannot change its shared time, hold, retry, undo or delete the whole post. Removing the last visible route hides the card if protected routes remain. The owner can still manage the full post. |
| View hidden destinations and history | A post with only unassigned routes is hidden. An unrouted draft is visible only to its creator and the owner. Delivered routes and errors are filtered using current permissions. |
| Use an extension key | The key can test its connection, capture and undo recent unchanged captures by its user. It cannot manage the queue or grant access. A new key is unnecessary after permission changes. |

The server checks every request after reading its body. The frontend normally refreshes every five seconds and on returning to the tab. Previously seen information cannot be recalled. Entries from unrelated destinations can share the same original X URL without disclosing one another. Relay prevents duplicate active assignments to the same destination.

## Revocation and scheduling

Relay records the account that authorized each pending destination. Adding or removing a destination alone leaves unchanged routes with their original authorization. Explicitly scheduling or retrying approves the remaining unsent routes as the acting user. The shared scheduling controls are available only if all routes are visible to the actor.

- Removing a grant cancels pending or failed work authorized by that member for that destination, including work added by their extension. An independent owner selection stays intact. With no pending work left, an undelivered post moves to On hold. Confirmed deliveries remain in history.
- Regranting access does not revive canceled deliveries. The owner or an authorized member must deliberately select and schedule new work.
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

5. The first launch adds the access table and delivery authorization column. **All existing members start without grants.** Older posts have only a creator, so Relay attributes each legacy route to that creator. Pending routes from members or deleted users lose approval. Their posts stay available for review, usually on hold. Owner work, confirmed history, existing keys and the saved buffer are retained. New workspaces still default to five minutes. Review the queue against your private backup if you need the earlier routing choices.
6. Check the local `/healthz` endpoint and hard-refresh or reopen all portal tabs. Sign in as the owner using the existing login. Confirm the delivery-disabled banner and review **Team**, scheduled posts, held posts and history. Grant each member only the intended destinations. Explicitly reselect and schedule approved held posts. No replacement Chrome extension or new bot credentials are needed for these changes.
7. Once satisfied, enable delivery only when ready for overdue items to send. Change `RELAY_DELIVERY_ENABLED` to `true` in the intended instance's launcher and perform a controlled restart. Never run two service processes on the same database.

To roll back, stop the upgraded instance, preserve a copy of its state, and restore the original code **and its matching pre-upgrade data backup** together. Earlier code cannot enforce the new permissions. Keep delivery disabled and reconcile any activity since the backup before restarting normal service.

## Login autofill

Normal sign-in still uses the username and current-password fields. The Discord and Telegram connection dialog uses separate controls outside the login form. Chromium masks the token visually, and the dialog ignores unexpected replacements. The portal checks that values still match deliberate edits before looking up chats, verifying a destination or saving a connection. Browsers without the masking feature use a password control with password-manager ignore hints.

If saved login information appears in a bot dialog, cancel it without choosing lookup, verification or connection. Reopen the upgraded page and make sure the fields start empty. If a third-party manager overrides these controls, disable its autofill for the bot fields before proceeding. Never share autofilled values or screenshots containing them.

## Isolated verification

`npm run test:offline` runs role, scheduling, migration, delivery, onboarding and package tests with synthetic fixtures. The [Chromium check](../tests/browser/access.js) uses an isolated local build in `output/playwright/access/dist/`. Copy the staged `dist/` into that test directory, then use the installed Playwright CLI in a new, nonpersistent Chromium session with `run-code --filename tests/browser/access.js`. It intercepts every request, uses mock form values and never signs into a real service or stores passwords. It tests the login field pairing, both bot forms, replacement events, silent value changes, permissions editor and member views. A particular password manager's real vault is outside that test.
