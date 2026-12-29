# Set up your own Relay

Relay shares one queue between the owner and team members. The owner connects the bots once. Each member pairs their own Chrome extension with Relay. A Chrome user never needs the bot tokens.

## Choose a launch method

- **Docker Compose** builds the service and the extension for your portal, with a persistent volume.
- **Portable release** builds a small archive on a build machine. The server needs Node.js 22.13 or later with built-in SQLite. No npm install is required on the server.
- **Local demo** uses sample data, simulated destinations and an in-memory database. Use a separate checkout from any running workspace. The demo button accepts a sample destination without requesting a bot token.

For production, choose a dedicated HTTPS address such as `https://relay.example.org`. Substitute your own address everywhere below. Use a bare origin without a path, query, credentials or fragment. A nonstandard HTTPS port is allowed. Set up the HTTPS reverse proxy and DNS through the owner of your infrastructure. Use one Relay process per database.

### Docker Compose

1. In a fresh checkout, copy [the example configuration](../.env.example) to `.env`. Set `PUBLIC_URL` and choose a free loopback port with `RELAY_PORT`. Keep bot tokens out of this file.
2. For a **new, empty workspace only**, set `RELAY_INITIALIZE=true` and leave `RELAY_DELIVERY_ENABLED=false`. Initialization creates private state. With existing data, keep initialization off and check that the correct volume is mounted.
3. Review the resolved configuration with `docker compose config --quiet`. When ready to launch, run `docker compose up --build -d`. This build needs the Node base image and npm dependencies. Use `docker compose ps` to check health.
4. The service publishes on loopback. With the default port, configure the host reverse proxy upstream as `http://127.0.0.1:3912`. A proxy in a separate container needs an appropriate private network route. Do not publish the Node port to the internet.
5. Complete [first sign-in](#first-sign-in). State is in `/app/data` inside the container, on the `relay-data` volume. To access the initial code, use your own private container console or secret viewer. Do not paste it in a support ticket or a shared terminal.
6. Set `RELAY_INITIALIZE=false` and use `docker compose up -d` to apply the change. If the public origin changes, rebuild and re-pair Chrome with the new ZIP.

### Portable release

On a build machine with Node.js 22.13+, npm, and GNU tar or bsdtar, prepare a fresh checkout. Install the locked development dependencies with `npm ci` once, then run the following from the project root.

```sh
npm run test:offline
npm run release -- https://relay.example.org
npm run verify:release -- https://relay.example.org
```

These build and verification commands leave the normal `dist/` directory alone. Verification extracts the archive and uses in-memory SQLite, mocked startup conditions and a short-lived loopback listener. It does not initialize a workspace.

The folder `output/releases/relay.example.org/` contains `relay.tar.gz`, `relay.tar.gz.sha256` and `relay-extension.zip`. A custom port adds a suffix like `_8443` to the folder. The ZIP is also served by the portal. It is tied to the HTTPS origin used at build time. Use your own release folder, since example-domain builds are for testing only.

Verify the checksum after transfer against the value recorded on the build machine. Extract the archive into its own release directory. Run as an unprivileged service user with a dedicated private data directory outside that release, mode 0700. Set the following variables via your process supervisor, or in a private configuration file based on [.env.example](../.env.example).

| Variable | Initial setting |
| --- | --- |
| `PUBLIC_URL` | The exact HTTPS origin used to build the release |
| `NODE_ENV` | `production` |
| `HOST` and `PORT` | `127.0.0.1` and an available port, default `3912` |
| `DATA_DIR` | Absolute private state directory such as `/var/lib/relay` |
| `RELAY_INITIALIZE` | `true` for the first startup of a new workspace only |
| `RELAY_DELIVERY_ENABLED` | `false` until destinations and queue have been reviewed |

With those variables exported, launch `node server/start.js` from the extracted directory. If using a separate file, use `node --env-file=/path/to/relay.env server/start.js`. The extracted package's `npm start` also launches the prebuilt server. In a source checkout, `npm start` instead rebuilds the frontend and local mode can send real messages by default.

### First sign-in

1. Forward the whole HTTPS hostname, including `/api/` and `/relay-extension.zip`, preserving the Host, Origin, Authorization and cookie headers. Do not log request bodies or authorization headers. The public `/healthz` endpoint should return HTTP 200 with status `ok`.
2. The service prints the location of the private `setup-code` file under the data directory. Read it privately on the server. Enter it in the first-run portal and choose a unique administrator login. Relay removes the file once setup succeeds.
3. Disable initialization and restart with delivery still disabled. The service will refuse an empty or incomplete state directory. Preserve the database and matching `bot.key` together in private backups made while stopped. Avoid replacing a missing key.
4. Sign in and open **Settings → Destinations → Connect bot**. The administrator alone can check, connect and disconnect bots. Assign each member specific destinations under **Settings → Team → Edit access**. Members start with no destinations. See [destination permissions and local upgrades](access.md). New workspaces start with a five-minute buffer. Existing workspaces keep their setting.

## Connect Discord

You need a **Discord bot token** and the destination **channel ID or channel link**. Use the bot account belonging to an application you control.

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and select an application or choose **New Application**. On the **Bot** page, get the token for the new bot and store it privately. For an existing bot use its saved token. Discord may offer **Reset Token** instead of showing the existing value. Resetting affects every integration using that token. Avoid resetting a shared bot just to connect Relay. See [Discord’s bot setup guide](https://docs.discord.com/developers/quick-start/getting-started).
2. Under **Installation**, configure **Guild Install** with the **bot** scope. Grant **View Channel** and **Send Messages**. For a thread, also allow **Send Messages in Threads**. Use the install link to add the bot to your server. Verify any channel-specific permission overrides. Relay does not need Administrator permission.
3. In the Discord client go to **User Settings → Advanced → Developer Mode**. Right-click the channel or long-press it on mobile, then choose **Copy Channel ID**. The server ID and a message ID are different. See [Discord’s ID instructions](https://support.discord.com/hc/en-us/articles/206346498-Where-can-I-find-my-User-Server-Message-ID).
4. In Relay choose **Discord**. Paste the raw bot token without the `Bot` prefix, and the channel ID or a channel link in the form `https://discord.com/channels/<server-id>/<channel-id>`. Avoid using an application ID, client secret, webhook URL or personal account token.
5. Select **Check destination**. Confirm the channel name, then click **Connect bot** to save. If the name is wrong, change the ID and check again.
6. Relay opens **Find channels** for that server. Select any [additional channels](routing.md#find-more-destinations) to add or choose **Done** to keep just the first channel.

## Connect Telegram

You need a **Telegram bot token** and a **group or channel destination**. Personal chats are excluded.

1. Open the official [@BotFather](https://t.me/BotFather) in Telegram. Use `/mybots` and select your bot to find its API token, or follow `/newbot` to create a dedicated bot. Keep the bot’s public username handy. Only the token is secret. See [Telegram’s bot tutorial](https://core.telegram.org/bots/tutorial).
2. Add the bot to the intended group with permission to send messages. For a broadcast channel, add it as an administrator with permission to post. Leave privacy mode enabled for group discovery.
3. In Relay choose **Telegram** and enter the token. For a public group or channel use its `@username` or `https://t.me/public_name`. For a private group or channel use its negative numeric ID, including the minus sign. Invite links and individual user IDs are unsupported.
4. If you need the numeric ID, follow [Find chat ID](#find-chat-id). Otherwise skip discovery entirely.
5. Select **Check destination**. Confirm the destination name, then choose **Connect bot**. Relay saves the resolved numeric chat ID to prevent duplicate connections by name and number.
6. For a forum, Relay offers [Find topics](routing.md#find-more-destinations). Choose **Done** to skip it. If you only want topic deliveries, you can connect a topic link first and add more topics without connecting the main chat.

### Find chat ID

Use this optional helper only with a bot dedicated to Relay. If another app already receives updates, use the chat ID from that app’s owner, or the destination’s public username. A polling conflict can interrupt the other app. Relay cannot detect every active poller in advance.

1. For a group, type `/relay@YourBot` in the intended group with your actual bot username. No reply is expected. A command addressed to the bot works with [Telegram privacy mode](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get). For a channel, use an ordinary recent channel post made after the bot was added.
2. Expand **Find chat ID**, confirm that no other app reads updates and choose **Look up chats**. The helper never sends a message.
3. Choose a candidate by chat type and ID, newest activity first. Discovery does not connect a destination. Check the name separately before confirming.
4. If the list is empty, check membership, recent activity and whether another service has already processed the updates. The helper cannot list all memberships. If a webhook is configured, keep it intact and use manual entry.

The administrator’s browser sends the token in a POST body to the owner’s Relay server. The server first checks [getWebhookInfo](https://core.telegram.org/bots/api#getwebhookinfo). Only an explicitly empty webhook URL permits one [getUpdates](https://core.telegram.org/bots/api#getupdates) request for up to 100 pending updates. Relay supplies no offset or update filter, never clears webhooks, and never advances the update queue. Telegram can return message and sender details to the server during this check. Relay discards those fields, stores no discovery results, and returns only distinct eligible chat IDs and types plus a batch-limit indicator. Avoid logging provider request URLs, which can contain the bot token. Never paste the token into a browser URL, a third-party ID finder or a screenshot.

## Telegram inbox

The owner can add posts by sending links to a private Telegram bot, as well as through the portal and Chrome. Only the administrator can set this up, and only one Telegram account can be linked.

1. Create a bot in [@BotFather](https://t.me/BotFather) or use one you already control. Use a **dedicated** bot. Relay reads and confirms every update the bot receives, so another app polling the same bot stops getting its messages. Relay refuses a bot that has a webhook. A bot that also posts to your destinations works, but **Find chat ID** and **Find topics** won’t work for it while the inbox is connected.
2. Open **Settings → Telegram inbox → Connect bot**. Choose a saved Telegram bot or paste a token, decide whether new posts start **on hold** (the default) or go straight into the queue for your destinations, and confirm that no other app reads the bot. Relay checks the bot with `getMe` and `getWebhookInfo` without sending a message, then stores the token encrypted with `bot.key`, like other bot tokens.
3. Relay shows a one-time `t.me` link, valid for 15 minutes. Open it from your own Telegram account and press **Start**. The bot confirms the link. Whoever opens the link first is linked, so keep it private. **Relink** creates a new one, and the account that opens it replaces the previous one.
4. Send the bot links to posts on X, up to 10 per message. X, Twitter and FXTwitter links work, including bare `x.com/...` addresses and forwarded messages. With one link, any other text in the message is saved as the post’s text. The bot replies with what it added, what was already in Relay and what it couldn’t use. FXTwitter links are used by default, matching the extension.

Relay ignores, without a reply, every group or channel message, other bots, and any private chat except the linked one. Messages also stop working if the linked Relay login is no longer the administrator. Captures appear in **Team activity** with the source *Telegram inbox*. Problems reading the bot, such as another reader or a revoked token, are shown in Settings, and Relay keeps retrying.

The server polls Telegram only while an inbox is connected. Set `RELAY_TELEGRAM_INBOX=false` to stop polling without removing the configuration. The inbox is always off in the demo and with `RELAY_MANUAL_ONLY=true`. **Disconnect** stops reading the bot and leaves posts and destinations unchanged.

## Finish safely

- **Check destination** verifies bot identity and destination visibility through provider lookups. **Connect bot** rechecks before saving the encrypted token. Neither action sends a message. Posting permission still matters at delivery time. Outbound provider lookups can occur even with delivery disabled.
- Each team member can download the ZIP in **Settings → Chrome extension**, extract it, open `chrome://extensions`, enable Developer mode and choose **Load unpacked**. Pair it in extension options with that member’s personal Relay key. Keep bot tokens in the owner portal only.
- To reserve a channel for [highlights](routing.md#highlights), choose **Settings → Destinations → Main destination**. Set a maximum for each channel with **Channel limits**. Each person can choose their ordinary channels in [Default destinations](routing.md#choose-your-defaults). With none selected, the post stays on hold.
- Review the queue, remove any test items and hold uncertain posts before setting `RELAY_DELIVERY_ENABLED=true` and restarting. Overdue posts can send immediately.
- If publishing the project, choose a license with the project owner. Review any site-specific deployment notes and keep private state, local settings, logs and custom release outputs out of the public repository.
