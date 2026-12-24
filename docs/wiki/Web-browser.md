# In your browser

lay shows its map as a page in your own browser. The page comes from your computer, not from the internet: there is no
website to sign in to, and your code is not uploaded.

## Start

You need [Node.js](https://nodejs.org) 22.12 or newer and git.

1. Install lay:

   ```sh
   npm install -g @shadowskeep/lay
   ```

2. Start it in your project, and let it open the page:

   ```sh
   lay serve path/to/your/project --open
   ```

3. Leave the terminal open while you look at the map. `Ctrl+C` stops lay.

The address is normally `http://127.0.0.1:4777`. When that port is taken, lay takes the next free one and prints it.

## Useful options

| Option | Does |
| --- | --- |
| `--open` | opens the page for you |
| `--watch` | reads changed files again and updates the page while you work |
| `--diff <ref>` | fills **Changes** with what is different since a git ref, such as `main` |
| `--rescan` | reads everything again instead of using the saved scan |
| `--port <number>` | uses another port |

## Good to know

- It works on Windows, Linux and macOS, in a recent browser. Several tabs can be open at once.
- The address in the bar is the place you are at. Copy it, or use Back, as on any page. It works for you only: another
  computer cannot open it.
- `--host` with another address opens the page to your whole network, source code included, with no password. lay warns
  you first. See [Safety and privacy](Safety-and-privacy).
- What is on the page, and the keys: [Getting started](Getting-started#the-window).
