// The start page's other commands: the project list, packs and kits, and AI setup. Each one runs the lay
// that ships with the app. lay's own page cannot reach any of them.
//
// The page never names a file to read or write: those are chosen in native dialogs here. Allowing a kit's
// code, replacing a kit and removing one are confirmed in a native dialog too.

use crate::{as_before, file_dialog, find_node, plain, read_recent, recent_file, same_folder, switch_to, tell, Project};
use serde_json::{json, Value};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// A kit larger than this is not read at all.
const KIT_MAX: u64 = 4 * 1024 * 1024;

/// A kit the person is looking at.
#[derive(Clone)]
struct Kit {
    /// Its bytes, so that what is imported is what was shown.
    bytes: Vec<u8>,
    /// The name of the installed kit that importing it replaces, if any.
    replaces: Option<String>,
}

#[derive(Default)]
pub struct Looked(Mutex<Option<Kit>>);

impl Looked {
    fn set(&self, kit: Option<Kit>) {
        *self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = kit;
    }

    fn get(&self) -> Option<Kit> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }
}

struct Lay {
    node: PathBuf,
    dir: PathBuf,
    cli: PathBuf,
}

/// The shipped lay, and a node that is not inside `keep_out`.
fn bundled(app: &AppHandle, keep_out: Option<&str>) -> Result<Lay, String> {
    let dir = app.path().resource_dir().map_err(|e| e.to_string())?.join("lay");
    let dir = dunce::simplified(&dir).to_path_buf();
    let cli = dir.join("dist").join("cli.js");
    if !cli.is_file() {
        return Err(format!("The app is missing its files: {}", plain(&cli)));
    }
    let keep_out = keep_out.map(PathBuf::from).unwrap_or_else(|| dir.clone());
    let node = find_node(&keep_out).ok_or("Node.js was not found. Install Node 22.12 or newer, then open lay again.")?;
    Ok(Lay { node, dir, cli })
}

/// Runs lay and reads the JSON it prints.
fn ask(lay: &Lay, args: &[&str]) -> Result<Value, String> {
    let mut command = Command::new(&lay.node);
    command.arg(&lay.cli).args(args).current_dir(&lay.dir).env("LAY_NO_RESPAWN", "1").stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(crate::CREATE_NO_WINDOW);
    }
    let out = command.output().map_err(|e| format!("Node could not be started: {e}"))?;
    answer(out.status.success(), &String::from_utf8_lossy(&out.stdout), &String::from_utf8_lossy(&out.stderr))
}

fn answer(succeeded: bool, stdout: &str, stderr: &str) -> Result<Value, String> {
    let parsed = serde_json::from_str::<Value>(stdout.trim())
        .ok()
        .or_else(|| stdout.lines().rev().find_map(|line| serde_json::from_str(line).ok()))
        .filter(Value::is_object);
    match parsed {
        Some(value) if value["ok"] == json!(false) => {
            Err(value["error"]["message"].as_str().unwrap_or("lay refused that.").to_string())
        }
        Some(value) if succeeded => Ok(value),
        _ => Err(stderr.lines().find(|line| !line.trim().is_empty()).unwrap_or("lay could not do that.").to_string()),
    }
}

/// A kit or pack name as lay allows it. Nothing else is put on lay's command line, so a name cannot pass
/// for an option or a path.
fn name(value: &str) -> Result<&str, String> {
    let plain_start = value.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit());
    let plain_rest = value.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if plain_start && plain_rest && value.len() <= 64 {
        Ok(value)
    } else {
        Err("A name is small letters, numbers and dashes, for example my-stack.".to_string())
    }
}

/// The saved list joined to what lay says about each folder, in the same order.
fn rows(recent: &[Project], value: &Value) -> Vec<Value> {
    recent
        .iter()
        .enumerate()
        .map(|(index, project)| {
            let mut row = value["projects"].get(index).filter(|row| row.is_object()).cloned().unwrap_or_else(|| json!({}));
            row["folder"] = json!(project.folder);
            row["config"] = json!(project.config);
            row
        })
        .collect()
}

#[tauri::command]
pub async fn projects(app: AppHandle) -> Result<Vec<Value>, String> {
    let recent = read_recent(&app);
    if recent.is_empty() {
        return Ok(Vec::new());
    }
    let mut args = vec!["projects", "--json"];
    args.extend(recent.iter().map(|project| project.folder.as_str()));
    let value = ask(&bundled(&app, None)?, &args)?;
    Ok(rows(&recent, &value))
}

/// Takes a folder off the list. Nothing in it or saved about it is deleted.
#[tauri::command]
pub fn forget(app: AppHandle, folder: String) -> Result<(), String> {
    let mut list = read_recent(&app);
    list.retain(|project| !same_folder(&project.folder, &folder));
    let file = recent_file(&app).ok_or("The list could not be saved.")?;
    let text = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    fs::write(file, text).map_err(|e| format!("The list could not be saved: {e}"))?;
    tell(&app);
    Ok(())
}

#[tauri::command]
pub async fn packs(app: AppHandle) -> Result<Value, String> {
    ask(&bundled(&app, None)?, &["kit", "list", "--json"])
}

/// The packs lay ships, and whether each is already added.
#[tauri::command]
pub async fn kit_library(app: AppHandle) -> Result<Value, String> {
    ask(&bundled(&app, None)?, &["kit", "library", "--json"])
}

/// Adds a pack lay ships. Its code stays off until it is allowed. None when the person said no to
/// replacing the one they have.
#[tauri::command]
pub async fn kit_add(app: AppHandle, kit: String) -> Result<Option<Value>, String> {
    let kit = name(&kit)?.to_string();
    let lay = bundled(&app, None)?;
    let preview = ask(&lay, &["kit", "add", &kit, "--dry-run", "--json"])?;
    let mut args = vec!["kit", "add", kit.as_str(), "--json"];
    if preview["replaced"] == json!(true) {
        let question = format!("Replace the kit {kit} on this computer with the copy lay ships?\n\nCode that changes is switched off until you allow it again.");
        if !confirmed(&app, "Replace kit", question, "Replace") {
            return Ok(None);
        }
        args.push("--replace");
    }
    ask(&lay, &args).map(Some)
}

/// The app's own copy of the kit being looked at.
const COPY: &str = "looking.laykit.json";

/// lay reads the copy, and names it in what it says. The person knows the file they chose.
fn of_the_chosen(error: String, chosen: &Path) -> String {
    error.replace(COPY, &chosen.file_name().unwrap_or_default().to_string_lossy())
}

fn stash(app: &AppHandle, bytes: &[u8]) -> Result<String, String> {
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let copy = dir.join(COPY);
    fs::write(&copy, bytes).map_err(|e| format!("The kit could not be copied: {e}"))?;
    Ok(plain(&copy))
}

fn read_kit(file: &Path) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    fs::File::open(file)
        .and_then(|open| open.take(KIT_MAX + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("The kit could not be read: {e}"))?;
    if bytes.len() as u64 > KIT_MAX {
        return Err("That file is too large to be a kit.".to_string());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn kit_preview(app: AppHandle) -> Result<Option<Value>, String> {
    app.state::<Looked>().set(None);
    let picked = file_dialog(&app).set_title("Choose a kit").add_filter("lay kit (.json)", &["json"]).blocking_pick_file();
    let Some(file) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let bytes = read_kit(&file)?;
    let copy = stash(&app, &bytes)?;
    let value = ask(&bundled(&app, None)?, &["kit", "import", &copy, "--dry-run", "--json"]).map_err(|e| of_the_chosen(e, &file))?;
    let replaces = (value["replaced"] == json!(true)).then(|| value["kit"]["name"].as_str().unwrap_or_default().to_string());
    app.state::<Looked>().set(Some(Kit { bytes, replaces }));
    Ok(Some(json!({ "kit": value["kit"], "replaces": value["replaced"] })))
}

/// Imports the kit that was shown. None when the person said no to replacing one.
#[tauri::command]
pub async fn kit_import(app: AppHandle) -> Result<Option<Value>, String> {
    let kit = app.state::<Looked>().get().ok_or("Choose the kit again.")?;
    if let Some(name) = &kit.replaces {
        let question = format!("Replace the kit {name} on this computer?\n\nCode that changes is switched off until you allow it again.");
        if !confirmed(&app, "Replace kit", question, "Replace") {
            return Ok(None);
        }
    }
    let copy = stash(&app, &kit.bytes)?;
    let mut args = vec!["kit", "import", copy.as_str(), "--json"];
    if kit.replaces.is_some() {
        args.push("--replace");
    }
    let value = ask(&bundled(&app, None)?, &args)?;
    app.state::<Looked>().set(None);
    Ok(Some(value))
}

fn confirmed(app: &AppHandle, title: &str, message: String, yes: &str) -> bool {
    let mut dialog = app
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(yes.to_string(), "Cancel".to_string()));
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    dialog.blocking_show()
}

/// A kit's contents, with the text of its code. Nothing in it is run.
#[tauri::command]
pub async fn kit_show(app: AppHandle, kit: String) -> Result<Value, String> {
    let kit = name(&kit)?;
    ask(&bundled(&app, None)?, &["kit", "show", kit, "--json"])
}

#[tauri::command]
pub async fn kit_trust(app: AppHandle, kit: String, pack: String, sha256: String) -> Result<(), String> {
    let id = format!("{}/{}", name(&kit)?, name(&pack)?);
    if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("That is not a code fingerprint.".to_string());
    }
    let question = format!(
        "Allow the code of {id} to run?\n\nIt can do anything you can do on this computer. Allow it only if you have read it and trust who made it.\n\nFingerprint: {sha256}"
    );
    if !confirmed(&app, "Allow code", question, "Allow") {
        return Ok(());
    }
    ask(&bundled(&app, None)?, &["kit", "trust", &id, "--sha256", &sha256, "--json"]).map(|_| ())
}

#[tauri::command]
pub async fn kit_untrust(app: AppHandle, kit: String, pack: String) -> Result<(), String> {
    let id = format!("{}/{}", name(&kit)?, name(&pack)?);
    ask(&bundled(&app, None)?, &["kit", "untrust", &id, "--json"]).map(|_| ())
}

#[tauri::command]
pub async fn kit_remove(app: AppHandle, kit: String) -> Result<(), String> {
    let kit = name(&kit)?;
    if !confirmed(&app, "Remove kit", format!("Remove the kit {kit} from this computer?"), "Remove") {
        return Ok(());
    }
    ask(&bundled(&app, None)?, &["kit", "remove", kit, "--json"]).map(|_| ())
}

#[tauri::command]
pub async fn kit_export(app: AppHandle, folder: String, name: String, settings: bool) -> Result<Option<String>, String> {
    let project = read_recent(&app)
        .into_iter()
        .find(|project| same_folder(&project.folder, &folder))
        .ok_or("Open that project first.")?;
    let name = self::name(&name)?;
    let folder = Path::new(&project.folder);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(format!("That folder does not exist: {}", project.folder));
    }
    let picked = file_dialog(&app)
        .set_title("Save the kit")
        .set_file_name(format!("{name}.laykit.json"))
        .add_filter("lay kit (.json)", &["json"])
        .blocking_save_file();
    let Some(out) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    let out = plain(&out);
    let mut args = vec!["kit", "export", "--from", project.folder.as_str(), "--name", name, "--out", out.as_str(), "--json"];
    if settings {
        args.push("--settings");
    }
    if let Some(config) = &project.config {
        args.extend(["--config", config.as_str()]);
    }
    ask(&bundled(&app, Some(&project.folder))?, &args)?;
    Ok(Some(out))
}

/// Quoted for the shell the line will be pasted into.
fn quoted(path: &str) -> String {
    if cfg!(windows) {
        format!("\"{path}\"")
    } else {
        format!("'{}'", path.replace('\'', "'\\''"))
    }
}

fn setup(node: &str, cli: &str) -> Value {
    // "--" is quoted because PowerShell drops a bare one on its way to a script.
    let command = format!("claude mcp add --transport stdio --scope user lay \"--\" {} {} mcp", quoted(node), quoted(cli));
    let servers = json!({ "mcpServers": { "lay": { "type": "stdio", "command": node, "args": [cli, "mcp"] } } });
    json!({ "command": command, "json": serde_json::to_string_pretty(&servers).unwrap_or_default() })
}

#[tauri::command]
pub async fn ai_setup(app: AppHandle) -> Result<Value, String> {
    // An AppImage is mounted somewhere new on every start, so no setting can point into it.
    if std::env::var_os("APPIMAGE").is_some() {
        return Err("AI tools cannot point into an AppImage. Install the .deb, or run lay from source: see the wiki.".to_string());
    }
    let lay = bundled(&app, None)?;
    // macOS runs a quarantined app from a temporary copy, whose path does not last.
    if plain(&lay.cli).contains("/AppTranslocation/") {
        return Err("Move lay to Applications and open it again, so that AI tools can find it.".to_string());
    }
    Ok(setup(&plain(&lay.node), &plain(&lay.cli)))
}

#[tauri::command]
pub async fn save_skill(app: AppHandle) -> Result<Option<String>, String> {
    let dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let text = fs::read(dir.join("lay").join("skills").join("lay").join("SKILL.md"))
        .map_err(|_| "The app is missing the skill file.")?;
    let picked = file_dialog(&app)
        .set_title("Save the skill")
        .set_file_name("SKILL.md")
        .add_filter("Markdown", &["md"])
        .blocking_save_file();
    let Some(out) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    fs::write(&out, text).map_err(|e| format!("The skill could not be saved: {e}"))?;
    Ok(Some(plain(&out)))
}

/// A folder dropped on the window is opened, in place of the one that shows. The start page says so when it was no folder.
pub fn dropped(app: &AppHandle, paths: &[PathBuf]) {
    if let Some(folder) = paths.iter().find(|path| path.is_dir()) {
        let project = as_before(&read_recent(app), plain(folder));
        let app = app.clone();
        std::thread::spawn(move || switch_to(&app, project, false));
    } else if !paths.is_empty() {
        let _ = app.emit("say", "Only a folder can be opened here.");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_kit_has_the_name_of_the_chosen_file() {
        let said = of_the_chosen("looking.laykit.json is not a kit".to_string(), Path::new("music/my kit.json"));
        assert_eq!(said, "my kit.json is not a kit");
    }

    #[test]
    fn only_plain_names_reach_the_command_line() {
        assert!(name("my-stack").is_ok() && name("a1").is_ok());
        for bad in ["", "-x", "--replace", "a/b", "../a", "A", "a b", "a.b", &"a".repeat(65)] {
            assert!(name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_what_lay_prints() {
        assert_eq!(answer(true, "{\"ok\":true,\"n\":1}\n", "").unwrap()["n"], 1);
        assert_eq!(answer(true, "a warning\n{\"ok\":true,\"n\":2}\n", "").unwrap()["n"], 2);
        assert_eq!(answer(false, "{\"ok\":false,\"error\":{\"code\":\"exists\",\"message\":\"already there\"}}", "").unwrap_err(), "already there");
        assert_eq!(answer(false, "", "\nlay: no such file\n").unwrap_err(), "lay: no such file");
        assert!(answer(true, "not json", "").is_err());
    }

    #[test]
    fn the_list_keeps_its_order_and_settings() {
        let recent = [
            Project { folder: "/a".into(), config: Some("/a.json".into()) },
            Project { folder: "/b".into(), config: None },
        ];
        let rows = rows(&recent, &json!({ "projects": [{ "folder": "/a", "missing": false }] }));
        assert_eq!(rows[0]["config"], "/a.json");
        assert_eq!(rows[0]["missing"], false);
        assert_eq!(rows[1]["folder"], "/b");
    }

    #[test]
    fn the_ai_line_quotes_paths() {
        let value = setup("/opt/my node/node", "/opt/lay/dist/cli.js");
        let command = value["command"].as_str().unwrap();
        assert!(command.starts_with("claude mcp add ") && command.ends_with(" mcp"));
        assert!(command.contains(&quoted("/opt/my node/node")));
        assert!(value["json"].as_str().unwrap().contains("\"mcp\""));
    }
}
