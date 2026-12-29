# Bot accounts, destinations and immediate delivery

## Choose a destination

Open **Settings → Destinations** as the owner. **Connect bot** adds a Discord or Telegram bot with its first destination. Repeat for a different bot account. Within an existing account, use **Add channel** for another Discord channel or **Add chat** for another Telegram chat or forum topic. Relay uses the saved connection without showing the token. Each channel, chat and topic gets a separate destination ID and independent [member permissions](access.md).

Each queued post has its own destination buttons. Selected buttons are colored. Choose only the destinations that should receive this post. Adding a connection later leaves existing posts untouched. If both a forum's parent and its topic are selected, that requests two deliveries. Deselect the parent for topic-only posting.

### Choose your defaults

Under **Settings → Destinations → Default destinations**, choose how your new posts start. Your selection applies to captures from X, the portal and your connected Telegram inbox. The inbox’s own hold setting still applies.

- **All regular channels** selects every permitted destination except the main one, including channels you gain access to later. This is the initial behavior for both new and existing accounts.
- **Only channels I choose** lets you keep several channels available and usually post to just one. Select the channel and choose **Save my defaults**. Clearing every checkbox and acknowledging the warning starts your ordinary captures on hold.

To pick one channel from a long list, choose **Clear all**, then search and check that channel. During a search, **Select shown** and **Clear shown** affect only the matches. The count tells you how many other selected channels are outside the search. Expand the change summary to check longer lists.

The portal lets you change these choices for one post. Saving your defaults leaves existing posts, everyone else’s preferences and team access unchanged. A disconnected channel, a revoked permission or a channel that becomes main drops out of a custom selection. It stays out until you choose it again.

## Highlights

The owner can reserve one connected channel, chat or topic per workspace for highlighted posts. In **Settings → Destinations → Main destination**, choose the destination, review the affected posts and select **Save main destination**. This setting starts off. A name such as **General** has no special effect on its own.

- Check **Highlight** in **Add post** or use the star on a scheduled or held card before delivery starts. This selects the main destination and keeps other choices intact. You can deselect the main destination while keeping the star. With no main destination configured, the star only marks the post in Relay.
- Clear the star to remove the main destination from that post. Removing the last destination puts the post on hold. Marking a held post keeps it on hold until you schedule it.
- X and Telegram inbox captures start without a highlight. If the main destination is your only destination, the capture stays on hold. Mark it in the portal and schedule it when ready.

### Choose several highlights

In **Pipeline**, filter by channel, highlight status, author, text or link. **Pending for main destination** narrows the list to posts that still have a pending main copy. A paired card may appear for context even when only its partner matches.

Choose **Select posts** and pick up to 50 unstarred posts to highlight or up to 50 starred posts to clear. The selection survives changes to your search. **Review selection** includes posts outside the current filters and shows which posts will stay on hold, lose their last channel or become unpaired. Confirm once or cancel. Relay checks the whole selection before saving. If a post or destination changed, refresh the selection and review again. A lost connection can leave a save unconfirmed, so check the refreshed stars before trying again.

**Changing the main destination** removes pending and failed deliveries there for ordinary posts. Open **Review affected posts** to see what will stay scheduled, move to On hold, enter History or become unpaired. If another person changes the affected posts, select **Review updated posts** before confirming. Sent copies stay in place. Existing highlights keep their chosen destinations. Relay does not redirect ordinary posts to a fallback channel.

### Review upcoming highlights

Once a main destination is set, the owner can open **Pipeline → Review highlights**. The summary separates confirmed sends from posts planned for today and later. Select an entry to preview it. Only queued highlights with a pending main copy appear. Held posts and starred posts with the main destination deselected stay out of this list. Choose **Filter pending main copies** to work on the cards, including held drafts with a pending main copy.

If a post can go to one channel today but another channel is full, a note on the card shows the delayed destination and its estimated day. Resuming a post can also open up an earlier day for another channel. A day chosen with **Next day** remains the earliest possible date. Manual changes, workspace limits, pauses and failures can shift delivery. Reviewing the list never sends or reschedules anything.

**To turn the rule off**, select **No main destination** and save. Accounts using **All regular channels** will select the former main destination on new posts. Custom lists stay unchanged. Re-select any removed destinations on existing posts and review held posts before scheduling. Editing a saved destination keeps its main designation at the new location. Disconnecting it clears the designation.

## Daily channel limits

As the owner, open **Settings → Destinations → Channel limits**. Give each destination a whole number from 1 through 1,440 or leave it blank for unlimited delivery. Review the time zone and choose **Save limits**. No channel starts with a limit.

Discord channels appear under their server, with Telegram chats and topics in a separate section below. Connecting a channel saves the server ID when Discord supplies it. Adding channels from **Find channels** also saves the server name when available. These labels do not change routing or combine channel allowances.

Older Discord connections can lack server information. Relay keeps these channels together by bot until it can identify the server. **Look up server on Discord** reads the server directory for the first listed channel in that group and saves the verified details for matching connected channels. Repeat for any remaining servers. The lookup sends no messages and adds no destinations. Opening the limit editor and changing limits make no provider requests.

Select any destination’s name in Settings to review its upcoming deliveries. **Set daily limit** or **Edit daily limit** opens the limit editor at that channel. Lists of five or more destinations have a search field. Owners can search by channel, bot or ID. Edited limits stay visible across searches. The remaining allowance uses confirmed deliveries and excludes unsent plans. A time zone change recalculates usage when you save.

Use **Show in Pipeline** to see the channel’s active posts, or **View History** to check sent posts for that destination. The shortcut filters only that visit. Use **Clear filters** in Pipeline or **Clear all** in History to return to all your destinations.

For example, choose **General** as the main destination and set its limit to **3**. Set a regular channel to **30**. Star the posts you want considered for General. Relay uses the scheduled order of those selections. It does not score posts or select them automatically. A highlight selected for both channels uses one allowance in each when delivered.

- The counter shows confirmed messages today, including messages later deleted. Unsuccessful attempts do not count. A saved destination keeps its limit and count when edited. A newly connected destination starts with no limit.
- When you reconnect the same Discord channel, today’s confirmed copies still count against any limit you set. Relay uses the original recorded channel ID. It cannot match older deliveries that lack this ID. Reconnecting never restores a previous grant, custom default or main designation. After a destination moves, its own limit keeps counting its earlier sends, and the original channel also accounts for what it actually received. Each delivery still uses only one workspace receipt.
- At capacity, a pending copy waits for the next available day. Earlier deferred copies keep their place ahead of later automatic posts. Other selected destinations can receive the post on time. Confirmed copies are never sent again during rollover. A failed delivery still needs review. **Send now** refuses the whole request if any selected destination is full.
- If some copies have already gone out, deselecting the last unsent channel asks you to **Remove and archive**. Confirming cancels only that remaining copy and keeps the sent copies in History. **Remove** in the post menu removes the whole post and its receipts from Relay. Neither action deletes messages from a provider or refunds capacity.
- Linked posts stay together and each copy counts. If a pair needs two messages to one destination, that destination must allow at least two per day. Unpair the posts or raise its limit first.
- Days reset at local midnight. **Spread over day** supplies the time zone while enabled. In buffer mode you can set the zone in **Channel limits**. Changing the time zone recalculates today's usage.
- **Posts per day** under **Automatic schedule** is a separate workspace allowance. A post that reaches several channels in one day uses one workspace slot that day. If a remaining copy sends on another day, that post uses a slot on that day too.

The forecast accounts for available posting minutes, workspace slots, the buffer and custom reservations. A custom time reserves space on each channel where it can fit. An explicit **Send now** can use some of that space and shift later estimates. Changes made in another tab can invalidate a review. Refresh before confirming a different set of channels.

## Find more destinations

After saving your first destination in Relay, use the picker to add several more under the same bot. You can also reopen it from **Settings → Destinations** as the owner.

- **Discord** — Select **Find channels** beside a channel in the intended server. Relay looks up the server from that channel and lists text and announcement channels the bot can see. Search by name, category or ID. [Discord’s channel list](https://docs.discord.com/developers/resources/guild#get-guild-channels) excludes threads. Use **Enter manually** for a thread. Check the bot’s send permissions separately.
- **Telegram** — Select **Find topics** beside a saved forum. If no other app reads this bot’s updates, check the box and choose **Scan topics**. Relay checks the saved forum and reads up to 100 [pending updates](https://core.telegram.org/bots/api#getupdates) without acknowledging them. The scan can find topic activity, creation and rename events. Some topics appear by ID only. General uses the main chat. A topic marked closed cannot be added from the list.

Telegram does not provide a full topic directory to bots. If a topic is missing, send `/relay@YourBot` with the actual bot username in that topic, then choose **Scan again**. If the first 100 updates are full, use a topic link instead. Use **Enter manually** for a shared bot, a webhook or a bot connected to Relay’s Telegram inbox. Scans never send messages or change Telegram topics.

Check the destinations you want, then choose **Add** with the selected count. A scan alone adds nothing. Relay uses the saved bot and keeps the results available for five minutes. It saves the selection together, so a conflict leaves all the selected destinations unchanged. A failed scan leaves your original connection intact.

Each new destination has its own edit and disconnect buttons, post selection and **Team** permissions. Adding destinations leaves existing posts and member grants unchanged.

If two destinations have the same name, look for the bot name or a short Relay ID beside it. An owner can compare the original Discord channel ID or Telegram chat and topic details under **Settings → Destinations**. Members can search the labels of their assigned destinations.

## Telegram forum topics

For a new route on an existing bot, choose **Settings → Destinations → Add chat** under that account. For a new bot, use **Connect bot → Telegram**. Choose one method. The parent chat and **General** (topic ID 1) reach the same audience. Keep just one of these connections if you reserve it for highlights.

| Method | Group or channel | Topic ID |
| --- | --- | --- |
| Parent chat | Negative chat ID or public @username | Blank |
| Explicit topic | Negative chat ID or public @username | The topic's positive numeric ID |
| Topic root | `https://t.me/example_group/42` | Blank, parsed as 42 |
| Message inside a topic | `https://t.me/example_group/42/567` | Blank, parsed as 42 |
| Private forum | `https://t.me/c/1456789102/42/567` | Blank, parsed as 42 |
| Thread query | `https://t.me/example_group/567?thread=42` | Blank, parsed as 42 |

Use a topic root or an unambiguous link to a message within the topic. A one-number link can also be an ordinary message link. Relay interprets that number as the topic ID. **Find chat ID** discovers parent chats only. Do not use an invite link or a reply ID as the topic ID.

**Check destination** verifies that Telegram recognizes the parent as a forum supergroup. Verify the displayed numeric topic yourself before saving. A closed, deleted or unwritable topic may fail at delivery. The bot sends `message_thread_id` for a selected topic and omits the field for the parent. It never falls back to the parent on a topic error. See Telegram’s [link formats](https://core.telegram.org/api/links#message-links), [chat ID conversion](https://core.telegram.org/api/bots/ids#supergroup-channel-ids) and [sendMessage parameters](https://core.telegram.org/bots/api#sendmessage).

## Edit without disconnecting

- Use the pencil by an account to change the **Account name** shown inside Relay. A blank **Replacement bot token** preserves the existing credential. A replacement must identify the same provider bot and pass checks for every connected destination. Existing workspaces without a previously recorded provider identity need the old token to still work for that first identity check. A failed check leaves the old credential in place.
- Use the pencil by an individual destination to edit its channel, chat or topic. Clear the old topic ID when switching to a different topic link. Check the destination and review the warning before saving. This preserves its grants, queue assignments and schedule. **Pending posts assigned to this destination will follow the new location.** Previously confirmed sends retain their original destination labels. For a new audience with separate permissions, add a destination instead.
- A given platform, chat or channel and topic combination can be connected once. Distinct topics in the same group are separate. Removing a destination cancels its pending deliveries. Removing the last destination on a bot also removes its saved account credential.

## Send one post now

Choose **Send now** on the queued card. Review the post and every listed destination before confirming. The action waits for the ten-second undo period, requires access to the entire post and rejects a changed destination set, routing revision or scheduled time. It cannot be performed with an extension key, while paused or with delivery disabled. A successful immediate delivery does not change other posts' schedules. In normal mode the automatic worker remains independent and can still dispatch other due posts.

For a controlled owner-only session with an overdue backlog, use **manual-only mode**. This requires a planned stop and restart of the intended instance. Do not launch a second worker on the same state. Keep a private backup and use the matching frontend and server.

1. Start the reviewed version with `RELAY_MANUAL_ONLY=true`, `RELAY_INITIALIZE=false` and `RELAY_DELIVERY_ENABLED=false`. Confirm the right workspace, queued item, selected destinations and pause state. If an old workspace needs review of permissions or interrupted deliveries, manual-only startup stops. Resolve that separately before proceeding.
2. Only when a send is authorized, restart the same instance with manual-only still true and delivery explicitly enabled. Verify **Manual only** and the automatic-delivery-off notice. Stop if the pipeline is paused, the post has changed, the destination list is wrong or the expected notice is absent.
3. As owner, confirm **Send now** on just that card. Check History and the destination. If the provider did not confirm the result, check before retrying. A request already accepted by a provider cannot be recalled.
4. Return to delivery disabled, keeping manual-only on if the remaining queue must stay stationary. Do not resume automatic operation until all overdue work is reviewed.

## Local verification

`npm run test:offline` uses synthetic data and mocked providers. For browser checks, follow [the isolated build instructions](access.md#isolated-verification) and run `tests/browser/management.js` and `tests/browser/access.js` separately with Playwright CLI. For the X placement check, load the unpacked extension in a disposable Chromium profile, create `output/playwright/placement/`, and run `tests/browser/placement.js` with the same CLI. The feed and native action handlers are fixtures. No provider connection or live X account is needed.
