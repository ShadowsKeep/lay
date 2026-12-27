# Accessibility

lay's workbench is a web page, shown in a browser by `lay serve` and inside the desktop app (Windows, Linux and
macOS). It should be usable without a mouse and without having to see the map. It has not been audited, and
this page does not claim that it meets WCAG or any other standard. It lists what is true today.

## What works

- **Keyboard:** the keys of VS Code, listed under Ctrl+K Ctrl+S. Ctrl+Shift+P or F1 opens a list of everything the page
  can do, so nothing needs the mouse but moving around in a map. `/` or Ctrl+P opens search, `1` to `5` open
  System, Code, Problems, Security and Changes, `Esc` closes or clears, `[` and `]` go back and forward. Inside VS Code the keys
  with Ctrl are VS Code's own; the menu does the same. The arrow keys move in menus, tabs, trees and lists; Delete closes
  a tab. The edges that change a size also take the arrow keys.
- **The map is not the only way to read the facts.** The parts of the system are a tree beside it, and the panel lists
  every link of the one that is picked. All code, Problems, Changes, Calls and Import cycles show the same
  things as rows and text. The arrow keys go from row to row, and Ctrl+F goes to the filter. Lines of code carry their
  file and line.
- **Security:** the rating of a package is a word (critical, high, moderate, low, not rated), its colour only repeats it.
  The arrow keys go from package to package in the side bar and on the page, and Enter opens one. While a check runs, a
  status message says so.
- **Function and route pages:** the arrow keys go from box to box in the diagram, Enter opens one, and a status message
  says which box it is and how much comes before and after it. The same facts are also under "Show as a list", as text with
  buttons and code lines.
- **Names and roles:** menus, tabs, toolbars, buttons and status messages carry ARIA roles, and most controls have an
  accessible name.
- **Themes:** light or dark, as the computer is set, or as you choose in the menu View or in Settings. Movement stops
  when the computer asks for less of it.
- **Contrast:** the colours of text and icons are measured against what they are drawn on (`ui/src/theme.test.ts`):
  at least 4.5 to 1 for text and 3 to 1 for icons that carry meaning. The colours that tell added from removed are not
  measured yet.
- **Reading code:** every evidence line has an "open in editor" link, so you can leave the workbench for your
  own editor.

## Known limits

- It has not been tested with a screen reader or a screen magnifier.
- The System map is built for a pointer. Keyboard support inside it is limited to finding a part (Ctrl+F), its size
  (= and -) and fitting the view. Use the trees, search and the text pages above for the same selections.
- Some meaning is carried by colour: error and warning badges (they also show a count) and the diff overlay on
  the map (Changes lists added, removed and changed items as text).
- The edge of a box on the map is fainter than 3 to 1. Its name and kind carry the meaning.

## Report a barrier

[Open an issue](https://github.com/ShadowsKeep/lay/issues/new?template=bug_report.yml) and say what stopped you,
which view you were in, and what you use (browser or desktop app, operating system, assistive technology). A
barrier is handled like a bug. A pull request that removes one is welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).
