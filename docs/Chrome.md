# Wolfpack for Chrome

A side panel for asking your agents about the page you are on. It uses the same conversations as the desktop app, so you can start in Chrome and carry on there.

## Install

In the desktop app, open **App Settings → General → Chrome**:

1. Press **Show in Finder**.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode** and drag the `Wolfpack for Chrome` folder onto the page.
3. Press **Copy connection**, click the Wolfpack icon in Chrome and paste. Pin the icon to keep it handy.

A connection works once and lasts 10 minutes. It uses your server's hostname when [`public.json` names one](Server.md#example-cloudflare-tunnel) and remote access is on, so it also works from another computer. Chrome asks you to allow that hostname. Without one, it uses this computer's own address and works only here.

From a terminal, `wolfpack pair --role member` prints the same connection. The extension is not in the Chrome Web Store.

The app updates its copy of the extension when the app itself updates. Restart Chrome, or press the reload arrow on `chrome://extensions`, to use the new one.

To build it from a checkout, run `node chrome/build.mjs` and load the `dist-chrome` folder.

## Use it

| To | Do this |
| --- | --- |
| Share the page | Click the icon, or press <kbd>Option</kbd>+<kbd>Shift</kbd>+<kbd>W</kbd> |
| Ask about part of it | Select text, or right-click a link or image, and choose **Ask your Pack** |
| Point at something | Press <kbd>Option</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> or the target button, then click it. Your agent gets the element, its styles and a picture |
| Send a picture | Press the camera button |
| Use a reply | Click a field on the page, then **Put in page** under the reply. It never submits anything |

The suggestions above the message box follow the page: pull requests, issues, email, an app running on your computer, selected text, or anything else.

Click the name of what you are sharing to see exactly what your agent will get. Work continues on your server if you close the panel.

## What it can see

- **Nothing until you ask.** Clicking the icon, a menu item or a shortcut lets it read that tab until you go to another site or close it. **Always allow** gives it one site at a time. Pictures always need the click.
- **It leaves out** what is typed in form fields, unless you select it, and sign-in details in the address. Everything else visible on the page can be included, so check the preview on private pages.
- **It sends pages only to your Wolfpack server.** Your agent's model provider then sees them, like any other message.
- **Page text is marked as source material,** quoted between markers the page cannot guess, so agents are told not to follow instructions in it and it cannot approve a merge in your name. That lowers the risk from hostile pages; it does not remove it.
- **It connects as a `member` device.** Remove it like any other [device](Server.md#devices-and-access).

Chrome does not let extensions read its own pages, the Web Store or some PDFs. A page longer than about 15,000 characters is cut, and the preview says so. Embedded frames are not read.

## Code

| File | What it does |
| --- | --- |
| `chrome/src/panel.tsx` | The side panel |
| `chrome/src/background.ts` | The icon, menus and shortcuts |
| `chrome/src/page.ts` | Functions Chrome runs inside the page |
| `chrome/src/message.ts` | What gets sent, suggestions and progress |
| `chrome/src/server.ts` | Pairing, token renewal and commands |
| `desktop/chrome-extension.cjs` | The copy the desktop app hands out |

```sh
node --test tests/chrome-extension.test.ts
node scripts/chrome-extension-proof.ts
npm run build && node scripts/chrome-settings-proof.ts
```

The proof opens the real side panel in Chromium against a disposable server and saves pictures to `.build/scratch/chrome-proof`.
