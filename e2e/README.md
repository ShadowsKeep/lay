# The page tests

A list of everything a person can do in the pages, each line of it tried in a real browser with a real mouse and real
keys. It uses the Chrome, Edge or Chromium that is on the computer, hidden, and needs no packages.

```
npm run build
npm run test:page                         every list
npm run test:page -- welcome              one list
npm run test:page -- --only "last tab"    the lines with that text
npm run test:page -- rest --part 1/3      a third of a list, so that three can run at the same time
npm run test:page -- --list               the lines, without trying them
npm run test:page -- --write              writes them down in LIST.md
```

`CHROME` names another browser, `LAY_CLI` another build of lay. `PAGE_FONT=Verdana` shows the pages in a wide font, as Linux
does, and `PAGE_SLOW=4` on a computer that is four times slower. A line that fails leaves a picture and the results in
`e2e/out/`, which stays out of git.

## Writing a line

Each file here is a list: `title`, `project` (what `serve` in `lib/start.mjs` gets) and a default function with its lines.

- A line says what the person does and what they get: "the x of the last tab goes to Welcome".
- Every line starts with a new page and an empty storage. `p.goto('#tab=map')` opens the page.
- A target is `css`, or `css :: the text`: `p.click('.menu-item :: Close Folder')`. A click fails when something else
  lies over the target, as it would for a person.
- `p.press('Ctrl+K Ctrl+W')`, `p.type`, `p.fill`, `p.wheel`, `p.drag`, `p.hover`; `p.see`, `p.gone`, `p.until` wait.
- `p.app({ recent })` shows the page as it is in the desktop app; what it asks of the window is in `p.asked`.
- `p.cutOff()` finds text that is cut off, and `p.nameless()` buttons without a name.
- An error in the console, an exception or a request that fails makes the line fail. `p.expects('404')` allows one.
- A list can start what it needs itself: `start()` gives `{ url, stop }` in place of `project`. `security.mjs` does it to have the
  online services played by `lib/made-up-services.mjs`. No line contacts a server.
- Check what the person sees or gets, never how the code does it. Demo projects only.
