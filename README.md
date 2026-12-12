# TalkTrack for Windows

The TalkTrack app as a real Windows program.

- Runs in the system tray and starts with Windows, so calls ring even with no browser open.
- Pops to the front on an incoming call.
- Both companies open at the same time as tabs (GR Insurance | AW & TW), each signed in and connected, so calls to either one ring.
- Everything inside the window loads from the TalkTrack website, so app changes show up without reinstalling.

## Get the installer

Every push to `main` builds `TalkTrack-Setup.exe` and attaches it to a new release under **Releases**.
Direct download of the newest version: https://github.com/davidashu/talktrack/releases/latest/download/TalkTrack-Setup.exe
Installed copies update themselves: they check at start and every 4 hours and install on the next restart.
Windows may show "Windows protected your PC" the first time (the installer is not code-signed): click **More info**, then **Run anyway**.

## Build on a PC

Install Node.js 20, then run `npm install` and `npm run dist`. The installer is written to `dist/`.
