# A new look for lay, modelled on VS Code

2026-12-24. Status: approved by the owner, the look on seven drawn boards and this written design in full, with
the change of order and the part that can be dropped. Stage 1 is built, with most of stages 2, 3 and 4: every page has
the new look (see [the plan](../plans/2026-12-24-new-look.md)). The desktop app without a web page gets a design of its own.

## In short

lay's page gets the layout and colours of VS Code: a narrow bar of icons on the left, a side bar, tabs in the
middle, a panel below and a status bar. Today's eight tabs become five places: **System, Code, Problems,
Security, Changes**. Everything lay can do today keeps a place, except the six things listed under
[Removed](#removed).

These are the points where this design differs from the boards or from an earlier decision, each with the choice
made here:

| On the boards | In this design | Why |
|---|---|---|
| A function's page is a list with its code beside it | It opens on the **diagram**; the list is one click away | On 2026-12-23 the owner asked for this to be drawn, not listed |
| "What it does, in order" | "What it does", in the order the code is written | lay reads code and does not run it, so it cannot know the running order |
| lay inside VS Code has four panes and uses your theme's colours | First the map tab in dark or light. The panes and theme colours are a **separate last stage that can be dropped** | The map opens in VS Code's own browser tab, which cannot see the theme |
| Areas with folders inside, for a large project | Apps and services, with their parts grouped by what they are | lay does not know areas |
| Security groups "Act first" and "Update next" | The group names `lay security` already uses | All of lay's surfaces must say the same |
| A Start screen, "Open folder", "Scan again" and "Claude connected" | Only in the desktop app, where the start is the same frame without a folder. "Claude connected" is dropped | A page in the browser has no way to do them, or to know |

**One change of order.** The owner's order is security check, new look, desktop app. This design puts its first
stage, the frame, before stage 2 of the security check. Otherwise the Security screen is built twice.

**One part can be refused**: [more inside VS Code](#the-part-that-can-be-dropped-more-inside-vs-code).
Everything else belongs together.

Problems and Changes were never drawn. They are sketched below in text.

## Intent

lay is a developer tool, and people use it next to their editor. The owner wants it to look like VS Code. Three
earlier ideas, each with a look of its own, were turned down as cartoonish. So the look is not the place to be
original. Someone who knows VS Code should know where to click in lay without being told, and the only thing that
stands out should be the map.

It also has to be drawable twice. The browser and VS Code keep their version of lay, and the desktop app will
later draw the same screens in Rust with no web page inside.

## What the owner decided

- The look of VS Code, in dark and light. Not the three earlier ideas.
- The browser and VS Code versions stay, updated to match.
- Order: security check, then this, then the desktop app in Rust. The change proposed above needs a yes.

Everything else is the author's call and can be changed.

## Goals

1. Someone who uses VS Code finds the parts list, the code, the problems and the search at once.
2. The map is easier to read: thin grey lines, and colour only for the picked part and what it touches.
3. Every fact on screen still leads to a file and line.
4. Big projects open on something readable, never on everything at once.
5. One set of colours and sizes, which the desktop app can use as it is.

## Not goals

- The desktop app without a web page. That is the next design. Its start and
  opening a folder were not goals either, until the owner asked for them to be as in VS Code.
- New facts from the scan, or new languages.
- Editing code, running commands or git from the page.
- Choosing the version to compare with on the page. `lay serve --diff <ref>` stays the way.
- Themes other than dark and light, and extensions.
- A drawn path from an endpoint to a package on the map. lay has no such paths until stage 3 of the security
  check, which adds the drawing with them.
- Phones. The page must not break on a narrow window, but it is not designed for touch.

## Anti-goals

Any of these makes the new look a failure even if the goals work.

- Something people use today can no longer be found, or an old link stops working.
- The page passes itself off as VS Code. lay keeps its own name and its own icon; VS Code's icons only with the notice
  their licence asks for, its name and logo never.
- A line that lay worked out looks like one it saw in the code, or an empty list reads as "unused" or "safe".
- The page can change a project, allow a pack's code or start a program. It has no password. The one thing it
  can save is the answers about security, in lay's own output folder, with the protection the security design
  gives those buttons.
- It feels slower than today on a large project.

## Approaches

| | How it works | Trade-off |
|---|---|---|
| A | Give today's screens the new colours and keep three panes and eight tabs. | The least work, but it still would not work like VS Code. |
| **B, chosen** | Build the new frame first with today's screens inside it, then redo the screens one place at a time. Same code base, same server, same links. | Every stage can be released. For a few releases some inner screens look older than the frame. |
| C | Build a second interface beside the old one and switch when it is finished. | A clean start, but nothing to release for a long time and two interfaces to keep working. |
| D | Write it once in Rust, for the browser too. | One code base. But selecting text, screen readers and VS Code get worse in the browser, and it would settle the desktop design before that is made. |

## The same as VS Code: every function

The owner looked at stage 1 and said: the main screen is nothing like VS Code, Settings must act the same as VS Code,
and every function must work the way VS Code would do it. Measured on VS Code 1.151.1 and read in its source, which is
open (MIT). This section wins over anything above it that says something else.

**One idea carries it: everything is a command.** A command has a category, a name and maybe a key. The menus, the
command list, the icons, the right-click menus and the list of keys all come from the one list in
`ui/src/commands.ts`, so none of them can forget a function.

| What lay does | How VS Code does it, and so lay |
|---|---|
| Window in the desktop app | One row: icon, menus, back and forward, search, layout icons, window buttons. No second bar, no own menu row (Windows; the Mac and Linux keep their system's bar) |
| Open, scan again, open in the browser, quit | File menu: Open Folder (`Ctrl+K Ctrl+O`), Open Recent, Scan Again, Open in Browser, Close Folder, Exit |
| Do anything by name | Command list: `Ctrl+Shift+P` or `F1`, or `>` in the search |
| Search parts and code | `Ctrl+P`, one box in the top centre |
| Go to a place | Icon bar. A second click on the same icon hides the side bar. `Ctrl+Shift+E`, `Ctrl+Shift+M`, `Ctrl+Shift+G`, `Ctrl+Shift+X` |
| Packs | Where Extensions are: a list in the side bar, the pack's page in a tab |
| Side bar, panel, details | `Ctrl+B`, `Ctrl+J`, `Ctrl+Alt+B`, and three icons in the title row |
| Find a part on the map | Find box at the top right of the page: `Ctrl+F`, "2 of 7", `Enter` and `Shift+Enter`, `Esc` |
| What the map shows (kinds, links, packs, worked-out links, only problems) | A list with check boxes in the side bar, "Shown on the map", folded like any other list |
| All parts, by app and kind | A tree in the side bar, like the files |
| Fit, open and close all boxes, whole map or overview, reload | Icons at the right end of the tab row, "…" for the rest |
| Where you are on the map | The path under the tabs |
| Details of what is picked, problems, live calls | The panel at the bottom: Details, Problems, Live Calls. Drag its edge, make it full height, close it |
| Problems | By file, with a filter, counts in the status bar |
| Anything on one thing | Right click: on a box, a tab, a row, a problem |
| Settings | `Ctrl+,`: a window over the page with a search, groups at the left, one row for each setting, saved at once, a coloured bar at what was changed, a gear with Reset Setting, Copy Setting ID and Copy Setting as JSON |
| Keys | `Ctrl+K Ctrl+S`: a list that can be searched |
| Colours | `Ctrl+K Ctrl+T`, or in Settings |
| Start of the desktop app | The same window without a folder, as VS Code opens: a Welcome tab (Start, Recent, the last scans), "No Folder Opened" in the side bar with Open Folder and Open Recent, and the mark with the keys when every tab is closed |
| Opening a folder | At once, from the menu, the list or by dropping it on the window. A folder dropped on a map takes its place |
| Kits | In the side bar at Packs: Installed, Library and Built In with a search. A kit is a page in a tab, with its code, Allow Code and Remove. Import a Kit and Save a Kit are commands |
| What goes wrong with something you asked for | A message at the bottom right, until it is closed |
| Scanning | A line that runs at the top of the page, the steps on the page with Stop, "Scanning" in the status bar, and what lay says in the Output tab of the panel |

What stays lay's own: the five places, the map itself, the single keys `/`, `[`, `]`, `f` and `1` to `5` (VS Code has
none, but inside VS Code they are the only ones a page can have), and lay's name and icon.

**Decided while building it:**

- One click picks and a double click opens, on every map and in every list. The panel opens a moment after the click,
  so that a double click still finds its box.
- The panel is at the bottom, for everything but code. Code keeps its details in the second side bar, at the right.
- The boxes on the maps have one line: an icon and a name. Lines are thin and grey, with right angles. What a line does
  is written on it only while it, or what it belongs to, is picked. This replaces the coloured kinds.
- `Ctrl+K` alone no longer opens the search: it is the first of two keys, as in VS Code. `Ctrl+P` and `/` do.
- Back returns to what was picked before. The address says `pick|<part>` for that.
- The row at the top of the desktop window asks the app for something by going to `lay:<action>`. The app takes only
  what is on its list (`ACTIONS` in `desktop/src-tauri/src/main.rs`), and a page has no other way in.
- The start page of the desktop app is part of the same code (`ui/src/start/`), and draws the same frame. The page of
  the project is served by lay and the start page is inside the app, so the app keeps your settings, the sizes of the
  side bar and the panel, and the commands you used last (`page.json`) and hands them to both.
- The app does not open the last folder by itself when it starts. VS Code does. Here a scan can take minutes, and the
  Welcome page has the folder one click away.
- A folder opens with the settings file it had the last time. Another one is a command, or a right click in Recent.
- Kits are added and removed while no folder is open. With a folder open, Packs says what it uses.
- All pages with lists have one form: a line per thing, the code of the picked one under the list, details at the right.
  Problems is grouped by file at first, and its filters are in the side bar. The tree of files is only at Code.
- The kinds of links have no colours of their own in the lists. The code map has them only for what changed.
- Not built yet, from stages 3 and 4: the page with a whole file in colours, the outline, the ties between a part and
  its code, and one list of problems made by lay itself. Now the page joins the two lists it gets.

**Licence.** VS Code's code is MIT and its icons are CC BY 4.0, so both may be used with a notice. Its name and its logo
are Microsoft's, and are not used. Until the owner agrees to add the icon package, the icons are lay's own drawings.

## The frame

```
+--------------------------------------------------------------------------------------------+
| lay  View Go Help     < >   [ Search my-shop                Ctrl+K ]        [side] [panel] |  title row
+--+----------------------+------------------------------------------------------------------+
|S | SYSTEM               | System map x | parcel-webhook x |                                |  tabs
|C | [Filter 20 parts   ] | my-shop > Shipping > parcel-webhook                              |  where you are
|P | v Runs            7  |                                                                  |
|! |   cron               |  [POST /webhook]--starts-->[parcel-webhook]--creates-->[parcel]  |  the map
|+ |   parcel-webhook     |                                   |                              |
|  | v Stores          4  |                                   +--calls-->[Shippo]            |
|  |   parcel             |------------------------------------------------------------------|
|  | v Shown on the map   | Links 3 | Problems 1 | Live calls                                |  panel
|K |   [x] Starts      4  | Started by  POST /webhook        parcel-webhook.ts:15            |
|A |   [x] Calls       4  | Creates     parcel               parcel-webhook.ts:7             |
|* |   [ ] Contains    3  | Calls       Shippo               parcel-webhook.ts:8             |
+--+----------------------+------------------------------------------------------------------+
| (x) 1 error   20 parts, 21 links              Scanned 5 minutes ago   compose, http, map   |  status bar
+--------------------------------------------------------------------------------------------+
```

- **Icon bar**, 44 wide: System, Code, Problems, Security, Changes. At the bottom: Packs, Connect AI, Settings.
  The active one has a filled square behind it. Problems and Security carry a count.
- **Side bar**, 292 wide: a title row, a filter box and trees with 22 px rows, in panes that fold.
- **Tabs** and, under them, the path to what is open.
- **Panel**, 220 high: Links, Problems, Live calls. It is about the picked thing.
- **Status bar**: errors, counts, and how fresh the scan is.
- The side bar, the panel and the code column can be dragged to size and hidden. Sizes are remembered, and a
  double click on the edge resets one.

### Tabs and moving around

- A tab is one open page: a map, a function, a file, a list. One click opens a page in a **preview** tab, with
  its title in italics, which the next click reuses. A double click keeps it open.
- The side bar belongs to the place of the active tab. A click on an icon shows that place's last tab, or its
  home page: the map, the code map, the list of problems, the packages, the changes.
- **Code opens beside the page**, in a second column, at the line that was clicked. This replaces the short
  excerpts that open in place today. There are never more than two columns.
- What a click does:

| On | One click | Double click |
|---|---|---|
| A box on the map | picks it: its lines light up and the panel shows its links | opens it: its page, or one level deeper, or unfolds a group |
| A line on the map | picks it: the panel shows every link behind it | the same |
| A row in the side bar | picks it on the map when a map is open, else opens its page in the preview tab | opens its page and keeps the tab |
| A row in the panel or a list, on the name | picks that part | opens its page |
| A row in the panel or a list, on the file and line | opens the code beside the page | the same, and keeps the tab |

  Enter does what a double click does. Today a click on a large project's map goes deeper at once; that becomes
  the double click, so that every map works the same. The panel also has "Open as a page", for people who do not
  double click.
- Back and forward go through pages and picked things together, up to 200 steps, as today.
- Open tabs belong to one browser window and are forgotten when it closes. The address holds only the active
  one.
- System and Code each keep their own picked thing, as today. A part that lay ties to code has "Show in Code";
  code that belongs to a part has "Show in System". When lay knows no such tie, there is no button.

### Old links and keys

The address keeps its form, `#tab=...&sel=...&x=...&sys=...`. Each old tab name stays valid and opens the same
facts:

| Old `tab=` | Opens |
|---|---|
| `system` | System, at `sys` |
| `map`, `table`, `flow`, `summary` | Code: the map, the list, the calls, the page of the thing |
| `cycles` | Code: import cycles |
| `broken` | Problems |
| `diff` | Changes |

`sel`, `edge`, `x`, `k`, `ext`, `nt`, `iss` and `sys` keep their meaning. New pages get new names: `function`,
`fields`, `timers`, `checks`, `source`, `security`, `packs`, `ai`, `settings`. Without an address the page opens
on the System map when the scan has parts, else on the code map. Today it always opens on the code map.

| Key | Does | Today |
|---|---|---|
| `/` or Ctrl+K | search | same |
| Esc, `[`, `]`, `f` | close or clear, back, forward, fit the map | same |
| `1` to `5` | the five places | `1` to `8` were the eight tabs |
| Ctrl+B, Ctrl+J | hide or show the side bar, the panel | new |

Inside VS Code the keys with Ctrl are the editor's own (Ctrl+K starts its own shortcuts, Ctrl+B its own side bar), so
lay neither uses nor names them there. Each one also has a button.

### Windows of other widths

- From 1,100 px: as drawn.
- 720 to 1,099 px: the side bar is 240 wide, and code opens as a tab instead of a second column.
- Under 720 px, which includes a VS Code editor split in two: the side bar slides over the page and starts
  hidden.

## Colours, type and shapes

The values are those of VS Code 1.151's default dark and light themes, whose theme files have the MIT licence;
their notice goes with lay's other notices. They live in one file, `ui/theme/tokens.json`. The page's CSS is
made from it, and the desktop app reads the same file.

| Use | Dark | Light |
|---|---|---|
| Bars and panels | `#191A1B` | `#FAFAFD` |
| Page and code | `#121314` | `#FFFFFF` |
| Edges, rules inside a page | `#2A2B2C` `#2A2B2C` | `#E4E5E6` `#E9EAEC` |
| Text, strong text, dim text and icons | `#BFBFBF` `#EDEDED` `#8C8C8C` | `#202020` `#202020` `#606060` |
| Accent, link | `#3994BC` `#48A0C7` | `#0069CC` `#0069CC` |
| Main button, count, both with white | `#297AA0` `#307E9F` | `#0069CC` `#0069CC` |
| Second button | clear, edge `#333536` | `#EAEAEA` |
| Picked row, row under the pointer, active icon | `#2C2D2E` `#232425` `#313233` | `#DADADC` `#E6E6E8` `#D6D6D6` |
| Field and its edge, checkbox edge | `#191A1B` `#333536` `#707070` | `#FFFFFF` `#D8D8D8` `#868686` |
| Map box, its edge, line, picked box | `#202122` `#47494B` `#6E7173` `#17303C` | `#FAFAFD` `#BFC1C4` `#8A8D91` `#E3EFFA` |
| Error, warning, fine | `#F48771` `#E5BA7D` `#73C991` | `#AD0707` `#895503` `#587C0C` |
| Icons: function, data, event and address, TypeScript | `#B180D7` `#75BEFF` `#EE9D28` `#57A3F8` | `#652D90` `#007ACC` `#B85F00` `#0F62C4` |
| Code: plain, keyword, string, function | `#C9D1D9` `#FF7B72` `#A5D6FF` `#D2A8FF` | `#1F2328` `#CF222E` `#0A3069` `#8250DF` |
| Code: comment, variable, constant | `#8B949E` `#FFA657` `#79C0FF` | `#68717B` `#953800` `#0550AE` |
| Line number, current line | `#858889` `#242526` | `#606060` `#F5F5F6` |

- **Type**: the system's own font (`"Segoe WPC", "Segoe UI", system-ui`) at 13 px, 12 px for second lines, 18 to
  20 px for page titles. Code in `Consolas, "Cascadia Mono", Menlo` at 13 px. Nothing is downloaded. Titles are
  in normal case.
- **Shapes**: 8 px corners on panels, 4 px on controls, 1 px edges, 4 px between panels.
- **Solid fills only**, with no blur or see-through layers, so the Rust app can draw the same.
- **Contrast**: text at least 4.5 to 1, icons and lines that carry meaning at least 3 to 1. Measured, the
  coloured and dim texts miss that on picked rows (light link 3.9, light green 3.5), so **on a picked row, and
  on a row under the pointer, all text takes the normal text colour**. VS Code's own grey for hints in fields is
  too faint, so dim text is used there. Two more were too faint on the current line of code: the light comment
  colour is a shade darker than VS Code's, and the number of the current line takes the normal text colour. The
  edge of a map box is fainter than 3 to 1 on purpose: its icon and name carry the meaning.
- New visitors get dark or light from their computer's setting. A choice made earlier is kept.
- **Icons** are drawn for lay, 16 px, one line weight. VS Code's own set (`@vscode/codicons`, CC BY 4.0) may be used
  with its notice: the owner has not decided yet.

### Words

The page uses the words people use, and the same word everywhere. The command line, files and docs for pack
authors keep theirs.

| Today | New |
|---|---|
| node, entity | part (System), or what it is: function, file, record |
| relation, edge | link |
| inferred | worked out |
| evidence | where in the code |
| broken | problems |
| crons | timers |
| info issue | note |

## The map

- Boxes are 28 px high: an icon and a name. The full name and what it is show on hover and in the panel.
- Lines are thin, grey and right-angled, with a small arrowhead. **Colour is only for the picked part**: its own
  lines and neighbours take the accent colour, and only its lines carry words, such as "starts" or "calls POST
  /tracks/".
- State is never shown by colour alone:

| State | Drawn as |
|---|---|
| Seen in the code | a plain line |
| Worked out, not seen | a dashed line |
| In your `lay.ts` map and found | a plain line with a small tick |
| In your `lay.ts` map and not found | a red line with a cross, to a red box |
| Only the record matches, fields unknown | a dashed line that says "same record" |
| Seen in live traffic, not in the code | a dotted line |
| Live traffic on a line | a wider line with a rate; errors add a red count |
| Fully watched and nothing seen | a plain line that says "none in 1 h" |
| Cannot be watched | no mark; the panel says so |
| Both ways (code map) | an arrowhead at both ends |
| Added, removed (changes shown) | green with a plus, red with a minus |

- A key at the bottom left lists only the states now on screen. Zoom and "Fit" are at the bottom right.
- **Kinds from packs.** A pack can add kinds with a name, short text and colour of its own. Kinds lay knows get
  a drawn icon. Any other shows the pack's short text in a small square, in the pack's colour, moved towards the
  text colour until it reaches 4.5 to 1.
- **Names are measured, not counted.** Today boxes are sized by a fixed letter width, which only works for code
  fonts. The page measures the real text. Tests use a fixed table of widths, so layouts stay the same on every
  computer.

### Large projects

Above 60 parts the map opens on apps and services and how they connect, and a click goes deeper: one app, two
apps side by side, one part and its neighbours. All of that exists today. New is **Steps away 1, 2, 3** around
one part, with "10 of 400 parts" below it. Boxes past 60 fold into "+12 more". "Whole map" stays, with its
filters.

The boards showed areas with folders inside. lay knows apps and services, not areas, so those are the groups,
and inside each the parts are grouped by what they are.

## The five places

Each item is marked: **moved** (same feature, new spot), **restyled**, or **new**.

### System

Side bar:

- **Pages** (moved): Map, Functions and routes, Timers, Your map. Not drawn on the boards.
- **Parts** tree (new): Runs, Screens, Stores, Outside services, Apps and config files, then a group for each
  other kind that packs add. Above 60 parts the top level is the app or service. The filter box narrows the
  tree, lights up matches on the map and goes to the next one with Enter (moved).
- **Shown on the map** (restyled): Starts, Calls, Reads and writes, Connects, Contains, each with a count. Under
  "More": every kind of link and part by itself, packs, hide worked-out links, only parts with problems, expand,
  collapse, reset.

Pages:

- **Map**: overview, one app, two apps compared, one part, whole map (restyled). Steps away 2 and 3 (new).
- **A function or route** (restyled): the diagram first. It takes the full width and scrolls sideways when it
  does not fit. "List" shows the same facts as text: Started by, What it does, What that sets off, Not found.
  The rows of "What it does" follow the code from top to bottom, and are numbered only when they are all in one
  file. The last choice is remembered. The rule that empty never means unused stays, word for word. "No sign-in
  needed" shows only when a pack found it in the code.
- **Functions and routes**: the search over functions, routes, apps, records and fields (moved).
- **Fields of a record**: who writes, reads, selects on and is woken by each field (moved).
- **Timers**: every scheduled function, when it runs, what it reads and writes (moved).
- **Your map**: the result of `lay.ts`, passed, failed and warnings, parts with no links, and copy as text
  (moved from "checks").

### Code

Side bar: **Pages** (Code map, All code, Import cycles), the **Files** tree with counts and problem marks
(moved), and the **Outline** of the open file (new).

- **Code map** (restyled): expand and collapse, kinds of link, outside packages, hide tests, only problems,
  changes laid over it, the limit of 250 parts with "show more" and "show all".
- **All code** (moved from Table): sort by name, kind, file, lines, used by and uses; filter by kind and text,
  or inside the picked thing.
- **Calls** (moved from Flow): what it calls or what calls it, how deep, which kinds, start again from here.
- **The page of a file, folder or symbol** (moved): what the inspector and the summary show today, on one page.
  First where it is, its signature, comment, tags, size and id, with buttons to copy the id and to show it on
  the map. Then its links by kind, with the first code line, all or none, what is inside, and its problems. For
  a folder or file also the public surface, unused exports, depends on, depended on by, hotspots, entry points,
  cycles and outside packages.
- **Import cycles** (moved), each as a chain with the code lines.
- **The code itself** (new as a page; today only short excerpts): the whole file, read only, with coloured code,
  line numbers and marks on the lines lay has a fact about. "Open in your editor" stays on every line. A file
  that can hold secrets is never shown, as today, and the page says why.

### Problems

One list for what is today in the Broken tab, the strip under the System map and the failed checks.

```
PROBLEMS                    | Problems x |
[Filter                   ] | 3 errors, 5 warnings.  14 notes hidden  [Show notes]
v Severity                  |
  [x] Errors            3   | v checkout.ts   website/src                                           2
  [x] Warnings          5   |     (x) "rateFor" is not exported by billing/tax.ts      line 4   missing export
  [ ] Notes            14   |         import { rateFor } from '../billing/tax'
v Kind                      |     /!\ POST /prices/sync is called, but no route        line 9   http
  [x] Missing export    1   |         answers it
  [x] ...                   | v lay.ts                                                              1
v Where                     |     (x) hooks.slack.com is in your map, but lay did      line 9   your map
  [ ] Only inside the       |         not find it
      picked thing          |
                            | Not checked: types, because packages are not installed
```

- Grouped by file, or by kind (moved). A click opens the code beside the list and picks the part.
- Filters by severity, kind, text and "only inside the picked thing", with counts, as in the Broken tab (moved).
- **One finding, one row.** In the demo project the failed check of `lay.ts` line 9 and the problem on that line
  are the same finding. A check and a problem with the same file, line and message are joined, so nothing is
  counted twice.
- **The count on the icon is errors only.** Warnings show in the status bar. Notes are hidden until asked for,
  and their number is always shown.
- What was not checked, and the scan's own messages, are at the end of the list (moved from the header). The
  scan of parts can still be running or can have failed. The list then says so at the top, and the icon shows no
  count rather than a zero.

### Security

Comes with stage 2 of [the security check](2026-12-24-security-check-design.md), which gives the page its data.
It shows what the engine says, in the engine's words and order: this screen works nothing out.

- Side bar: the engine's groups, one row for each package and version with its fix, and NEW on what came in the
  last 7 days.
- **Gone**: what is no longer found stays listed for 30 days with the reason. **Snooze** hides what is found now
  until a date, with a written reason. Snoozed rows are counted and can be shown. Both follow the rules of the
  security design.
- Page of a package: known problems with rating and link, the version that fixes them and whether it is a large
  step, where the lockfile names it, and "Where your code uses this is not worked out yet" until later stages.
- Home page: when the services were asked, the counts, **what was not checked and why**, the question before the
  first check, and the switches for asking online and for the daily check.
- It never says safe. With nothing found it says "None known for these packages" with the date.
- It names its sources: OSV, GitHub Advisory Database, Packagist and CISA. When lay listens on the network, the
  buttons are off and the page says so.
- The count on the icon is the number of packages with a known problem that is not snoozed. Until stage 5 the
  icon is not there.

### Changes

```
CHANGES                     | Changes x |
Since main                  | my-shop: main  ->  your files now                 [Show on the code map]
v Newly broken          1   |
v Fixed                 2   | Newly broken 1
v Files               3 1 4 |   (x) Cannot find module "./currency"                 price-list.ts:2
v Functions and types 9 2 6 | Fixed 2
v Links              21 8   | How folders depend on each other
                            |   From       To          Kind      Before   Now
                            |   website    billing     imports        0     3   added
                            |   api        legacy      calls          5     0   removed
```

- Everything the Diff tab shows today: newly broken, fixed, folder links before and after, added, removed and
  changed, links added and removed (moved). Numbers read "added, removed, changed" and say so on hover.
- With nothing to compare with, the page shows the command: `lay serve --diff <git ref>`.

### At the bottom

- **Packs** (moved from the System side panel): the packs of this project, applied or not and why, what each
  found, and errors. Read only. Importing a kit and allowing its code stay in the desktop app and the command
  line.
- **Connect AI** (new on the page; today only in the desktop app and VS Code): the commands for Claude Code and
  the settings for other tools, with a copy button. The page runs nothing.
- **Settings**: dark, light or as the computer; reset the sizes; the list of keys.

## The panel, search and status bar

- **Links** (moved from the inspector and the detail panel): the picked thing's links, each with its file and
  line, then one step further. For a picked line: every link behind it, with "other direction". "Open as a page"
  gives it the full height.
- **Problems**: those of the picked thing.
- **Live calls** (moved): show on the map or not, the time window, pause, the sources and their state, recent
  traffic, what could not be matched and why, and the results of `lay test --live`. For a picked part or link it
  adds the numbers seen: how many, how fast, which answers, the last few. The map marks stay on by default, as
  today.
- **Search** (new): one box finds parts and code. Today there are two, one for each. Parts come first.
- **Status bar** (moved from the header): errors and warnings, counts, how long ago the scan was, "Updating",
  "Not updated" with the reason, "Offline", packs, "types not checked", "packages not installed", and lay's
  version. A click opens where the detail is.
- With `--watch` the page follows the files and marks changed ones for a moment, as today. Without it, "Reload"
  asks the server again.

### When there is nothing to show

Every message there is today stays, in plain words and with what to do next: still loading, could not load with
"Try again", no packs apply to this project and why, packs ran and found nothing, no links, nothing matches the
filter with "Clear filters", a part that is no longer in the scan, no live traffic yet with the command to start
it.

## Removed

1. A colour for each kind of link on the code map, and pack colours on lines. The words, the filters and hover
   say the kind.
2. The keys `6`, `7` and `8`.
3. The inspector as a column that is always there. The panel and the page of a thing replace it.
4. Code excerpts that open in place. The code opens beside the page instead.
5. The revision number in the header. It moves to the hover text of the scan's age.
6. Lower-case labels and the code font for everything.

## The three homes of the page

| | Browser | VS Code | Desktop app until the Rust one |
|---|---|---|---|
| Title row | yes, no window buttons | no: one row with the place, back, forward and search | yes: it is the window's title bar on Windows, and under the system's own bar and menu elsewhere |
| Icon bar and status bar | yes | no, VS Code has its own | yes |
| Colours | dark or light | dark or light, as the editor is when it opens | dark or light |

- The extension opens the page with `?host=vscode&theme=dark`, and the page then leaves out what VS Code already
  draws. It does this only for VS Code's built-in browser. When the page opens in the normal browser instead, it
  gets no such address and shows the whole frame.
- In VS Code the one row holds: a menu with all the places, Packs, Connect AI and Settings; back and forward;
  search; the buttons for the side bar and the panel; and the state of the scan, such as "Updating", "Not
  updated" or "types not checked".
- The extension looks for a tab to use again by lay's address. That search must also match an address with
  `?host=...` in it.
- The start of the desktop app is the same frame without a folder ([how](#the-same-as-vs-code-every-function)).

### The part that can be dropped: more inside VS Code

As drawn on the board: the panes System, Problems and Security under "This file", the map in lay's own tab with
the colours of the user's theme, and lay's error count in VS Code's status bar.

This goes against a "not goal" of [the extension's design](2026-12-23-vscode-extension-design.md), a map panel
of its own, so it needs the owner's yes as part of this design. It is the last stage and nothing else needs it.
The page's files then come from the extension, and its questions to lay go through the extension. The server
keeps refusing to be framed and to answer other sites.

## What changes in the engine

The rule from the security design holds here too: screens work nothing out that another screen also needs.

1. `/api/problems`: the joined list, with the same filters, counts and pages as `/api/issues`, which stays. It
   says whether the scan of parts is ready, still running or failed. The logic of the checks moves from the page
   into the engine for this.
2. `/api/source` today gives at most 500 lines each way and not how long the file is. It also gets the number of
   lines, so that the page can read a file in pieces as someone scrolls. It can also send which stretches of a
   line are keyword, string, comment and so on. First for JavaScript and TypeScript, with the TypeScript package
   lay already has. Other languages show plain.

The security data comes with its own design. No new package is needed to run lay, and the page's security rules
stay as they are.

## Order of work

Each stage is a pull request of its own, can be released, and updates the docs and pictures it makes wrong.

| Stage | What works after it |
|---|---|
| 1. Frame | New colours, frame, places, tabs, search, status bar, old links, the VS Code row and the start of the desktop app. Today's screens run inside it, with today's inspector in the second column. |
| 2. System | The new map, parts tree, function page and the panel. Code lines still open as short excerpts. |
| 3. Code | The new code map, files, lists, the page of a thing, and coloured code beside every page. |
| 4. Problems and Changes | The joined list and the new Changes page. |
| 5. Security | The place itself. Needs stage 2 of the security check, whose screen is then built once, in the new look. |
| 6. More inside VS Code | The droppable part. |

So the order over both designs is: stage 1 here, stage 2 of the security check, then the rest.

Docs that name today's tabs: `docs/DESIGN.md`, `docs/USER-MAP.md`, `docs/LIVE.md`, `ACCESSIBILITY.md`, the wiki
pages, and the pictures in the README.

## Testing

- The [feature list](#the-five-places) above is the checklist: a stage is done when every item it touches is
  found and works.
- Tests for every old address in the table, with its parameters, and for the new ones.
- A test that reads `tokens.json` and fails when a text or icon colour misses its contrast on any background it
  is allowed on.
- Tests for joining problems and checks, on the demo project: one error, not two.
- The existing tests for the map, the diagram, live traffic and search keep passing. Layout tests use the fixed
  letter widths.
- By hand, in dark and light, at 1,440, 900 and 530 px wide, with the keyboard only: the demo project, a project
  above 60 parts, one with more than 10,000 files, one with no packs, and one that is not in git.
- Speed is measured on the same large project before stage 1 and after each stage. Opening the page, opening a
  map and moving it may not get slower.

## Limits to say out loud

- `ACCESSIBILITY.md` promises that the facts can be read without the map. The parts tree, the lists and the
  panel keep that promise. Moving around inside the map with the keyboard is not part of this.
- It has not been tried with a screen reader.
- The key Ctrl+J opens the downloads in some browsers when the page does not have the focus.
- The colours follow VS Code 1.151. When VS Code changes its look, lay does not follow by itself.

## Left to the builder

The icons, component and file names, how tabs are stored, how `tokens.json` becomes CSS, the wording of
messages, animation (short, and none when the computer asks for less motion), and the test layout.
