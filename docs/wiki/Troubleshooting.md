# Troubleshooting

| You see | Do this |
| --- | --- |
| the scan takes many minutes | add `include` / `exclude` to a `lay.config.json`, or pass it with `--config` |
| `heap out of memory` | scan less with `include` / `exclude` |
| "typecheck off: node_modules missing" | install the project's dependencies, then scan again; links are still shown, type errors are not |
| "apps found in sub folders are not typechecked" | links are shown; for type errors too, list the app's folder under `include` in a top `lay.config.json` |
| the port is not 4777 | something else uses it; lay prints the address it really uses. For live traffic, set `LAY_URL` to it where you run your app |
| a folder is refused | the output folder is inside a project or repository; choose another `--out`, or set `LAY_HOME` |
| Windows or macOS warns about the installer | it is unsigned; choose "More info, Run anyway" (Windows) or "Open Anyway" in System Settings, Privacy & Security (macOS). More in [Desktop app](Desktop-app) |
