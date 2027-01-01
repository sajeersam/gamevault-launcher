# GameVault — Steam-Style Windows Game Launcher

A Steam-inspired desktop game launcher built with **Electron** for Windows. Point it at any folder containing your PC games (`.exe`, `.lnk`, `.bat`, or nested game subfolders), and it automatically extracts their real Windows icons, detects local cover art, and lets you launch and track your games from a clean Steam-style library.

## Features
- **One-Click Folder Scan**: Select one or more game folders; supports both direct `.lnk`/`.exe` shortcuts and nested game folders (automatically skips `unins000.exe`, `vcredist`, `dxsetup`, crash handlers, etc.).
- **Automatic Windows Icon Extraction**: Pulls high-resolution `.exe` and `.lnk` icons natively via Electron's `app.getFileIcon` (no native C++ build tools required).
- **Steam-Style Library UI**:
  - Left game list sidebar with search, favorites, hidden filter, and live running indicators
  - Recent Games shelf & vertical cover-art grid with quick hover Play button
  - Full Game Detail Hero view with blurred backdrop, large green **PLAY** button, play time, and last played date
- **Customization**: Right-click any game to favorite, rename, set custom cover art (or drop `cover.jpg`/`poster.png` into the game folder), open file location, or hide.
- **Play Time & Running Status**: Launches each game with its proper working directory (`cwd`) and tracks active sessions and total play time.

## How to Run on Windows

### Prerequisites
- Install [Node.js (LTS)](https://nodejs.org/) on your Windows PC.

### Run the App
Open Command Prompt or PowerShell inside the `steam-game-launcher` folder and run:

```bash
npm install
npm start
```

### Build a Windows `.exe` Installer or Portable App
To package GameVault into a standalone Windows `.exe` you can double-click anytime:

```bash
# Build NSIS installer + Portable .exe (output in dist/)
npm run build:win

# Or build Portable .exe only
npm run build:portable
```

The generated `.exe` will appear inside the `dist/` folder.
