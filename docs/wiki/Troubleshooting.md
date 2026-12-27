# Troubleshooting

| You see | Do this |
| --- | --- |
| the scan takes many minutes | add `include` / `exclude` to a `lay.config.json`, or pass it with `--config` |
| "the programs of this folder do not fit in memory together: reading them one at a time" | nothing: the map is the same, it only takes longer. `include` / `exclude` make it quicker |
| `heap out of memory`, or "lay stopped reading the code because it used more than..." | scan less with `include` / `exclude`, or raise the ceiling with the `LAY_MAX_MEMORY_MB` setting |
| "This project has N source files, more than the 50,000 lay reads at once" | narrow it with `include` / `exclude`, or set `"maxFiles"` in `lay.config.json` (0 for no limit) |
| a package you use is marked as broken | add its name to `"ignorePackages"` in `lay.config.json` (`"@scope/*"` and `"*"` work). It stays on the map, never red |
| "N more parts are not drawn" on the Code map | lay draws 250 parts at first so a big project stays quick; use the buttons beside it to show more, or all |
| "Not updated" in the status bar | the files could not be read again, so the map saved last time is shown; hold the mouse over it to see why |
| "Old parts" in the status bar | the parts of the system could not be read again, so the last ones are shown; the page System says why |
| "Types not checked" in the status bar | install the project's dependencies, then scan again; links are still shown, type errors are not |
| "apps found in sub folders are not typechecked" in the messages | links are shown; for type errors too, list the app's folder under `include` in a top `lay.config.json` |
| the desktop app says "Could not open" a folder | the page says why; **Show Output** has what lay said, and **Open with a Settings File** can limit what is scanned |
| the port is not 4777 | something else uses it; lay prints the address it really uses. For live traffic, set `LAY_URL` to it where you run your app |
| a folder is refused | the output folder is inside a project or repository; choose another `--out`, or set `LAY_HOME` |
| Windows or macOS warns about the installer | it is unsigned; choose "More info, Run anyway" (Windows) or "Open Anyway" in System Settings, Privacy & Security (macOS). More in [Desktop app](Desktop-app) |
