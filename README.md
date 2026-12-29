# Relay

<img src="extension/relay.png" alt="Relay logo" width="96">

**Queue X posts and web links for Discord and Telegram.**

Save posts from X with the Chrome extension or add web links in the self-hosted Relay portal. One Node process serves the portal and delivers scheduled messages. Chrome can be closed after a post is saved.

See the [setup guide](docs/setup.md) for Docker Compose, portable releases, bot accounts and Telegram topics. The [access guide](docs/access.md) covers member permissions and upgrading an existing workspace.

## Try it locally

### Test Discord discovery and highlights offline

With the development dependencies already installed, run `npm run local:offline` from this checkout. It rebuilds the portal in `dist/` and starts the regular `server/start.js` entry point with `--offline`. To reuse a current build, run `node server/start.js --offline`. Open [Settings](http://127.0.0.1:3931/#settings) in a browser. No extension or sign-in is needed. Use `PORT` to select a different local port.

1. Under **Destinations**, choose **Find channels** beside **general**. Select sample channels and add them together. Refresh to check that your selections were saved.
2. In **Pipeline**, toggle the star on a scheduled post. The sample workspace starts with **general** as the highlights-only destination and **bot-posts** as an ordinary destination. Highlighting adds **general** and preserves the other selections. Use **Settings → Main destination** to change the rule.

This source-only mode binds to IPv4 loopback. A synthetic owner and a local Discord directory exercise the regular portal, API, discovery adapter and routing logic. No provider network, login, delivery or inbox is enabled. It ignores `DATA_DIR` and uses an in-memory database. Stop with Ctrl+C and restart to reset. Anyone able to reach that port on this computer can edit the samples, so use fictional data only. The separate `--demo` mode below disables discovery.

### Demo accounts and privacy

Relay signs you in as **Alex**, the shared sample administrator. The account menu offers **Settings** and **Log out**. There is no profile editor for renaming Alex. **Local demo** opens an explanation, and **Close** simply dismisses it.

To try another login, open **Settings → Team → Add login** as Alex. Use a fictional username and a throwaway password. Log out and sign in as that member to test the shared queue. Use only sample posts and simulated bot credentials. Anyone using the shared demo can see the queue.

The demo keeps SQLite data in memory. Closing a tab leaves the server running. Restarting the demo server resets the queue, added logins, settings and extension keys. Use a fresh non-demo installation to choose a persistent administrator during initial setup.

### Start the demo

Use Node.js 22.13 or later and npm. From the project directory run

```sh
npm ci
npm run demo
```

Open [localhost:3912](http://localhost:3912). The local demo signs you in with a shared sample account. It has a populated queue, two simulated bots and an in-memory database. No Discord or Telegram requests are made in this mode. Restarting the demo clears its posts, logins and extension keys. Use test data only.

Try dragging a scheduled post to **On hold**, clicking its **Schedule** button, choosing **Custom time** and selecting just one destination. You can also change the global post buffer from the board. To watch simulated delivery, schedule an item for a minute or two in the future, then check **History**.

## Run a persistent portal

The server uses `--demo` to select the in-memory demo. Both `npm run demo` and `npm run dev` pass that flag. For a persistent local workspace, `npm start` rebuilds the app and starts it without the flag. If you already have a build in `dist/`, `npm run serve` uses it without replacing files served by a running demo.

Normal local mode enables delivery by default. To run alongside the demo on a free port with scheduled delivery disabled, use `PORT=3914 RELAY_DELIVERY_ENABLED=false npm run serve` and open [localhost:3914](http://localhost:3914). Connecting a bot still contacts the provider to verify it. Leave destinations disconnected for offline testing.

On first start, normal local mode automatically creates a database, an encryption key and a private setup code under `data/` (or `DATA_DIR` if set). This happens even with delivery disabled. The `RELAY_INITIALIZE` flag only controls initialization in production.

1. Use the one-time code in the private `data/setup-code` file to complete the first-run screen. The terminal reports the file's location. Relay removes the file after administrator setup. Keep the code private.
2. In **Settings → Team → Invite member**, select the destinations the recipient may manage and create a single-use link (expires in seven days). Share it privately; they choose their username and password. Usernames use 3–32 letters, digits, underscores, hyphens or dots; passwords must be 10–256 characters. The owner controls bots, memberships, pause and scheduling, can revoke unused invitations, and can change grants with **Edit access**. Members see only their permitted routes. **Team activity** shows the owner the actions performed by each account.
3. In **Settings → Destinations**, choose **Connect bot**. Connect additional accounts or add channels, chats and topics under a saved account. By default, new posts select every permitted destination except the optional [main destination](docs/routing.md#highlights). Each person can [choose their own defaults](docs/routing.md#choose-your-defaults). A post without destinations starts on hold.
4. Each person pairs their own extension using the steps below. Removing a member invalidates their sessions and key. Their saved posts remain in the workspace.
5. Anyone signed in can use **Change password**, which signs out their other sessions. Relay sends no email. For a member who forgot theirs, the owner creates a single-use **Reset password** link under Team (expires in 24 hours) and shares it privately. Their grants, queued posts and extension key are kept. See [password recovery](docs/access.md#passwords-and-recovery).

### Connect Chrome

1. In Relay **Settings → Chrome extension**, download the ZIP and extract it. You can also use this repository’s [extension](extension) directory directly.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`.
3. In the portal, click **Create key → Generate key**. Copy the key while it is visible. It can add X posts, pair recent captures, check your active X post IDs and remove your pending X posts. It has no access to post text, other members’ captures, History or settings through the portal API. Replacing it revokes the old key.
4. In Chrome, open **Relay for X → Details → Extension options**. Enter the portal URL shown in Settings and paste the key. Choose **Test & save** and allow access to that portal when prompted. The extension accepts local HTTP on localhost or 127.0.0.1, and HTTPS elsewhere. Use the origin without a subpath.
5. Reload X tabs. Hover over or focus the orange paper plane immediately after Share at the right end of each post’s action row for **Add to pipeline**. Click once to capture the post. The orange plane turns into a green checkmark once Relay confirms the save. Click the checkmark to remove your queued or held post, then click the plane again to add it back. **Undo** is also available for five seconds. Relay delays delivery for at least ten seconds after receipt.

The checkmark follows your own active posts across page reloads. It includes posts you added in the portal and matches X and FXTwitter links by status ID. A visible X tab refreshes on focus and periodically, so a delivered or removed post returns to orange. Posts already sending, failed, partially delivered or outside your control require review in Relay. Removing a post does not recall any message or change the original on X. Update both the portal and the extension to use the toggle.

Only X pages get the send icon. The extension matches post IDs locally without uploading your feed. When you save a post, the extension captures its visible text, author, link, avatar and first available image or video poster. Expand long posts before capturing. Preview images are loaded directly from X’s image host and may later become unavailable. Click the preview to expand it or use the arrow to open the original on X. The built-in demo samples open local previews.

### Add web links and pair related posts

For **one message with several links**, open **Pipeline → Add post**. Paste or drop full HTTP or HTTPS URLs into the form, one per line. Put the main link first, then add supporting links such as a GitHub repository or documentation. Relay sends them in order in one message, up to 2,000 characters including line breaks. Telegram uses the first URL for its preview. The optional preview note stays in Relay. Relay does not fetch the linked pages.

For **two messages back-to-back**, link any two eligible posts already in the pipeline.

1. Open **Post options → Link posts** on a scheduled or held card. Search by author, text or URL to find the other post, even if it was added days earlier. You need access to both posts and all their destinations. Select at least one destination on each card first.
2. Review the two posts and their destinations. Choose **Swap order** to change which goes first, then **Link posts**. Both move onto the automatic schedule. This releases any holds and replaces custom times. If you chose **Next day**, Relay keeps the later day as the earliest date for both posts.
3. Use **Post options → Unpair posts** on either card to give them separate automatic times. You can then link either post to another one. Posts already sending, partially delivered or awaiting a retry cannot be linked.

You can also **pair while capturing**. The shortcut appears for two consecutive posts of yours within five minutes, both on the automatic schedule with the same destinations. The first post can go out before the five minutes are up.

- On X, click the second paper plane as usual. Choose **Pair posts** beside the new checkmark. Select **Keep separate** or dismiss the prompt to leave both saves independent.
- For a follow-up from another site, save the demo on X, open **Add post** in Relay, paste the GitHub URL and check **Pair with previous post** before saving. The checkbox links to the previous post so you can verify the match.
- The cards show the order. **Spread over day** and **Post buffer** give the pair one slot. Relay sends the first post to its selected destinations and then the second to its own selections. If delivery of the first fails, the follow-up goes to **On hold** for review.
- Removing, holding, individually rescheduling or using **Send now** on either post also separates them. **Send now** sends only the post you confirm.

To upgrade, use the matching server and portal build, reload the updated unpacked extension in Chrome and refresh your X tabs. Your current extension key still works.

### Connect bot accounts

- **Discord** — Invite the bot to the server and grant it permission to see and send messages to the chosen channel. Supply its raw bot token and the numeric **channel ID**. A server ID alone does not identify a channel. For threads, grant permission to send messages in threads. See the [Discord Developer Portal](https://discord.com/developers/applications) and [message API](https://docs.discord.com/developers/resources/message#create-message).
- **Telegram** — Create the bot with [BotFather](https://t.me/BotFather), add it to the destination and grant posting permission. Supply its bot token and a negative numeric group or channel ID, or a public `@username`. Relay saves the resolved chat ID. See the [Telegram Bot API](https://core.telegram.org/bots/api#sendmessage).
- **Telegram inbox** — The owner can also add posts by sending links to a dedicated Telegram bot in a private chat. Connect it in **Settings → Telegram inbox** and open the one-time link from your Telegram account. See [the Telegram inbox guide](docs/setup.md#telegram-inbox).

After connecting a Discord channel or a Telegram forum, you can [find more destinations](docs/routing.md#find-more-destinations) and add several at once. Open **Settings → Destinations → Find channels** or **Find topics** to scan again. Telegram results depend on recent bot activity.

The portal checks bot identity and destination visibility before saving. It sends no test message. Actual delivery requires posting permissions. Use the pencil beside an account or destination to edit it. Review pending routing changes before saving. Bot credentials belong in the portal only.

### Route ordinary posts to one channel and highlights to General

For example, to allow 20 posts a day in a regular channel and up to 3 selected posts in General, open **Settings → Destinations**.

1. As owner, set **Main destination** to **General**. Review the impact on ordinary posts already in the queue and save. This rule starts off.
2. In **Default destinations**, choose **Only channels I choose** and select your regular channel. This preference belongs to your login. Each teammate sets their own defaults.
3. As owner, open **Channel limits**. Enter **20** for the regular channel and **3** for General. Check the time zone and save.
4. In **Pipeline**, use the star on a card, **Select posts → Review selection**, or **Highlight** in **Add post**. You choose the best posts. The daily maximum limits deliveries and lets extra copies wait for a later day.

Choose **Review highlights** to see which main copies are scheduled for today and which will wait. You can also select a destination’s name in Settings to inspect its schedule. [See how highlights affect queued posts](docs/routing.md#highlights).

## Schedule and delivery

See [routing and immediate delivery](docs/routing.md) for Telegram topic links, account edits, **Send now** and owner-only manual mode.

### Spread posts over the day

For independent channel maximums, open **Settings → Destinations → Channel limits**. Set a smaller maximum for the main destination and use the star to choose its highlights. Owners can [review upcoming highlights](docs/routing.md#review-upcoming-highlights) in Pipeline to see the estimated delivery days. See [daily channel limits](docs/routing.md#daily-channel-limits) for rollover, time zones and how confirmed messages count.

As the owner, choose **Pipeline → Spread over day** beside Scheduled. You can also open **Settings → Automatic schedule**. Pick a start and end time on the same day and confirm the time zone. **Save schedule** applies the window to automatic posts already in the queue and to future captures from the portal or Chrome.

- Relay spaces automatic posts from the first available minute through the end of the window. A single post uses the first open slot. New captures, undo, holds and removals redistribute the remaining automatic slots. Scheduled posts keep their order. Custom times reserve their minute and held posts stay on hold.
- Each minute has one automatic slot for a single post or a pair. After closing, or if the window fills up, Relay uses the next day. The window follows the saved time zone across daylight saving changes. Custom times and **Send now** can fall outside the window.
- The day chips above the timeline show how many posts go out each day, including custom times. A pair counts as two posts. The owner also sees today’s sent posts. Select a chip to see that day. Select a timeline mark or use the arrow keys to see the exact time and preview a post. The timeline uses the saved time zone. Cards use your browser’s local time. Each column shows 25 cards at first, with the rest available on demand.
- **Posts per day** in **Edit schedule** is optional. When a day reaches the limit, the rest of the automatic queue moves to the next day, in order. Posts already sent today and custom times count toward it. A pair counts as two and is never split. The chips show each day’s use, such as **3 / 3**.
- To keep a particular post for later, choose **Next day** in the timeline or in **Post options**. It stays automatic: Relay still picks its minute, on or after that day. The posts behind it move up into the free slot. **Earlier day** undoes the move, if an earlier day has room. Scheduling the post again, holding it or giving it a custom time clears the choice. Members can move only their own automatic posts.
- **Edit schedule → Post buffer** restores fixed spacing. The previous buffer is saved while the daily schedule is active.

### Fixed spacing and delivery

- With a post buffer, the Scheduled column shows a count for each day, such as **Today 4 · Tomorrow 2**.
- New workspaces start with a 5-minute buffer. Existing workspaces keep their saved value. You can set the buffer to 1–10,080 minutes. The first automatic post can go out at the next available minute after the undo period. Changing the buffer recalculates automatic slots. Click the date on a card to set an exact local date and time. Fixed times take priority over the buffer, so two explicitly chosen times can be close together. Every browser displays dates in its own timezone.
- Colored destination buttons are enabled. Select just one for single-destination delivery. Switching off the last one moves the post to **On hold**. Drag a post there to keep the existing destination choices while clearing its time. On mobile or with a keyboard, use **Post options → Move to On hold**. Held posts stay there until scheduled, even when you change their destinations.
- Pause stops new sends. A send already in progress can finish. Overdue fixed posts are eligible when the service resumes. Keep the server running for timely delivery.
- The extension uses FXTwitter links by default. Disable **Use FXTwitter links** in the extension options to send the original X link. The bots send only the links in each post. Captured author and text remain available in the pipeline. Relay does not download or re-upload media.
- **Needs attention** shows failed deliveries. Check the group first if the provider did not confirm a send, then choose **Retry**. Confirmed targets are skipped on retry. Fully delivered posts appear in **History**. Undo and removal cannot recall messages that reached a provider.

### History

History opens with the 25 most recent delivered posts you can access. **Load more** fetches the next 25. Search by author, handle, text or any URL in a post, including supplemental links. Combine a destination with **Highlights only** to check the posts that reached that channel. When new results arrive while you’re searching or browsing older posts, choose **Refresh results** to return to the latest matches.

The **owner** can open **History → Delete message**, select the original destination and confirm. Relay deletes one bot message at a time. The source post, any other copies and the History entry stay intact. A **Deleted** label appears after the provider confirms. If the outcome is uncertain, check the destination before trying again.

Relay records the message ID, sending bot, original channel or chat, and time for each new delivery. Deletion from History needs a saved ID, a connected bot and delivery enabled on the server. [Discord](https://docs.discord.com/developers/resources/message#delete-message) lets a bot remove its own message. [Telegram](https://core.telegram.org/bots/api#deletemessage) allows deletion for less than 48 hours and requires the appropriate channel permissions.

The first startup after upgrading indexes the archive, which can take extra time and disk space for large workspaces. Searches of at least three characters use the full-text index on standard Node builds. Shorter searches can scan the archive. The regular pipeline refresh excludes delivered posts. While History is open, Relay checks for access changes and new deliveries without downloading the active queue.

## Self-host

Use a dedicated HTTPS origin such as `https://relay.example.com`. Point a reverse proxy at the local Node port and preserve Host, Origin, cookies and Authorization. Set up the first administrator before distributing the URL. Run one instance per database with a process supervisor. The following generic build assumes dependencies are already available.

```sh
npm run build
export NODE_ENV=production
export PUBLIC_URL=https://relay.example.com
export DATA_DIR=/var/lib/relay
export RELAY_DELIVERY_ENABLED=false
npm run serve
```

The server listens on `127.0.0.1:3912` by default. Set `HOST` and `PORT` as needed. Production requires an absolute, private `DATA_DIR` and HTTPS `PUBLIC_URL`. For an authorized first installation only, temporarily set `RELAY_INITIALIZE=true` before starting. This creates a new database, encryption key and private setup file. Finish onboarding, unset the flag and restart. Normal startup requires existing state. Keep delivery off until destinations and pending posts are approved, then explicitly set `RELAY_DELIVERY_ENABLED=true` and restart. At runtime only Node, `package.json`, `server/` and `dist/` are needed.

Alternatively run Docker Compose from this directory with the same HTTPS proxy in front of the local port.

```sh
PUBLIC_URL=https://relay.example.com docker compose up --build -d
```

Compose uses the same initialization and delivery flags. Recreate the container when changing them. It publishes on loopback and stores private state under `/app/data` in the `relay-data` volume. Use `RELAY_PORT` to change its published port. Preserve the volume between releases.

If the owner loses their password, stop Relay and run `npm run recover -- <username>` (or `node server/recover.js <username>`) with the same `NODE_ENV` and `DATA_DIR` as the service. It prompts for a new password and signs out that login. It never creates state and refuses while Relay is running. For Docker Compose, see [password recovery](docs/access.md#passwords-and-recovery).

Back up the whole data directory with the process stopped. It contains the SQLite database, any journal files and `bot.key`, which is required to decrypt saved bot tokens. Keep backups and the directory private. Restore the matching key and database together. Sessions expire after 14 days. The sample account is exclusive to the in-memory demo.

## Verification

```sh
npm test
npm run build
```

The tests use SQLite, a loopback server, mock provider responses and a mocked Chrome worker. The [X feed fixture](tests/extension/feed.html) covers quotes and dynamically mounted posts for isolated browser tests. The [sample artwork notes](docs/sample-art.md) describe the demo imagery.

Run `npm run test:routing` to check 140 deterministic queues with in-memory SQLite and a fake sender. For a longer check, use `npm run test:routing -- 4200`. The test compares day forecasts with simulated deliveries across 20 time zones, checks caps and posting order, and reopens the queue between deliveries. A failure prints the command to replay its seed. This test uses neither the local workspace nor a running server.
