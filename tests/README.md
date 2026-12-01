# Phantom launcher tests

These scripts drive the real launcher through its own window (over the Chrome DevTools
protocol) and start real Minecraft games, so run them on a PC with both Phantom versions
installed. They play as the account the launcher is signed in to.

Close any other Minecraft first. A second game running at the same time makes start times
3 to 5 times slower.

Use PowerShell from the `phantom-launcher` folder. `OUT` is where screenshots go.

| Script | What it checks | Time |
|---|---|---|
| `test-crash.js` | Crash doctor scoring on made-up crash reports (no game, no window) | seconds |
| `test-ui.js` | Settings, mod updates, the older-world warning, layout at 800 px (no game) | 30 s |
| `test-app.js` | Play on each version, the game loads and closes | 1-2 min per version |
| `test-features.js` | Profiles, wardrobe, crash doctor end to end, live card, join command, recap | 4-5 min |
| `test-world.js` | Opens a copy of "New World" in 1.21.11: live card, join from inside a world, recap | 3 min |
| `test-new.js` | A throwaway setup: graphics tuning, HUD layout, a shader and resource pack, tray mode, stats; plays a world copy with the shader on | 4 min |
| `test-modpack.js` | Modpack import: a real pack installs; unsafe, Forge and wrong-version packs are refused (no game) | 10 s |
| `test-offline.js` | Each version starts with the network blocked inside the launcher (offline test name) | 1-2 min |

```powershell
node tests\test-crash.js "$env:TEMP\phantom-crash-test" .
```

```powershell
$env:OUT = "$env:TEMP\phantom-ui"; node tests\test-ui.js node_modules\electron\dist\electron.exe .
```

```powershell
node tests\test-app.js "$env:LOCALAPPDATA\Programs\Phantom\Phantom.exe" "$env:TEMP\phantom-app" "1.21.11,1.21.1"
```

```powershell
$env:OUT = "$env:TEMP\phantom-features"; $env:VERSION = "1.21.11"; node tests\test-features.js "$env:LOCALAPPDATA\Programs\Phantom\Phantom.exe"
```

```powershell
$env:OUT = "$env:TEMP\phantom-world"; node tests\test-world.js "$env:LOCALAPPDATA\Programs\Phantom\Phantom.exe"
```

```powershell
$env:OUT = "$env:TEMP\phantom-new"; node tests\test-new.js "$env:LOCALAPPDATA\Programs\Phantom\Phantom.exe"
```

```powershell
node tests\test-modpack.js "$env:TEMP\phantom-pack-test"
```

```powershell
node tests\test-offline.js "1.21.11,1.21.1"
```

To test the code in this folder instead of the installed app, pass
`node_modules\electron\dist\electron.exe .` in place of the Phantom.exe path.

Notes:
- `test-features.js` adds a broken test mod to check the crash doctor, then removes it. It also
  saves and restores your mod set through a temporary profile.
- `test-new.js` creates "Test PvP" and "Phantom Setup Test" and removes both (the setup's folder goes
  to the Recycle Bin). It switches the keystrokes and armor HUD on and back off.
- `test-world.js` copies "New World" to "Phantom Link Test" and deletes the copy afterwards.
- Run the installer silently from PowerShell (`& ".\dist\Phantom Setup 0.1.0.exe" /S`), not Git Bash,
  which turns `/S` into a path.
- The scripts start the launcher with Chromium's background throttling off. Without that, a
  screenshot of a launcher window that is hidden in the tray or covered by the game never
  arrives, and the run stalls.
