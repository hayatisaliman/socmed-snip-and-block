# Socmed Snip & Block

<table>
  <tr>
    <td><img src="docs/side-panel.webp" alt="Sorted Threads posts in the side panel next to the browser" width="480"></td>
    <td rowspan="2"><img src="docs/similar-posts.webp" alt="A post with +11 similar posts about the same story" width="395"></td>
  </tr>
  <tr>
    <td><img src="docs/paused.webp" alt="Threads covered while the 15-minute timer is paused, with sorted X posts in the side panel" width="480"></td>
  </tr>
</table>

Keep up to date on X and Threads news, without the doom scrolling.

Socmed Snip & Block solves three problems: doom scrolling, losing posts when the feed auto-refreshes, and wasting time rereading the same news.

It gives you a small, fixed number of posts, removes repeated posts, sorts them into topics, and blocks the rest of the feed.

You can also choose sites to block completely, and they stay blocked even if the extension is turned off (with Device Lock).

It's a free extension for **Brave** or **Google Chrome** on a **Mac**.

## What you get

- **A set number of posts a day.** You choose how many posts to read from each site (30 to 200), up to 2 times a day. The extension reads them for you and shows them in a side panel. When you reach the end, you're done; there's no endless feed to keep scrolling.
- **No more reading the same news ten times.** When many people post about the same story, you see it once, with the others tucked under "+N similar".
- **Posts sorted by topic.** Opinion, Tech, Life, Sports and more, so you can skip straight to what you care about.
- **15 minutes on the real sites, every 6 hours.** Need to check notifications or reply to someone? The timer opens X and Threads for 15 minutes, which you can pause and resume. The endless home feeds stay blocked even then.
- **Block other sites too.** Give any site a daily time limit, for example 1 hour of YouTube.
- **Hard to switch off on impulse.** The optional Device Lock keeps everything blocked even if the extension is turned off. Removing it means answering 100 math questions for an uninstall code.

## What you need

- A Mac
- Brave or Google Chrome
- Your X and/or Threads account
- A free Gemini API key from Google (step 3 shows how)

## Install it, step by step

### Step 1: Download

1. At the top of this GitHub page, click the green **Code** button, then **Download ZIP**.
2. Open the downloaded ZIP file. You'll get a folder named something like **socmed-snip-and-block-main**. This guide calls it the **Socmed Snip & Block folder**.
3. Move that folder somewhere it can stay, such as your **Documents** folder.

> Don't delete or move this folder later. The browser loads the extension straight from it.

### Step 2: Add the extension to your browser

1. Open Brave (or Chrome).
2. In the address bar, type `brave://extensions` (Chrome: `chrome://extensions`) and press Enter.
3. Turn on **Developer mode** (a switch in the top-right corner).
4. Click **Load unpacked**.
5. Open the Socmed Snip & Block folder, select the **extension** folder inside it, and click **Select**.
6. Click the puzzle-piece icon in the toolbar and pin **Socmed Snip & Block** so it's always visible.

Click the Socmed Snip & Block icon to open the side panel.

### Step 3: Get your free Gemini key

1. Go to [Google AI Studio](https://aistudio.google.com/apikey) and sign in with a Google account.
2. Click **Create API key** and copy the key.
3. In the side panel, click the **gear icon** (Settings).
4. Under **Gemini API**, paste the key and click **Save**.

### Step 4: Connect your accounts

In **Settings → Connect Accounts**, each site shows **Connected** or **Not connected**. If one isn't connected, click **Sign in**, log in, and close the tab when it says you're signed in.

### Step 5: Read your feeds

Click the blue **Run** button at the top of the side panel. It changes to **Reading...** while it works, which takes about 4–5 minutes. You can keep using your browser meanwhile. When it turns green and says **Done**, your sorted posts are ready.

You also get a notification when a run finishes or fails. If none shows up, open **System Settings → Notifications → Brave Browser** (or **Google Chrome**), turn on **Allow notifications**. Also check that Do Not Disturb or another Focus mode isn't on.

### Step 6 (optional): Turn on Device Lock

Without Device Lock, anyone can switch the extension off and every block disappears. Device Lock keeps the blocks on at the Mac level.

1. Open the **Terminal** app (press ⌘ + Space, type `Terminal`, press Enter).
2. Type `cd ` (with a space after it), drag the **Socmed Snip & Block** folder from Finder into the Terminal window, and press Enter.
3. Copy this line, paste it into Terminal, and press Enter:

   ```bash
   bash helper/install.sh
   ```

4. When it asks for your password, type your Mac password and press Enter. Nothing shows while you type; that's normal.
5. When it says **Done**, quit the browser completely (⌘ + Q) and open it again.
6. In **Settings → Device Lock**, click **Check again**. It should say **Connected**.

The same instructions, with a copy button, are in **Settings → Device Lock** whenever it isn't installed.

### Removing Device Lock

1. In the side panel, open **Settings → Device Lock** and click **Uninstall**.
2. Answer the math questions. You then get a command with a one-time code.

3. Click **Copy**. Open the **Terminal** app. Paste the command, press Enter, and type your Mac password (Nothing shows while you type; that's normal). Then, press Enter.
4. Restart the browser.

The code works once, for 1 hour. Getting a new code cancels the old one.

Removing Device Lock doesn't remove the extension; it keeps blocking inside the browser until you remove it from the browser's Extensions page.

## Everyday use

| Button | What it does |
|---|---|
| **Run** | Reads and sorts your feeds. Max 2x a day. After both are used it shows **Last Run** in grey. |
| **Timer** | Starts, pauses or resumes your 15 minutes on X and Threads that are outside the processed posts (eg. Notification, Saved, Message, Your custom feed, etc). It's grey while you wait for the next 6-hour window. |


## Updating

The extension checks GitHub once a day. When there's a new version, the side panel shows **Update available** at the top.

1. Click **Update now**. This copies the update command.
2. Open the **Terminal** app (press ⌘ + Space, type `Terminal`, press Enter).
3. Paste the command (⌘ + V) and press Enter.
4. When it says **Done**, the extension restarts by itself. Click its icon to open the side panel again.

The update replaces the files in your Socmed Snip & Block folder and keeps your settings, posts and blocked sites. If Terminal says it couldn't find the folder, type `cd ` (with a space after it), drag the Socmed Snip & Block folder into the Terminal window, press Enter, and paste the command again.

## If something goes wrong

- **A run fails or looks wrong:** open **Settings → Last Run Log**, click **Copy**, and include it when you ask for help. It contains no posts and no keys.
- **"Gemini is busy" or "limit reached":** the free tier has per-minute limits. Wait a minute and press **Retry**; retrying doesn't use up a run.
- **A window pops up during a run:** if a site refuses to load in the background, the reading window appears instead. Leave it open until the run finishes.
- **Device Lock says Not installed:** follow step 6 again, then restart the browser.
- **Settings asks you to run the installer once more:** your Device Lock is from an older version. Follow step 6 again to update it.

## Privacy

- Your Gemini key and your posts are stored only in your own browser. Nothing is sent anywhere except to Google's Gemini to sort the posts.
- On Gemini's free tier, Google may use what you send to improve its models.
- Reading feeds automatically is against X's terms of service. Running it only a couple of times a day keeps the risk low, but not zero.

## For developers

If you cloned the repo with git, update with:

```bash
git pull
```

Then click the reload icon on Socmed Snip & Block in `brave://extensions` (or `chrome://extensions`). The **Update now** command skips folders that are git checkouts, so it never overwrites your changes.

Run the tests with:

```bash
npm test
```

The extension ID is fixed by the public `key` in `extension/manifest.json`, so the Device Lock helper can recognise it. That key is public and safe to commit.
