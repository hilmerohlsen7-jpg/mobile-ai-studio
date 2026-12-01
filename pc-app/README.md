# Mobile AI Studio for Windows

The same app page as the phone, in a Windows window. Electron 22 (the last version that runs on Windows 7/8), so it works on Windows 7, 8, 10, 11, 32 and 64-bit.

* `MobileAIStudio-PC-x64.exe` – 64-bit: online AI plus local AI (llama.cpp engine bundled).
* `MobileAIStudio-PC-ia32.exe` – 32-bit: online AI (local models need a 64-bit engine).

Portable: no install, no Python. Data lives in `%APPDATA%\mobile-ai-studio-pc` (models in `models`).

Step 1 (this version): AI chat, online AI, model list/download/import, web lookup.
Not yet on PC: files, sync, vault, network, browser, voice (they show as empty).

`bridge.js` is the PC twin of Bridge.kt. `scripts/prep.js` copies the phone `index.html` and the model catalog at build time.
