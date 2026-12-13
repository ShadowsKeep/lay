// lay desktop: a window around `lay serve`.
//
// The app ships lay's built files and runs them with the Node already on this PC. The window first shows
// the bundled start page (which may call the commands below), then lay's own page on 127.0.0.1. That page
// is a remote origin to Tauri, so it has no access to any command. lay writes its results to its own
// folder in the user's home, never into the scanned project.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Instant;
use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

/// Start node without a console window.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const LOG_LINES: usize = 40;
const RECENT_MAX: usize = 8;
/// Where Tauri serves the bundled start page on Windows. Not read from the window: asked straight after the
/// window is made, it still answers about:blank.
const START_PAGE: &str = "http://tauri.localhost/index.html";

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct Project {
    folder: String,
    config: Option<String>,
}

/// A running `lay serve`. Dropping it closes the job object, which kills node and anything node started.
struct Server {
    _job: win32job::Job,
    child: Child,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
struct Inner {
    server: Option<Server>,
    /// Raised on every start and stop, so that a reader thread of an older server is ignored.
    generation: u64,
    project: Option<Project>,
    port: Option<u16>,
    started: Option<Instant>,
    log: VecDeque<String>,
    error: Option<String>,
    out_of_memory: bool,
}

#[derive(Default, Clone)]
struct Shared(Arc<Mutex<Inner>>);

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[derive(Serialize)]
struct Status {
    state: &'static str,
    project: Option<Project>,
    seconds: u64,
    log: Vec<String>,
    error: Option<String>,
}

#[tauri::command]
fn status(shared: tauri::State<'_, Shared>) -> Status {
    let inner = shared.lock();
    Status {
        state: if inner.server.is_some() && inner.port.is_none() { "scanning" } else { "idle" },
        project: inner.project.clone(),
        seconds: inner.started.map(|t| t.elapsed().as_secs()).unwrap_or(0),
        log: inner.log.iter().cloned().collect(),
        error: inner.error.clone(),
    }
}

#[tauri::command]
fn recent(app: AppHandle) -> Vec<Project> {
    read_recent(&app)
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    app.state::<Shared>().lock().error = None;
    let picked = app.dialog().file().set_title("Choose a project folder").blocking_pick_folder()?;
    picked.into_path().ok().map(|p| plain(&p))
}

#[tauri::command]
async fn pick_config(app: AppHandle) -> Option<String> {
    let picked = app
        .dialog()
        .file()
        .set_title("Choose a lay settings file")
        .add_filter("lay settings (.json)", &["json"])
        .blocking_pick_file()?;
    picked.into_path().ok().map(|p| plain(&p))
}

#[tauri::command]
fn open(app: AppHandle, project: Project) -> Result<(), String> {
    start(&app, project)
}

#[tauri::command]
fn cancel(shared: tauri::State<'_, Shared>) {
    stop(&mut shared.lock());
}

/// A path as text, without the `\\?\` prefix that Node cannot load modules from.
fn plain(path: &Path) -> String {
    dunce::simplified(path).to_string_lossy().into_owned()
}

fn stop(inner: &mut Inner) {
    inner.generation += 1;
    inner.server = None;
    inner.port = None;
    inner.started = None;
}

/// The first node.exe on PATH (absolute entries only) that is not inside the project being opened, so
/// that a project cannot supply the program that reads it.
fn find_node(project: &Path) -> Option<PathBuf> {
    let project = dunce::canonicalize(project).ok()?;
    let usable = |candidate: &Path| {
        candidate.is_file() && dunce::canonicalize(candidate).map(|real| !real.starts_with(&project)).unwrap_or(false)
    };
    if let Some(chosen) = std::env::var_os("LAY_NODE").map(PathBuf::from) {
        if chosen.is_absolute() && usable(&chosen) {
            return Some(chosen);
        }
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let installed = std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("nodejs"));
    std::env::split_paths(&path)
        .chain(installed)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("node.exe"))
        .find(|candidate| usable(candidate))
}

fn kill_on_close_job(child: &Child) -> Result<win32job::Job, String> {
    let job = win32job::Job::create().map_err(|e| e.to_string())?;
    let mut limits = job.query_extended_limit_info().map_err(|e| e.to_string())?;
    limits.limit_kill_on_job_close();
    job.set_extended_limit_info(&limits).map_err(|e| e.to_string())?;
    job.assign_process(child.as_raw_handle() as isize).map_err(|e| e.to_string())?;
    Ok(job)
}

/// The URL in lay's ready line: "lay <version> · serving <name> at http://127.0.0.1:<port>".
fn ready_url(line: &str) -> Option<Url> {
    if !line.starts_with("lay ") || !line.contains(" serving ") {
        return None;
    }
    let at = line.rfind(" at http://127.0.0.1:")?;
    let url = line[at + 4..].split_whitespace().next()?;
    Url::parse(url).ok().filter(|u| u.port().is_some())
}

/// Every open scans the code as it is now: a map left over from an earlier day would mislead.
fn start(app: &AppHandle, project: Project) -> Result<(), String> {
    app.state::<Shared>().lock().error = None; // whatever goes wrong below replaces the last message
    let folder = PathBuf::from(&project.folder);
    if !folder.is_dir() {
        return Err(format!("That folder does not exist: {}", project.folder));
    }
    if let Some(config) = &project.config {
        if !Path::new(config).is_file() {
            return Err(format!("That settings file does not exist: {config}"));
        }
    }
    let node = find_node(&folder).ok_or("Node.js was not found. Install Node 20 or newer, then open lay again.")?;
    let lay = app.path().resource_dir().map_err(|e| e.to_string())?.join("lay");
    let lay = dunce::simplified(&lay).to_path_buf();
    let cli = lay.join("dist").join("cli.js");
    if !cli.is_file() {
        return Err(format!("The app is missing its files: {}", plain(&cli)));
    }

    let shared = app.state::<Shared>().inner().clone();
    let mut inner = shared.lock();
    stop(&mut inner);
    inner.log.clear();
    inner.out_of_memory = false;
    inner.project = Some(project.clone());

    let mut command = Command::new(&node);
    // No --port: lay takes its usual 4777 (or the next free one), which is where live traffic reporters send.
    command.arg(&cli).arg("serve").arg(&folder).arg("--rescan");
    if let Some(config) = &project.config {
        command.arg("--config").arg(config);
    }
    command
        .current_dir(&lay)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    let mut child = command.spawn().map_err(|e| format!("Node could not be started: {e}"))?;
    let job = match kill_on_close_job(&child) {
        Ok(job) => job,
        Err(e) => {
            let _ = child.kill();
            return Err(format!("lay could not be started safely: {e}"));
        }
    };
    let stdout = child.stdout.take().ok_or("no output from node")?;
    let stderr = child.stderr.take().ok_or("no output from node")?;
    let generation = inner.generation;
    inner.started = Some(Instant::now());
    inner.server = Some(Server { _job: job, child });
    drop(inner);

    remember(app, &project);

    let errors = {
        let shared = shared.clone();
        thread::spawn(move || read_lines(stderr, |line| keep(&shared, generation, line)))
    };
    let app = app.clone();
    thread::spawn(move || {
        read_lines(stdout, |line| match ready_url(&line) {
            Some(url) => show(&app, &shared, generation, url),
            None => keep(&shared, generation, line),
        });
        // Output ended: node has exited. Wait for its last error lines before reporting.
        let _ = errors.join();
        ended(&app, &shared, generation);
    });
    Ok(())
}

fn read_lines(stream: impl Read, mut line: impl FnMut(String)) {
    let mut reader = BufReader::new(stream);
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        match reader.read_until(b'\n', &mut bytes) {
            Ok(0) | Err(_) => return,
            Ok(_) => line(String::from_utf8_lossy(&bytes).trim_end().to_string()),
        }
    }
}

fn keep(shared: &Shared, generation: u64, line: String) {
    let mut inner = shared.lock();
    if inner.generation != generation || line.is_empty() {
        return;
    }
    inner.out_of_memory |= line.contains("heap out of memory");
    if inner.log.len() == LOG_LINES {
        inner.log.pop_front();
    }
    inner.log.push_back(line);
}

/// lay is listening: move the window from the start page to lay's page.
fn show(app: &AppHandle, shared: &Shared, generation: u64, url: Url) {
    {
        let mut inner = shared.lock();
        if inner.generation != generation {
            return;
        }
        inner.port = url.port();
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.navigate(url);
    }
}

/// lay stopped on its own. Go back to the start page and say why.
fn ended(app: &AppHandle, shared: &Shared, generation: u64) {
    let was_showing = {
        let mut inner = shared.lock();
        if inner.generation != generation {
            return;
        }
        let was_showing = inner.port.is_some();
        let tail = inner.log.iter().rev().take(4).rev().cloned().collect::<Vec<_>>().join("\n");
        stop(&mut inner);
        inner.error = Some(stopped_message(inner.out_of_memory, &tail));
        was_showing
    };
    if was_showing {
        go_to_start_page(app);
    }
}

fn stopped_message(out_of_memory: bool, tail: &str) -> String {
    if out_of_memory {
        "lay ran out of memory scanning this folder. Add a settings file that limits what is scanned.".to_string()
    } else if tail.is_empty() {
        "lay stopped unexpectedly.".to_string()
    } else {
        format!("lay stopped.\n{tail}")
    }
}

fn recent_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("recent.json"))
}

/// Windows takes either slash and ignores case, so both spellings are one folder.
fn same_folder(a: &str, b: &str) -> bool {
    a.replace('/', "\\").eq_ignore_ascii_case(&b.replace('/', "\\"))
}

fn read_recent(app: &AppHandle) -> Vec<Project> {
    recent_file(app)
        .and_then(|file| fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn remember(app: &AppHandle, project: &Project) {
    let mut list = read_recent(app);
    list.retain(|p| !same_folder(&p.folder, &project.folder));
    list.insert(0, project.clone());
    list.truncate(RECENT_MAX);
    if let (Some(file), Ok(text)) = (recent_file(app), serde_json::to_string_pretty(&list)) {
        if let Some(dir) = file.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(file, text);
    }
}

/// `--folder <dir> [--config <file>]` opens a project straight away (for shortcuts).
fn project_from_args(args: impl Iterator<Item = String>) -> Option<Project> {
    let args: Vec<String> = args.collect();
    // Absolute, because node is started from the app's own folder, not from where the app was started.
    let value = |name: &str| {
        let given = args.iter().position(|a| a == name).and_then(|i| args.get(i + 1))?;
        Some(std::path::absolute(given).map(|p| plain(&p)).unwrap_or_else(|_| given.clone()))
    };
    value("--folder").map(|folder| Project { folder, config: value("--config") })
}

/// Where the window may go: the start page, the lay server this app started, and "open in editor" links.
fn allowed(url: &Url, port: Option<u16>) -> bool {
    match url.scheme() {
        "tauri" | "about" | "vscode" => true,
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost") => true,
            Some("127.0.0.1") => url.scheme() == "http" && port.is_some() && url.port() == port,
            _ => false,
        },
        _ => false,
    }
}

fn go_to_start_page(app: &AppHandle) {
    if let (Ok(url), Some(window)) = (Url::parse(START_PAGE), app.get_webview_window("main")) {
        let _ = window.navigate(url);
    }
}

fn menu_event(app: &AppHandle, id: &str) {
    let shared = app.state::<Shared>().inner().clone();
    match id {
        "open" => {
            {
                let mut inner = shared.lock();
                stop(&mut inner);
                inner.project = None;
                inner.error = None;
            }
            go_to_start_page(app);
        }
        "rescan" => {
            let project = shared.lock().project.clone();
            if let Some(project) = project {
                go_to_start_page(app);
                if let Err(e) = start(app, project) {
                    let mut inner = shared.lock();
                    stop(&mut inner); // the old map is no longer on screen
                    inner.error = Some(e);
                }
            }
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

fn main() {
    let shared = Shared::default();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![status, recent, pick_folder, pick_config, open, cancel])
        .setup(|app| {
            let handle = app.handle();
            let open_item = MenuItem::with_id(handle, "open", "Open another project", true, None::<&str>)?;
            let rescan_item = MenuItem::with_id(handle, "rescan", "Scan again", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(handle, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(handle, &[&Submenu::with_items(handle, "Project", true, &[&open_item, &rescan_item, &quit_item])?])?;
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| menu_event(app, event.id().as_ref()));

            let navigation = app.state::<Shared>().inner().clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("lay")
                .inner_size(1400.0, 900.0)
                .on_navigation(move |url| allowed(url, navigation.lock().port))
                .build()?;

            if let Some(project) = project_from_args(std::env::args().skip(1)) {
                if let Err(e) = start(app.handle(), project) {
                    app.state::<Shared>().lock().error = Some(e);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("lay could not start")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                stop(&mut app.state::<Shared>().lock());
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_ready_line() {
        let url = ready_url("lay 0.1.0 · serving acme at http://127.0.0.1:53124").unwrap();
        assert_eq!(url.port(), Some(53124));
        let watching = ready_url("lay 0.1.0 · serving a at b at http://127.0.0.1:4000 · watching for changes").unwrap();
        assert_eq!(watching.port(), Some(4000));
        assert!(ready_url("pack http: serving at http://127.0.0.1:1").is_none());
        assert!(ready_url("lay 0.1.0 · serving x at http://example.com:80").is_none());
    }

    #[test]
    fn navigation_stays_on_this_app() {
        let go = |u: &str, port| allowed(&Url::parse(u).unwrap(), port);
        assert!(go(START_PAGE, None));
        assert!(go("http://127.0.0.1:5000/#tab=map", Some(5000)));
        assert!(go("vscode://file/C:/a.ts:1", None));
        assert!(!go("http://127.0.0.1:5001/", Some(5000)));
        assert!(!go("http://127.0.0.1/", None));
        assert!(!go("https://example.com/", Some(5000)));
        assert!(!go("file:///C:/Windows/win.ini", Some(5000)));
    }

    #[test]
    fn a_project_cannot_supply_node() {
        let dir = std::env::temp_dir().join(format!("lay-desktop-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("node.exe"), b"not node").unwrap();
        std::env::set_var("LAY_NODE", dir.join("node.exe"));
        let found = find_node(&dir);
        std::env::remove_var("LAY_NODE");
        fs::remove_dir_all(&dir).unwrap();
        assert!(found.map(|p| !p.starts_with(&dir)).unwrap_or(true));
    }

    #[test]
    fn reads_shortcut_arguments() {
        let args = ["--folder", "C:\\a", "--config", "C:\\b.json"].map(String::from);
        assert_eq!(project_from_args(args.into_iter()), Some(Project { folder: "C:\\a".into(), config: Some("C:\\b.json".into()) }));
        assert_eq!(project_from_args(std::iter::empty()), None);
        let relative = project_from_args(["--folder", "sub"].map(String::from).into_iter()).unwrap();
        assert!(Path::new(&relative.folder).is_absolute() && relative.folder.ends_with("sub"));
    }

    #[test]
    fn one_folder_is_listed_once() {
        assert!(same_folder("C:/Dev/App", "c:\\dev\\app"));
        assert!(!same_folder("C:\\Dev\\App", "C:\\Dev\\App2"));
    }

    #[test]
    fn running_out_of_memory_is_said_plainly() {
        assert!(stopped_message(true, "7: 00007FF6 node::OnFatalError").starts_with("lay ran out of memory"));
        assert_eq!(stopped_message(false, "lay: not a directory"), "lay stopped.\nlay: not a directory");
        assert_eq!(stopped_message(false, ""), "lay stopped unexpectedly.");
    }
}
