# Accessibility

lay's workbench is a web page, shown in a browser by `lay serve` and inside the desktop app (Windows, Linux and
macOS). It should be usable without a mouse and without having to see the map. It has not been audited, and
this page does not claim that it meets WCAG or any other standard. It lists what is true today.

## What works

- **Keyboard:** `/` or Ctrl+K opens search, `1` to `8` switch views, `Esc` closes or clears, `[` and `]` go
  back and forward through selections, `f` fits the map. In the tree, the arrow keys move, open and close, and
  Enter selects.
- **The map is not the only way to read the facts.** The Table, Broken, Flow and Cycles views show the same
  things as rows and text. Evidence lines carry a `file:line` location.
- **Function and route pages:** the diagram's facts are also under "Show as a list", as text with buttons and
  code lines.
- **Names and roles:** tabs, toolbars, buttons and status messages carry ARIA roles, and most controls have an
  accessible name.
- **Themes:** a light and a dark theme, switched with a button.
- **Reading code:** every evidence line has an "open in editor" link, so you can leave the workbench for your
  own editor.

## Known limits

- It has not been tested with a screen reader or a screen magnifier.
- The map is built for a pointer. Keyboard support inside it is limited to fitting the view. Use the tree, search
  and the text views above for the same selections.
- Some meaning is carried by colour: error and warning badges (they also show a count) and the diff overlay on
  the map (the Diff view lists added, removed and changed items as text).
- Colour contrast has not been measured.
- The theme does not follow the operating system setting, and the short transitions and the flash on changed
  files do not follow the reduced-motion setting.

## Report a barrier

[Open an issue](https://github.com/ShadowsKeep/lay/issues/new?template=bug_report.yml) and say what stopped you,
which view you were in, and what you use (browser or desktop app, operating system, assistive technology). A
barrier is handled like a bug. A pull request that removes one is welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).
