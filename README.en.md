<p align="center"><a href="README.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <b>English</b> · <a href="README.ja.md">日本語</a></p>

<p align="center">
  <img src="docs/logo.png" width="112" alt="OpenFish icon: a chubby white whale on a light blue background">
</p>

<h1 align="center">OpenFish</h1>

<p align="center">Raise 大肥鱼 (Big Fat Fish) on your own computer. She lives her days like a person: she eats, sleeps, changes clothes and scrolls Douyin, and she'll come to talk to you first.</p>

<p align="center">
  <a href="https://github.com/Eas00000n/OpenFish/releases/latest"><b>Download the latest version</b></a>
  ·
  <a href="#download-and-install">How to install</a>
  ·
  <a href="docs/showcase/README.md">See every feature in 45 screenshots</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License: MITNC-1.0"></a>
</p>

<p align="center">
  <img src="docs/showcase/overview-1.png" width="820" alt="Hatch your own fish and chat with her">
</p>

<p align="center"><sub>The screenshots show the Simplified Chinese interface. The app itself fully supports English on macOS, Windows, Linux, and Android.</sub></p>

---

## What's new in v0.7.1

- **Built-in second character — Hakimi (哈基米):** A catgirl companion with 64 live room sprites, 30 stickers, 11 avatars, 6 outfits, and a soft persona, selectable when hatching an egg or adding a new pet.
- **Global browsing platforms & background browsing:** "Send her to…" now supports **YouTube, X (Twitter), and Instagram**, including X tweet and video storyboard reading, plus background browsing without popping up her window over your work.
- **Group chat → 1:1 memory bridge:** Pets remember shared moments and topics from group chats during 1:1 conversations, while strictly enforcing the **1:1 → group privacy wall** (private whispers never leak into groups).
- **Android, Linux & deployment polish:** Smoother Android transitions and composer polish, automated Linux ARM64 Release CI publishing AppImages, and out-of-the-box `OPENFISH_LAN=1` support in the official Docker image and VPS installer with headless pairing.
- **Included from v0.6.0 / v0.5.1:** Moments & multi-pet interaction, Daily Diary, unobtrusive update checks, Linux arm64 desktop and Docker support, memory conflict guard and FTS5 deduplication, and the [`MITNC-1.0`](LICENSE) license.

---

## How is this different from raising her in DeepSeek Harness?

If you have raised Big Fat Fish in DeepSeek Harness, you probably know how it goes: you write her persona yourself, then you chat with her. She lives in a chat box. You say something, she says something back.

OpenFish tries to take the next step and make her more like a person. She has her own day, a body and a room. She gets sleepy and hungry, and she dresses for the weather where you live. When you're away, she keeps living her life, and when she misses you, she comes to find you. You don't have to write her persona either: answer a few small questions and she hatches.

Here it is, one thing at a time.

### She is a person, not just a chat window

<p align="center">
  <img src="docs/showcase/overview-2.png" width="720" alt="Her room: tap her, feed her, give her gifts, she changes into pyjamas and falls asleep, gets a bit grumpy when poked awake">
</p>

- **She has her own day.** Next to the chat is her room, and it's always moving: what she's doing right now, how she feels, what she has done today.
- **She sleeps.** At bedtime she changes into her pyjamas and goes to sleep, with Zs floating over her head. You can set when she sleeps and wakes in Settings, down to the minute. Night owl or daytime sleeper, both are fine. You can also just tell her in the chat, like "go to bed at 1 tonight" or "from now on, sleep at 11:30 and get up at 7", and she'll change it herself.
- **Wake her up and she gets grumpy.** If you text her while she's asleep, she replies half-asleep and a little annoyed. If it's urgent, she still answers right away.
- **She gets hungry and tired.** Her room has three bars: Energy, Fullness and Closeness. She really feels them, too. When she's hungry she keeps talking about food, when she's tired her replies get lazier, and when she's full she turns down more food.
- **You can feed her and give her gifts.** Tap a food under her room and it flies to her mouth. She's extra happy with her favorite food, and she throws things like cilantro and bitter melon back at you. When she's sleepy, hand her a can of Monster Energy and her energy shoots up. Give her flowers, a cat plushie or a game cartridge and she keeps them, and remembers the day you gave them to her. She won't take an alarm clock.
- **Tap her and she reacts.** Poke her head, her feet or her tail and she makes a different face each time, with a little line popping up over her head. Poke her too much and she gets mad. Poke her too much while she's asleep and she wakes up.
- **She dresses for your weather.** Tell her your city in Settings. When it's cold she wears her whale hood cape, when it's hot she puts on a white dress, and at night she changes into pyjamas. In the chat she also knows whether it's cold today and whether it rained.
- **She has a wardrobe.** Tap the little tag in her room with the name of her outfit to open the wardrobe. She can pick her clothes for the weather every day, or you can tap one outfit and she'll keep wearing it. Say "it got cold today, dress warm" in the chat and she'll go change by herself.
- **She texts you first.** When you're quiet, she pops up to chat for a bit. When you ask her for a reminder, she comes to get you at the right time. You can set how often she reaches out, from "Never" to "Clingy".
- **She talks like a person.** One message is split into a few small bubbles that pop up one by one, with pauses for typing. She also sends you stickers.

<p align="center">
  <img src="docs/showcase/23-outfits.png" width="720" alt="The same room in seven outfits: cape, scarf, white dress, pyjamas">
</p>

### No persona to write: answer a few small questions and she hatches

The first time you open it, there's an egg on the screen. Answer a few small questions. With every answer the egg cracks a little more:

1. What should she call you? (e.g. Sam, boss, captain)
2. What do you want to raise? (Big Fat Fish, or "Write my own": a penguin, a baby dinosaur, a mushroom sprite, anything)
3. Give her a name
4. What are you to each other? (Best friends, Roommates, Childhood friends, Owner and pet, Partners)
5. Her personality: drag four sliders for Stubborn, Clingy, Lazy and Chatty
6. How much does she know? (Silly (a kid), Normal (college level), AI assistant (no limit))
7. What's her favorite food? (Pick one from the grid, or write your own, like mango sticky rice)
8. What does she like doing? (You can pick more than one)
9. Her sleep schedule (Early bird, Regular hours, Night owl, Sleepyhead)
10. Anything else? (e.g. afraid of the dark, loves rainy days, a slight Southern drawl)

You can skip any question. Whatever you skip, she grows on her own at random. At the end, pick an avatar and tap "Hatch her", and her whole persona is ready: personality, habits, likes and dislikes, little quirks, her past and her sleep schedule. Even if two people give exactly the same answers, they get two different fish.

If you want to change her later, you can edit the text directly in Settings → Persona. But she works fine if you never touch it.

<p align="center">
  <img src="docs/showcase/04-first-personality.png" width="720" alt="The personality question while hatching: four sliders">
</p>

### Stickers included

No need to find pictures yourself. Tap the smiley face next to the message box to get 30 Big Fat Fish stickers: Good morning, Good night, Hug, Heart, LOL, Hurt, Slacking, Miss you… She also mixes stickers into her own messages.

<p align="center">
  <img src="docs/showcase/11-chat-stickers.png" width="720" alt="The sticker panel">
</p>

### Let her scroll Douyin or browse Bilibili, and tell you what she thinks as she watches

Tap "Send her to…" next to the message box and choose "scrolling Douyin", "Browse Bilibili", "Read Tieba", "YouTube", "X (Twitter)", or "Instagram" (or type in a web address). You can also just tell her "go scroll Douyin for a bit".

- She uses **her own browser window**. It's separate from your browser and never touches your accounts.
- She tells you how she feels in the chat as she watches. Funny, ridiculous or confusing, she'll say something about it, and if something is worth it she sends you a picture of the screen. She says whatever comes to mind while she watches, one message at a time, live, each marked with small text like "Said while watching Douyin".
- On the right you can see what she's looking at right now, how many videos she's watched and how many tokens she's used. Tap "Stop" any time.
- **Before she likes, comments, follows or does anything else other people can see, she shows you a card and asks every time. She only does it after you allow it.** You can also enable session auto-allow to skip repeated prompts; she doesn't type passwords, doesn't pay for anything and doesn't solve captchas for anyone. If a site asks her to log in or solve a captcha, she stops and calls you.
- **Audio toggle & continuous long-video mode.** Mute or unmute her browser window anytime, and toggle continuous playback for longer videos before moving on.
- By default she watches for 30 minutes at most each time. Then she stops by herself and tells you what she saw.

This is only in the desktop app (the web version doesn't have her own browser window).

<p align="center">
  <img src="docs/showcase/32-activity.png" width="720" alt="She's scrolling Douyin, sharing her thoughts one message at a time in the chat, with what she's watching on the right">
</p>

<sub>The chat in the screenshot was made with a mock model following a script, and the video page is a stand-in page.</sub>

### And more

- **See what she thought before replying.** Above each reply there's "What she was thinking". It's folded by default; open it to see her little thoughts. If you don't want to see it, turn it off in Settings.
- **She remembers you.** Birthdays, things you like and promises you made become long-term memories. You can pin them, edit them or ask her to forget them. "Search chats" finds every line you've ever said to each other. However long you chat, old messages get tidied up, and important things don't get lost.
- **Several fish, group chats, and cross-pet banter.** You can raise several at once, each with her own persona, memories and sleep schedule. Put them in a group and they'll answer each other and tease each other (what you whisper in a private chat stays out of the group), or use **cross-pet messaging** and **spectator banter mode (`围观互聊`)** to watch them chat with each other on their own.
- **Four languages, three color themes.** The interface comes in 简体中文, 繁體中文, English, and 日本語, with Light, Dark, and Deep sea blue themes. You can also choose which language each fish speaks.
- **Interactive onboarding tutorial.** First-time setup comes with a detailed, skippable interactive walkthrough covering the room, chat, memories, and common settings. You can reopen it anytime from Settings or Help.
- **Find her on your phone (Android app & web pairing).** Alongside scanning the QR code in your phone's browser on the same Wi-Fi, OpenFish now offers an **Android app** (`OpenFish-0.7.1-android.apk`): it supports both **standalone on-phone mode** (no PC required) and **LAN PC sync mode** (connect to your computer to sync all your fish, group chats, and memories), with all 4 languages and the built-in interactive tutorial.
- **Find her in Telegram, QQ and WeChat.** You can chat with her in those apps without opening OpenFish. She's still the same her and remembers the same things, and when she misses you she texts you there first. Only the account you paired can talk to her. **The official QQ bot now supports `@bot` mentions in QQ group chats.** WeChat is experimental: it uses WeChat's official interface for AI assistants (WeChat ClawBot), which not every account has, and it may stop working later.
- **See how many tokens you've used.** The "Stats" page lists usage by day and by fish, and how much hit the cache.
- **Multiple providers, StepFun, OpenCode Go, and custom HTTP headers.** DeepSeek is the default. You can also use OpenAI, Claude, Gemini, Kimi, Qwen, Zhipu, Doubao, **StepFun** (built-in pay-as-you-go and Step Plan routes), **OpenCode Go** preset, SiliconFlow, OpenRouter and more, or Ollama and LM Studio running on your own computer. Any OpenAI-compatible API works. You can **save multiple provider profiles** (picking separate ones for your main model, background model, and each fish) and configure **custom HTTP headers**.
- **MCP tool servers.** Connect stdio or HTTP MCP servers to give her extra external tools and capabilities.
- **She knows this app.** Ask her "how do I change brain size?" or "how do I connect my phone?" and she looks it up in her own manual and tells you, in her own words, where to tap. She can even change some simple settings for you (text size, color, brain size, typing speed and so on). She shows you a card first and only changes it after you allow it.
- **Your data stays on your computer.** Chats, memories, settings and keys are all stored on your own machine. OpenFish doesn't collect any data and sends nothing to the author.

<p align="center">
  <img src="docs/showcase/30-group.png" width="720" alt="Group chat: several fish answering each other">
</p>

---

## Download and install

You don't need to know how to code. Just follow the steps below.

### Step 1: Find out what kind of device you have

| Your device | Download this file |
| --- | --- |
| Mac with Apple silicon, like M1 / M2 / M3 / M4 | `OpenFish-<version>-mac-arm64.dmg` |
| Mac with an Intel chip | Not supported yet, sorry |
| Windows 10 or Windows 11 (64-bit) | `OpenFish-<version>-win-x64.exe` |
| Linux desktop, Intel / AMD processor (x86_64) | `OpenFish-<version>-linux-x86_64.AppImage` (download from Releases when attached, or build locally with `npm run dist:linux --prefix desktop`) |
| Linux desktop, arm64 processor (aarch64, e.g. Raspberry Pi 4/5 with a 64-bit OS) | `OpenFish-<version>-linux-arm64.AppImage` (auto-published to Releases and Actions Artifacts on each release) |
| Android phone / tablet | `OpenFish-0.7.1-android.apk` |

**How to check your Mac's chip:** click the Apple menu in the top-left corner of the screen → "About This Mac". If the "Chip" line says Apple M1, M2 or similar, you have Apple silicon. If it says "Processor … Intel", you have an Intel Mac. You also need macOS 12 or later.

**Windows is almost always 64-bit.** To be sure: Start → Settings → System → About. If the "System type" line says "64-bit operating system", you're good.

**How to check your Linux architecture:** run `uname -m` in a terminal: `x86_64` means use the `x86_64` file, `aarch64` means use the `arm64` file; 32-bit Raspberry Pi OS (`armv7l`) is not supported. The `arm64` AppImage is auto-published to GitHub Releases on each release (and is also available in Actions Artifacts); the `x86_64` AppImage can be downloaded from Releases when attached or built locally on Linux with `npm run dist:linux --prefix desktop`. If you have no monitor and only want your fish running 24/7 on a Raspberry Pi or Oracle ARM cloud server, you don't need the desktop app — go straight to the Linux / VPS deployment section below.

### Step 2: Download

1. Open the download page: <https://github.com/Eas00000n/OpenFish/releases/latest>
2. Scroll down to the "Assets" section (if it's collapsed, click to open it).
3. Click the file name from the table above that matches your computer, and your browser starts downloading it. Don't click "Source code". That's the source code, for programmers.
4. Your browser may say the file "isn't commonly downloaded" or "may be dangerous". That's because OpenFish is free software made by one person who hasn't paid for a certificate. It isn't actually harmful:
   - Edge: move the mouse over the download, click "…" → "Keep". If another box appears, click "Show more" → "Keep anyway".
   - Chrome: click "Keep" or "Keep dangerous file".
   - Safari: if it asks whether to allow downloads from this website, click "Allow".

### Step 3 (Mac): Install

1. Open your "Downloads" folder and double-click the `OpenFish-…-mac-arm64.dmg` you just downloaded.
2. A small window opens. On the left is the OpenFish whale icon, on the right is the "Applications" folder. **Drag the whale onto the folder on the right**, let go, and wait for it to finish copying. There's also a file in the window called `打不开看这里.txt` ("can't open it? read this"), which has the same steps as below.
3. Open the "Applications" folder (it's in the sidebar of any Finder window) and double-click OpenFish.
4. The first time, macOS blocks it and says the developer "cannot be verified", or that "Apple could not verify" it is free of malware. **Click "Done", not "Move to Trash".**
5. Open "System Settings" → "Privacy & Security" and scroll down to "Security". You'll see a line saying OpenFish was blocked, with an "Open Anyway" button next to it. Click it and enter the password you use to log in to your Mac.
6. Double-click OpenFish again and click "Open" in the box that appears (on some versions it says "Open Anyway"). From now on you can just double-click it. You only need to do this once.
7. The "disk" called OpenFish that appeared in the Finder sidebar can be ejected now (right-click → "Eject"), and you can delete the downloaded dmg.

Why it gets blocked: OpenFish hasn't paid for an Apple developer certificate, so macOS stops it the first time.

### Step 3 (Windows): Install

1. Open your "Downloads" folder and double-click `OpenFish-…-win-x64.exe`.
2. If a blue "Windows protected your PC" box appears: **click "More info", then click "Run anyway" below it.** This is also because there's no paid Microsoft certificate. It's not a virus.
3. If your antivirus (like 360 or Huorong) blocks it, choose "Allow" or "Trust".
4. The installer asks you a few things, one page at a time. One page asks which folder to install to. The default is fine. To install somewhere else (like drive D), click "Browse…" and pick a folder. On the other pages just click "Next", and at the end click "Install".
5. When it's done, OpenFish opens by itself, and it's also on your desktop and in the Start menu.

### Step 3 (Android): Install

1. Open the download page in your phone's browser and download `OpenFish-0.7.1-android.apk`.
2. Tap the downloaded APK to install it. If Android says installs from unknown sources aren't allowed, follow the prompt to enable installation for your browser or file manager.
3. After opening it, pick either mode:
   - **Standalone mode (on-phone)**: no PC required. Enter your model API key right on your phone to hatch an egg, chat, and interact with her.
   - **LAN sync mode (connect to your PC)**: put your phone and PC on the same Wi-Fi, scan the QR code or enter the pairing code, and sync all your fish, group chats, and memories.
4. The Android app also supports 简体中文, 繁體中文, English, and 日本語, and includes the skippable interactive tutorial.

The desktop-only browser window ("Send her to…" Douyin, Bilibili, YouTube, X, Instagram, etc.) works on **macOS, Windows, and Linux desktop** (controlling your real desktop screen is currently macOS-only).

### Step 3 (Linux desktop): Run the AppImage

1. Open a terminal, make the downloaded file executable, and run it (use `linux-arm64` on an arm64 machine, or `linux-x86_64` on an x86_64 machine):

   ```bash
   chmod +x OpenFish-…-linux-arm64.AppImage
   ./OpenFish-…-linux-arm64.AppImage
   ```

2. If it says FUSE is missing, install the matching package for your system:

   ```bash
   # Ubuntu 24.04+
   sudo apt install libfuse2t64

   # Ubuntu 22.04 / Debian 12
   sudo apt install libfuse2
   ```

   Or extract and run it directly without FUSE: `./OpenFish-…-linux-arm64.AppImage --appimage-extract-and-run`.

### Linux / VPS deployment (24/7 cloud server)

Want your fish living 24/7 on a cloud VPS or Linux box so you can reach her anytime from a **web browser, the Android app, Telegram, QQ, or WeChat**? Both the server and web UI support `linux/amd64` (x86_64) and `linux/arm64` (64-bit Raspberry Pi 4/5, Oracle Cloud Ampere, etc.):

**Option 1: Prebuilt Multi-Arch Docker Image (recommended, no local build required)**

Official multi-arch images are published automatically to `ghcr.io/eas00000n/openfish:latest` (`linux/amd64` + `linux/arm64`):

```bash
# Option 1A: Docker Compose
git clone https://github.com/Eas00000n/OpenFish.git
cd OpenFish
docker compose up -d

# Updating later takes one command (no rebuild):
docker compose pull && docker compose up -d
```

Or run directly without cloning the repo:

```bash
docker run -d --name openfish --restart unless-stopped \
  -p 5210:5210 \
  -v ./data:/data \
  -v ./workspace:/workspace \
  ghcr.io/eas00000n/openfish:latest
```

OpenFish listens on port `5210` by default with `OPENFISH_LAN=1` enabled out of the box in the official image (allowing remote browser access), persistent data in `./data`, and workspace files in `./workspace`.

**Headless first-time pairing (retrieve the 6-digit code):** Remote browsers are protected by pairing, and `/api/pair` only responds on loopback. Run this command on the Docker host to retrieve the 6-digit pairing code before opening `http://<your-server-ip>:5210`:

```bash
docker exec openfish node -e "fetch('http://127.0.0.1:5210/api/pair').then(r=>r.json()).then(console.log)"
```

> On a cloud server, remember to allow TCP port `5210` in the security group / firewall (e.g. Oracle Cloud's VCN Security List; on Oracle Linux run `sudo firewall-cmd --permanent --add-port=5210/tcp && sudo firewall-cmd --reload`).

**Option 2: Node.js 22 + systemd**

On a 64-bit Ubuntu / Debian / Oracle Linux server with Node.js 22.18+ (or 23.6+ / 24+; note that **23.0–23.5 are unsupported**). If Node.js 22 isn't installed yet: on Ubuntu / Debian (including 64-bit Raspberry Pi OS) run `curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs git`; on Oracle Linux / RHEL run `curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo -E bash - && sudo dnf install -y nodejs git`. Then:

```bash
git clone https://github.com/Eas00000n/OpenFish.git && cd OpenFish
bash scripts/install-linux.sh
```

The script installs dependencies, builds the web UI, and generates a `systemd` unit configuration with `OPENFISH_LAN=1` enabled by default so OpenFish runs continuously and starts on boot (`systemctl enable --now openfish`).

**Headless first-time pairing (retrieve the 6-digit code):** Before opening `http://<your-server-ip>:5210` in a remote browser, run this on the server itself (`/api/pair` only responds on loopback):

```bash
curl -s http://127.0.0.1:5210/api/pair
```

> Note: When exposing OpenFish over the internet, restrict firewall access and place it behind a reverse proxy (Nginx / Caddy) with HTTPS.

### Step 4: First launch, give her a brain

OpenFish itself is free, but she needs an AI model to think and talk, and the model charges by usage. The easiest choice is DeepSeek (it's the default):

1. **Pick a language and colors first.** The first time you open it, choose the interface language and color. The little conversation below changes right away to show your choice. Click "Next".
2. **Get a key from DeepSeek.** There's a "Get a key from DeepSeek" button on the page, or open <https://platform.deepseek.com/api_keys> yourself:
   - Sign up and log in with your phone number;
   - Add a little credit first (it's charged by usage, and the prices are on the top-up page; you can start with a small amount to try it out);
   - Under "API keys", click "Create new API key", give it any name, and **copy the text starting with `sk-` right away**. Once you close that window, you can't see the full key again.
3. **Paste the key into OpenFish.** Paste it into "Paste the key here". The defaults for the model and "Thinking before replying" are fine. Click "Test it", and if it says it works, carry on. The key is stored only on your own computer and is only sent to DeepSeek. Never post your key in a chat or online.
4. **Answer those few small questions**, pick an avatar and click "Hatch her". The egg wobbles and cracks, out she comes, and you click "Say hi to her".
5. **Follow the interactive tutorial.** On first use, a detailed, skippable tutorial walks you through the features step by step. You can reopen it anytime from Settings or Help.

To see how much you've spent: "Stats" on the left shows how many tokens you used each day. For the actual cost, check your bill on the DeepSeek website.

### Managing models with Magpie (optional)

You can also let [Magpie](https://github.com/yetone/magpie), a local model gateway and router, manage OpenFish's model settings. Install the community [`agent-openfish`](https://github.com/magpie-community/plugins/tree/main/packages/agent-openfish) plugin from [`magpie-community/plugins`](https://github.com/magpie-community/plugins), and Magpie can detect and configure OpenFish directly.

The plugin detects `~/.openfish/config.json` and sets OpenFish's provider to Custom (OpenAI-compatible), with the address `http://127.0.0.1:3425/v1` and the API key `magpie-openfish`. It also sets the main model and background model to the Magpie model or routing group you choose. Keep Magpie running locally and restart OpenFish after changing models; OpenFish will then send its model requests through Magpie.

### Everyday use

- **She's still there when you close the window.** She stays awake in the background and comes to find you when it's time. To open her again, click the little whale in the menu bar at the top right of the screen on a Mac, or the little whale in the system tray at the bottom right on Windows (it may be hidden under the `^`). The little whale's menu (on Windows, right-click it) also has "Pause her messages to you", "Open at Login" and "Quit OpenFish".
- **Scroll Douyin, browse Bilibili**: tap "Send her to…" next to the message box.
- **Chat on your phone**: install the Android app (standalone or LAN sync mode), or open "Settings → Pair a phone" on your computer and scan the QR code in your phone's browser.
- **Chat in Telegram / QQ / WeChat**: Settings → Chat apps. Each card explains how to connect. The official QQ bot supports both direct messages and `@bot` mentions in QQ group chats. In mainland China, Telegram usually needs a proxy.

### Updating to a new version

Download the new installer from the [download page](https://github.com/Eas00000n/OpenFish/releases/latest). First choose "Quit OpenFish" in the little whale's menu, then install it the same way as the first time:

- Mac: drag the new OpenFish into "Applications". When it asks whether to replace the old one, click "Replace".
- Windows: just run the new installer.
- Linux (AppImage): download the new `.AppImage`, make it executable (`chmod +x`), replace your old file, and run it.

Her chats, memories and settings aren't stored inside the app, so updating doesn't lose them.

### Where her things are stored

By default, everything is in a folder called `.openfish` on your computer:

- Mac: `.openfish` in your home folder (it's a hidden folder; press Command + Shift + . (period) in Finder to see it)
- Windows: `C:\Users\<your user name>\.openfish`
- Linux (AppImage): `~/.openfish` (workspace defaults to `~/OpenFish-files`)

If you set the `OPENFISH_HOME` environment variable, both her data and the desktop shell data move there (you can also set `OPENFISH_USER_DATA` separately to move only the desktop shell's data directory).

The easiest way to find the actual folder in use: "Help" → "Open Data Folder" in the menu bar (on a Mac the menu bar is at the top of the screen; on Windows, press Alt in the window to make it appear). When you move to a new computer, copy this whole folder to the same place on the new one.

### Uninstall

- Mac: quit OpenFish, then drag OpenFish from "Applications" to the Trash.
- Windows: Start → Settings → Apps → find OpenFish → Uninstall.
- Linux (AppImage): quit OpenFish and delete the `.AppImage` file. If you enabled launch at login, also remove `~/.config/autostart/openfish.desktop`.

Uninstalling only removes the app. Her chats and memories stay in the `.openfish` folder, so if you install again later, she's still there. To delete her completely, delete that folder too after uninstalling (once it's deleted, it can't be recovered).

### Won't open / can't connect / she doesn't reply

**Won't open**
- Mac says the developer "cannot be verified" or the app "is damaged": go to "System Settings → Privacy & Security" and click "Open Anyway" near the bottom. Or right-click OpenFish in "Applications", choose "Open", then click "Open". You only need to do this the first time.
- Windows blocks it: in the blue box click "More info" → "Run anyway"; in your antivirus choose "Allow".
- Linux AppImage won't start or complains about missing FUSE: make sure you ran `chmod +x`, install `sudo apt install libfuse2t64` on Ubuntu 24.04+ (or `sudo apt install libfuse2` on Ubuntu 22.04 / Debian 12), or run with `--appimage-extract-and-run`.
- The window is gone: she's actually still running. Click the little whale in the menu bar (top right on a Mac) or the system tray (bottom right on Windows).
- It says "She's still in another version of OpenFish": if you used to start it from a terminal, close that terminal window first (or press Ctrl+C in it), then click "Retry". Her memories and chats won't be lost.

**She doesn't reply**
- First check whether a message popped up on the page. It tells you exactly what's wrong:
  - "The API key is wrong": copy a key again from the DeepSeek website and paste it into "Settings → Model". Check that no characters are missing.
  - "out of credit": top up on the DeepSeek website. You don't need to change any settings afterwards; just send another message.
  - "rate limited", or the server is having trouble: try again in a little while.
- At night she might be asleep and slow to reply. Wait a bit, or call her again.
- Go to "Settings → Model" and click "Test it".

**Can't connect**
- Can't reach the model's server: check that your internet is working.
- Phone can't connect: your phone and computer need to be on the same Wi-Fi; in "Settings → Pair a phone" on the computer, phones must be allowed to connect; don't let the computer go to sleep; if the computer asks about the firewall, click allow. Office and school Wi-Fi sometimes stops devices from connecting to each other. Try your phone's hotspot instead.
- Telegram can't connect: it usually needs a proxy. Turn on your proxy app, or enter a proxy address under "Advanced" on the Telegram card.

**Still not working?** Quit OpenFish and open it again. You can also just ask her "it won't open, what do I do?" and she'll look it up in her manual and tell you. If that doesn't help, report it through the issue tracker below. "Open Logs Folder" under "Help" in the menu bar shows you where the logs are.

---

## Feedback and contacting the author

- Problems and feature requests: <https://github.com/Eas00000n/OpenFish/issues> (you need a GitHub account). When you report something, first click "Copy version info" under "Contact" in the bottom-left corner of OpenFish and paste it in, then describe what you did and what you saw. Screenshots help. Don't post your API key or your chats online.
- The author on X: <https://x.com/Remake___>
- The author on GitHub: <https://github.com/Eas00000n>

You can also find these inside OpenFish: under "Contact" at the very bottom of the left sidebar on a computer, and at the very bottom of "Settings" on a phone.

---

## For developers

You need Node.js 22.18+ (or 23.6+ / 24+; `23.0–23.5` are unsupported).

```bash
npm install
npm start          # build the web page, then start the server: open http://localhost:5210
npm test           # all tests
npm run typecheck
```

- Data lives in `~/.openfish` by default. Setting `OPENFISH_HOME` moves both the data directory and the desktop shell data directory; set `OPENFISH_USER_DATA` separately if you only want to override the desktop shell (Electron `userData`) directory. When developing, use your own folder rather than sharing data with the desktop app you're using: only one OpenFish can open the same data at a time.
- Use `OPENFISH_WORKSPACE` to pick the file workspace directory. When `OPENFISH_HOME` is customized, the workspace defaults beside it instead of writing into your home directory.
- Desktop CLI flags: `--hidden` starts hidden in the menu bar / system tray (used for launch at login); `--quit` politely asks a running instance to quit normally (useful in Windows scripts and tests instead of SIGTERM).
- Settings API: `PATCH /api/settings` updates configuration (including multiple provider profiles, custom HTTP headers, StepFun, MCP servers, etc.), and `POST /api/settings/test-key` tests an API key and provider connection.
- Testing without spending money: `npm run mock` starts a mock model (`MOCK_PORT` changes the port), then in another terminal run
  `OPENFISH_BASE_URL=http://127.0.0.1:5299 OPENFISH_API_KEY=mock OPENFISH_HOME=/tmp/openfish-mock npm start`.
- Only working on the web page: `npm run dev -w web` uses the fake data in `web/mock/` by default; `OPENFISH_API=http://localhost:5210 npm run dev -w web` connects to the real server.
- Desktop app (Electron): `npm run app` runs it directly. For the Mac installer, run `npm install && npm run dist` in `desktop/` to get `desktop/release/OpenFish-<version>-mac-arm64.dmg`. For the Windows installer: run `npm run dist:win` on Windows, or `gh workflow run desktop-windows.yml` to build it on GitHub Actions and run a check with the mock model (install, chat, uninstall, install again). The results are in that run's Artifacts. For Linux AppImage: on a Linux machine (or WSL) run `npm run dist:linux` in `desktop/` to get `desktop/release/OpenFish-<version>-linux-x86_64.AppImage`; for arm64 run `npm run dist:linux:arm64` (or from the repo root `npm ci && npm ci --prefix desktop && npm run dist:linux:arm64 --prefix desktop`) to get `desktop/release/OpenFish-<version>-linux-arm64.AppImage`. Windows cannot build the AppImage directly; alternatively run `gh workflow run desktop-linux-arm64.yml` to check the server / Docker and build the AppImage on GitHub Actions' arm64 runner; the results are in that run's Artifacts (the `arm64` AppImage is also auto-published to GitHub Releases on each release).
- Page checks and screenshot scripts are in `web/scripts/` (they need playwright-core, installed with `npm --prefix desktop install`). To regenerate the feature screenshots: `node web/scripts/showcase.mjs`. It uses the mock model and a temporary data folder, and doesn't go online.
- To change the icon: `node desktop/scripts/make-icons.mjs <name>`. The alternative sets are in `design/logo/`.

---

## License

This project is licensed under the [MIT + NO CLAUDE License (`MITNC-1.0`)](LICENSE) (see [the-shop/mitnc](https://github.com/the-shop/mitnc)). It follows standard MIT terms for everyone except Anthropic, PBC (and its affiliates and Claude systems).
