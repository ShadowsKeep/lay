# Troubleshooting

| You see | Do this |
| --- | --- |
| the scan takes many minutes | add `include` / `exclude` to a `lay.config.json`, or pass it with `--config` |
| `heap out of memory`, or "lay stopped reading the code because it used more than..." | scan less with `include` / `exclude`, or raise the ceiling with the `LAY_MAX_MEMORY_MB` setting |
| "This project has N source files, more than the 50,000 lay reads at once" | narrow it with `include` / `exclude`, or set `"maxFiles"` in `lay.config.json` (0 for no limit) |
| a package you use is marked as broken | add its name to `"ignorePackages"` in `lay.config.json` (`"@scope/*"` and `"*"` work). It stays on the map, never red |
| "N more parts are not drawn" above the map | the window draws 250 parts at first so a big project stays quick; use "show 250 more" or "show all" |
| "not updated" next to the map | the files could not be read again, so the map saved last time is shown; the message says why |
| "typecheck off: node_modules missing" | install the project's dependencies, then scan again; links are still shown, type errors are not |
| "apps found in sub folders are not typechecked" | links are shown; for type errors too, list the app's folder under `include` in a top `lay.config.json` |
| the port is not 4777 | something else uses it; lay prints the address it really uses. For live traffic, set `LAY_URL` to it where you run your app |
| a folder is refused | the output folder is inside a project or repository; choose another `--out`, or set `LAY_HOME` |
| Windows or macOS warns about the installer | it is unsigned; choose "More info, Run anyway" (Windows) or "Open Anyway" in System Settings, Privacy & Security (macOS). More in [Desktop app](Desktop-app) |
