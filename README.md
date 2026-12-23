<p align="center"><img src="assets/bunny-512.png" width="160" alt="Bunny"></p>

<h1 align="center">Bunny</h1>

<p align="center">A little desktop companion that reminds you of the few things that matter.<br>Made for creators, developers and founders. Powered by Claude Code.</p>

---

Bunny is a soft coral creature that sits on your taskbar, hops around a little, and nudges you about your **top 3 priorities** on the schedule you choose. It reminds; it only writes drafts when you ask.

## What Bunny does

- **Your top 3, on your schedule.** Tell Bunny in your own words what to keep you on ("every weekday at 10, give me 3 post ideas", "remind me every other Monday that the newsletter goes out"). It turns that into reminders.
- **📌 A to-do list that remembers.** Say "remind me to email Sam at 3" and it's saved, with a nudge at 3. The To do tab is always one click away.
- **🎩 The Mad Hatter's hat.** Double-click Bunny and it turns into a hat. Type any idea and drop it in. Bunny brings ideas back when they fit.
- **🕳️ Rabbit-hole check (optional, off by default).** Bunny can notice when you've drifted. See [Privacy](#privacy) for exactly what that involves.
- **🤕 Honest when something's wrong.** If Bunny can't reach Claude, it shows a headache and a "!" instead of failing quietly. Click it to fix it.

## Requirements

- **Windows 10 or 11** (64-bit).
- **[Claude Code](https://claude.com/product/claude-code)** installed and signed in, on a Claude plan that includes Claude Code. Bunny does its thinking through Claude Code on your own account; it has no servers of its own.

## Install

1. Install Claude Code and sign in once (open a terminal, run `claude`, and follow the sign-in).
2. Download **Bunny-Setup-x.y.z.exe** from the [latest release](../../releases/latest) and run it.
3. Windows may show **"Windows protected your PC"**, because the installer isn't code-signed yet. Click **More info → Run anyway**.
4. Bunny appears above your taskbar and walks you through a short tour.

## Using Bunny

| To… | Do this |
| --- | --- |
| Chat, see your to-do list or your ideas | Click Bunny |
| Drop an idea in the hat | Double-click Bunny |
| Settings (top 3, rabbit hole, monochrome, reduce motion, start with Windows) | Right-click Bunny |
| Move Bunny | Drag it (it lands back on the taskbar) |
| Hide Bunny | Flick it off the screen |
| Call Bunny back | Click the tray icon, or press **Ctrl+Alt+B** |
| Pet / tickle | Move your cursor slowly / quickly over it |

**Stay signed in for a year:** Claude Code logins can expire. Right-click Bunny → **🔑 Year-long Claude login…** to create a long-lived token. It's stored encrypted for your Windows user, and Bunny reminds you two weeks before it runs out.

## Privacy

- Your priorities, to-dos, ideas and chat stay on your computer (in `%APPDATA%\Bunny` and `%APPDATA%\3am-agents`).
- When Bunny thinks (a reminder, a reply), it sends the relevant text (your message, top 3, open to-dos and recent ideas) to Claude through **your** Claude Code, like any Claude Code session.
- **Rabbit-hole check** (off unless you turn it on): every few seconds Bunny notes which app and window title is in front. That list stays on your computer. **Once an hour, a short summary of those window titles, with your top 3 and open to-dos, is sent to Claude** (this part is AI) to judge whether you've drifted. No screenshots, keystrokes or files are ever sent. Switch it off any time from the right-click menu.

- **Uninstalling** removes the app but keeps your data. To remove that too, delete the two folders above.

## Without Claude

The to-do list, timed to-do reminders and the ideas hat work without Claude Code. Chat, top 3 reminders and the rabbit-hole check need it.

## Run from source

```bash
npm install
npm start
```

Build the Windows installer into `dist/`:

```bash
npm run dist
```

## License

MIT © 2026 3AM:ENERGY
