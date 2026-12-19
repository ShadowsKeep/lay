// lay desktop: a window around `lay serve`.
//
// The app ships lay's built files and runs them with the Node already on this computer. The window first shows
// the bundled start page (which may call the commands below), then lay's own page on 127.0.0.1. That page
// is a remote origin to Tauri, so it has no access to any command. lay writes its results to its own
// folder in the user's home, never into the scanned project.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod opening;
mod screen;

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, Read};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::{AppHandle, DragDropEvent, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

/// Start node without a console window.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const LOG_LINES: usize = 40;
const RECENT_MAX: usize = 8;
/// The longest the window waits for lay's page after lay says it is ready (a large project can keep lay busy for
/// minutes), before lay is stopped and the start page says so.
const OPEN_LIMIT: Duration = Duration::from_secs(300);
const NOT_ANSWERING: &str = "lay is running but did not show its page within 5 minutes, so it was stopped. Open the project again, or add a settings file that limits what is scanned.";
/// The most heap lay asks for, in MB (MAX_HEAP_MB in src/cli-main.ts).
const MAX_HEAP_MB: u64 = 16384;
/// Where Tauri serves the bundled start page. Not read from the window: asked straight after the window is
/// made, it still answers about:blank.
#[cfg(windows)]
const START_PAGE: &str = "http://tauri.localhost/index.html";
#[cfg(unix)]
const START_PAGE: &str = "tauri://localhost/index.html";
/// The name Node's program has on PATH.
#[cfg(windows)]
const NODE: &str = "node.exe";
#[cfg(unix)]
const NODE: &str = "node";

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct Project {
    folder: String,
    config: Option<String>,
}

/// A running `lay serve`. Dropping it stops node and anything node started: on Windows by closing the job
/// object, elsewhere by ending node's process group. `child` holds node's input open until then.
struct Server {
    #[cfg(windows)]
    _job: win32job::Job,
    child: Child,
}

impl Drop for Server {
    fn drop(&mut self) {
        #[cfg(unix)]
        end_group(&mut self.child);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// SIGTERM to node's process group, so that lay can save the traffic it holds, then SIGKILL for what is left.
#[cfg(unix)]
fn end_group(child: &mut Child) {
    let group = child.id() as libc::pid_t;
    if matches!(child.try_wait(), Ok(None)) {
        // SAFETY: killpg takes two numbers. The child is not reaped yet, so its id still names its group.
        unsafe { libc::killpg(group, libc::SIGTERM) };
        let until = Instant::now() + std::time::Duration::from_millis(1500);
        while matches!(child.try_wait(), Ok(None)) && Instant::now() < until {
            thread::sleep(std::time::Duration::from_millis(25));
        }
    }
    // SAFETY: as above; a group's number is not given out again while any process is left in the group.
    unsafe { libc::killpg(group, libc::SIGKILL) };
}

#[derive(Default)]
struct Inner {
    server: Option<Server>,
    /// Raised on every start and stop, so that a reader thread of an older server is ignored.
    generation: u64,
    project: Option<Project>,
    port: Option<u16>,
    /// lay is ready and the window is waiting for its page to answer (the start page shows a loader).
    opening: bool,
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

/// What the start page shows: "scanning" while lay reads the code, "opening" once lay is ready and its page is
/// being waited for, "idle" when nothing is running or lay's own page is on screen.
fn state_name(running: bool, opening: bool, showing: bool) -> &'static str {
    match (running, showing, opening) {
        (false, _, _) | (_, true, _) => "idle",
        (true, false, true) => "opening",
        (true, false, false) => "scanning",
    }
}

#[tauri::command]
fn status(shared: tauri::State<'_, Shared>) -> Status {
    let inner = shared.lock();
    Status {
        state: state_name(inner.server.is_some(), inner.opening, inner.port.is_some()),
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

/// A file dialog that belongs to the window: the window waits for it, and it cannot hide behind it.
fn file_dialog(app: &AppHandle) -> FileDialogBuilder<tauri::Wry> {
    let dialog = app.dialog().file();
    match app.get_webview_window("main") {
        Some(window) => dialog.set_parent(&window),
        None => dialog,
    }
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    app.state::<Shared>().lock().error = None;
    let picked = file_dialog(&app).set_title("Choose a project folder").blocking_pick_folder()?;
    picked.into_path().ok().map(|p| plain(&p))
}

#[tauri::command]
async fn pick_config(app: AppHandle) -> Option<String> {
    let picked = file_dialog(&app)
        .set_title("Choose a lay settings file")
        .add_filter("lay settings (.json)", &["json"])
        .blocking_pick_file()?;
    picked.into_path().ok().map(|p| plain(&p))
}

#[tauri::command]
fn open(app: AppHandle, project: Project) -> Result<(), String> {
    start(&app, project, false)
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
    inner.opening = false;
    inner.started = None;
}

/// The first node on PATH (absolute entries only), else in a usual install folder, that is not inside the
/// project being opened, so that a project cannot supply the program that reads it.
fn find_node(project: &Path) -> Option<PathBuf> {
    let project = dunce::canonicalize(project).ok()?;
    let usable = |candidate: &Path| {
        runnable(candidate) && dunce::canonicalize(candidate).map(|real| !real.starts_with(&project)).unwrap_or(false)
    };
    if let Some(chosen) = std::env::var_os("LAY_NODE").map(PathBuf::from) {
        if chosen.is_absolute() && usable(&chosen) {
            return Some(chosen);
        }
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain(usual_dirs())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(NODE))
        .find(|candidate| usable(candidate))
}

#[cfg(windows)]
fn runnable(file: &Path) -> bool {
    file.is_file()
}

#[cfg(unix)]
fn runnable(file: &Path) -> bool {
    file.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

/// Where node is looked for when PATH has none.
#[cfg(windows)]
fn usual_dirs() -> Vec<PathBuf> {
    std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("nodejs")).into_iter().collect()
}

/// An app started from Finder or a launcher does not get the PATH of a terminal.
#[cfg(unix)]
fn usual_dirs() -> Vec<PathBuf> {
    let set = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    installer_dirs(set("HOME"), set("NVM_DIR"), set("FNM_DIR"))
}

/// Where the common ways of installing Node put it on macOS and Linux: Homebrew, the installer from
/// nodejs.org, Volta, nvm and fnm.
#[cfg(any(unix, test))]
fn installer_dirs(home: Option<PathBuf>, nvm: Option<PathBuf>, fnm: Option<PathBuf>) -> Vec<PathBuf> {
    let mut dirs = vec![PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")];
    if let Some(home) = &home {
        dirs.push(home.join(".volta/bin"));
    }
    if let Some(nvm) = nvm.or_else(|| home.as_ref().map(|home| home.join(".nvm"))) {
        dirs.extend(newest_first(&nvm.join("versions/node"), "bin"));
    }
    // fnm keeps its versions under one of these, depending on the system and on its age
    let usual = home.iter().flat_map(|home| [".local/share/fnm", "Library/Application Support/fnm", ".fnm"].map(|dir| home.join(dir)));
    for root in fnm.into_iter().chain(usual) {
        dirs.push(root.join("aliases/default/bin"));
        dirs.extend(newest_first(&root.join("node-versions"), "installation/bin"));
    }
    dirs
}

/// `<root>/v<version>/<bin>` for every version there, the newest first.
#[cfg(any(unix, test))]
fn newest_first(root: &Path, bin: &str) -> Vec<PathBuf> {
    let version = |name: &std::ffi::OsStr| -> Option<Vec<u32>> {
        name.to_str()?.strip_prefix('v')?.split('.').map(|part| part.parse().ok()).collect()
    };
    let mut found: Vec<(Vec<u32>, PathBuf)> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| Some((version(&entry.file_name())?, entry.path().join(bin))))
        .collect();
    found.sort_by(|a, b| b.cmp(a));
    found.into_iter().map(|(_, dir)| dir).collect()
}

/// The heap to give node, in MB: lay's own rule (heapRespawnPlan in src/cli-main.ts), applied to the first node.
/// Without it lay starts a second node for a larger heap and the first only waits. None when NODE_OPTIONS
/// already sets the heap, or the memory is unknown; lay then does as it does on the command line.
fn heap_mb(total: Option<u64>, limit: Option<u64>, node_options: &str) -> Option<u64> {
    if node_options.replace('_', "-").contains("--max-old-space-size") {
        return None;
    }
    let total = total?;
    let memory = limit.filter(|limit| *limit > 0 && *limit < total).unwrap_or(total);
    Some((memory * 6 / 10 / (1024 * 1024)).min(MAX_HEAP_MB)).filter(|mb| *mb > 0)
}

/// This computer's memory in bytes, as Node's os.totalmem() has it.
#[cfg(windows)]
fn total_memory() -> Option<u64> {
    /// MEMORYSTATUSEX
    #[repr(C)]
    struct MemoryStatus {
        length: u32,
        load: u32,
        total: u64,
        rest: [u64; 6],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(status: *mut MemoryStatus) -> i32;
    }
    let mut status = MemoryStatus { length: std::mem::size_of::<MemoryStatus>() as u32, load: 0, total: 0, rest: [0; 6] };
    // SAFETY: the struct is laid out as the call expects, with its own size in the first field.
    (unsafe { GlobalMemoryStatusEx(&mut status) } != 0).then_some(status.total)
}

#[cfg(unix)]
fn total_memory() -> Option<u64> {
    // SAFETY: sysconf only reads a setting; it answers -1 when it cannot.
    let (pages, size) = unsafe { (libc::sysconf(libc::_SC_PHYS_PAGES), libc::sysconf(libc::_SC_PAGESIZE)) };
    u64::try_from(pages).ok()?.checked_mul(u64::try_from(size).ok()?)
}

/// The memory limit of this process's control group, which Node also reads; "max" means none.
#[cfg(target_os = "linux")]
fn memory_limit() -> Option<u64> {
    let own = fs::read_to_string("/proc/self/cgroup").ok()?;
    let group = own.lines().find_map(|line| line.strip_prefix("0::"))?;
    let dir = Path::new("/sys/fs/cgroup").join(group.trim_start_matches('/'));
    ["memory.max", "memory.high"]
        .iter()
        .filter_map(|name| fs::read_to_string(dir.join(name)).ok()?.trim().parse::<u64>().ok())
        .min()
}

#[cfg(not(target_os = "linux"))]
fn memory_limit() -> Option<u64> {
    None
}

#[cfg(windows)]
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

/// An open shows the scan saved last time at once, while lay reads the code again behind it (`--watch`): the page
/// says "updating" until that is done and then follows the files. A folder with no usable saved scan, or one made
/// with other settings, is scanned first, as lay always does. `rescan` (Project > Scan again) reads everything first.
fn start(app: &AppHandle, project: Project, rescan: bool) -> Result<(), String> {
    app.state::<Shared>().lock().error = None; // whatever goes wrong below replaces the last message
    // Full paths only: node runs in another folder than this app, and a bare "-x" would read as an option.
    let folder = PathBuf::from(&project.folder);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(format!("That folder does not exist: {}", project.folder));
    }
    if let Some(config) = &project.config {
        if !Path::new(config).is_absolute() || !Path::new(config).is_file() {
            return Err(format!("That settings file does not exist: {config}"));
        }
    }
    let node = find_node(&folder).ok_or("Node.js was not found. Install Node 22.12 or newer, then open lay again.")?;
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
    let node_options = std::env::var("NODE_OPTIONS").unwrap_or_default();
    if let Some(mb) = heap_mb(total_memory(), memory_limit(), &node_options) {
        command.arg(format!("--max-old-space-size={mb}")).env("LAY_NO_RESPAWN", "1");
    }
    // No --port: lay takes its usual 4777 (or the next free one), which is where live traffic reporters send.
    command.arg(&cli).arg("serve").arg(&folder).arg("--watch");
    if rescan {
        command.arg("--rescan");
    }
    if let Some(config) = &project.config {
        command.arg("--config").arg(config);
    }
    command
        .current_dir(&lay)
        // Node's input is a pipe that closes when this app ends, however it ends, and lay then stops.
        .env("LAY_EXIT_WITH_PARENT", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    // A group of its own, so that a stop reaches whatever node started.
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command.spawn().map_err(|e| format!("Node could not be started: {e}"))?;
    #[cfg(windows)]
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
    inner.server = Some(Server {
        #[cfg(windows)]
        _job: job,
        child,
    });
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

/// lay is ready. The window moves from the start page to lay's page once the server answers: lay can stay busy for a
/// long while after it listens, and the start page (which says "opening") is a better place to wait than a page
/// that does not load. Not before: a window sent to a server that is busy or has been stopped meanwhile ends on
/// the browser's own "refused to connect" page.
fn show(app: &AppHandle, shared: &Shared, generation: u64, url: Url) {
    let Some(port) = url.port() else { return };
    {
        let mut inner = shared.lock();
        if inner.generation != generation {
            return;
        }
        inner.opening = true;
    }
    let (app, shared) = (app.clone(), shared.clone());
    thread::spawn(move || {
        let outcome = opening::wait_for_answer(port, OPEN_LIMIT, || shared.lock().generation == generation);
        let mut inner = shared.lock();
        if inner.generation != generation {
            return; // stopped, replaced or ended meanwhile: whoever did that looks after the window
        }
        if outcome != opening::Wait::Answered {
            stop(&mut inner);
            inner.error = Some(NOT_ANSWERING.to_string());
            return;
        }
        inner.opening = false;
        inner.port = Some(port);
        drop(inner);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.navigate(url);
        }
    });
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
#[cfg(windows)]
fn same_folder(a: &str, b: &str) -> bool {
    a.replace('/', "\\").eq_ignore_ascii_case(&b.replace('/', "\\"))
}

/// Elsewhere two names that differ in any letter may be two folders.
#[cfg(unix)]
fn same_folder(a: &str, b: &str) -> bool {
    a == b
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
        "tauri" | "about" => true,
        "vscode" => editor_link(url),
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost") => true,
            Some("127.0.0.1") => url.scheme() == "http" && port.is_some() && url.port() == port,
            _ => false,
        },
        _ => false,
    }
}

/// A link that opens a file in the editor. No other vscode: link is passed on: one could drive an extension.
fn editor_link(url: &Url) -> bool {
    url.scheme() == "vscode" && url.host_str() == Some("file")
}

/// The page of the server this app started, for a browser: `lay.localhost` is a name that browsers on this
/// computer resolve to this computer by themselves, so nothing has to be installed or changed for it.
fn browser_url(port: u16) -> String {
    format!("http://lay.localhost:{port}/")
}

/// Hands a link to the system's own opener (the default browser, or the editor for a vscode: link). Only
/// text this app built is passed here, never a page's own link. Started from "/" so that a relative PATH entry
/// cannot name a program in a project.
#[cfg(unix)]
fn open_with_system(target: &str) {
    let opener = if cfg!(target_os = "macos") { "/usr/bin/open" } else { "xdg-open" };
    let started = Command::new(opener)
        .arg(target)
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    if let Ok(mut child) = started {
        thread::spawn(move || child.wait()); // reap it
    }
}

/// On Windows rundll32 is started by its full path, from the system folder, so that nothing in PATH or in a
/// project can stand in for it.
#[cfg(windows)]
fn open_with_system(target: &str) {
    let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32");
    let started = Command::new(system.join("rundll32.exe"))
        .arg("url.dll,FileProtocolHandler")
        .arg(target)
        .current_dir(&system)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    if let Ok(mut child) = started {
        thread::spawn(move || child.wait()); // reap it
    }
}

/// WebView2 hands a vscode: link to Windows by itself.
#[cfg(windows)]
fn opened_outside(_url: &Url) -> bool {
    false
}

/// WKWebView and WebKitGTK do not hand a vscode: link to the system, so it is done here. True: the link is
/// dealt with and the window stays where it is.
#[cfg(unix)]
fn opened_outside(url: &Url) -> bool {
    if url.scheme() != "vscode" {
        return false;
    }
    if editor_link(url) {
        open_with_system(url.as_str());
    }
    true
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
                if let Err(e) = start(app, project, true) {
                    let mut inner = shared.lock();
                    stop(&mut inner); // the old map is no longer on screen
                    inner.error = Some(e);
                }
            }
        }
        "browser" => {
            // Nothing is served while the start page shows: there is no page to open.
            let port = shared.lock().port;
            if let Some(port) = port {
                open_with_system(&browser_url(port));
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
        .manage(screen::Looked::default())
        .invoke_handler(tauri::generate_handler![
            status, recent, pick_folder, pick_config, open, cancel,
            screen::projects, screen::forget, screen::packs, screen::kit_preview, screen::kit_import, screen::kit_show, screen::kit_trust,
            screen::kit_untrust, screen::kit_remove, screen::kit_export, screen::kit_library, screen::kit_add, screen::ai_setup, screen::save_skill
        ])
        .setup(|app| {
            let handle = app.handle();
            let open_item = MenuItem::with_id(handle, "open", "Open another project", true, None::<&str>)?;
            let rescan_item = MenuItem::with_id(handle, "rescan", "Scan again", true, None::<&str>)?;
            let browser_item = MenuItem::with_id(handle, "browser", "Open in browser", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(handle, "quit", "Quit", true, None::<&str>)?;
            let project_menu = Submenu::with_items(handle, "Project", true, &[&open_item, &rescan_item, &browser_item, &quit_item])?;
            // macOS needs its app and Edit menus, or Cmd+Q, Cmd+C and Cmd+V do nothing.
            #[cfg(target_os = "macos")]
            let menu = {
                let menu = Menu::default(handle)?;
                menu.insert(&project_menu, 1)?;
                menu
            };
            #[cfg(not(target_os = "macos"))]
            let menu = Menu::with_items(handle, &[&project_menu])?;
            app.set_menu(menu)?;
            app.on_menu_event(|app, event| menu_event(app, event.id().as_ref()));

            let navigation = app.state::<Shared>().inner().clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("lay")
                .inner_size(1400.0, 900.0)
                .on_navigation(move |url| !opened_outside(url) && allowed(url, navigation.lock().port))
                .build()?;

            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                        screen::dropped(&handle, paths);
                    }
                });
            }

            if let Some(project) = project_from_args(std::env::args().skip(1)) {
                if let Err(e) = start(app.handle(), project, false) {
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
        assert!(!go("vscode://publisher.extension/run", Some(5000)));
        let editor = |u: &str| editor_link(&Url::parse(u).unwrap());
        assert!(editor("vscode://file/C:/a.ts:1"));
        assert!(editor("vscode://file/home/a/b.ts:1:2"));
        assert!(!editor("vscode://publisher.extension/run"));
        assert!(!editor("https://file/a.ts"));
    }

    #[test]
    fn the_browser_address_names_this_computer_and_this_apps_port() {
        assert_eq!(browser_url(4777), "http://lay.localhost:4777/");
        let url = Url::parse(&browser_url(53124)).unwrap();
        assert_eq!((url.scheme(), url.host_str(), url.port()), ("http", Some("lay.localhost"), Some(53124)));
    }

    #[test]
    fn a_project_cannot_supply_node() {
        let base = std::env::temp_dir().join(format!("lay-desktop-test-{}", std::process::id()));
        let project = base.join("project");
        let node_in = |dir: &Path| {
            fs::create_dir_all(dir).unwrap();
            let node = dir.join(NODE);
            fs::write(&node, b"not node").unwrap();
            #[cfg(unix)]
            fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
            node
        };
        let (own, other) = (node_in(&project), node_in(&base.join("tools")));
        std::env::set_var("LAY_NODE", &own);
        let refused = find_node(&project);
        std::env::set_var("LAY_NODE", &other);
        let chosen = find_node(&project);
        std::env::remove_var("LAY_NODE");
        #[cfg(unix)]
        {
            fs::set_permissions(&other, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!runnable(&other)); // a file that cannot be run is not node
        }
        fs::remove_dir_all(&base).unwrap();
        assert!(refused.map(|p| !p.starts_with(&project)).unwrap_or(true));
        assert_eq!(chosen, Some(other));
    }

    #[test]
    fn looks_where_node_installers_put_it() {
        let home = std::env::temp_dir().join(format!("lay-desktop-home-{}", std::process::id()));
        let nvm = home.join(".nvm").join("versions").join("node");
        for version in ["v9.11.2", "v22.12.0", "v24.1.0", "not-a-version"] {
            fs::create_dir_all(nvm.join(version)).unwrap();
        }
        let dirs = installer_dirs(Some(home.clone()), None, None);
        let found: Vec<PathBuf> = dirs.iter().filter(|dir| dir.starts_with(&nvm)).cloned().collect();
        fs::remove_dir_all(&home).unwrap();
        assert_eq!(found, ["v24.1.0", "v22.12.0", "v9.11.2"].map(|v| nvm.join(v).join("bin")));
        assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")) && dirs.contains(&home.join(".volta").join("bin")));
    }

    #[test]
    fn gives_node_the_heap_lay_would() {
        const GB: u64 = 1 << 30;
        assert_eq!(heap_mb(Some(16 * GB), None, ""), Some(9830));
        assert_eq!(heap_mb(Some(64 * GB), None, ""), Some(MAX_HEAP_MB));
        assert_eq!(heap_mb(Some(64 * GB), Some(8 * GB), ""), Some(4915));
        assert_eq!(heap_mb(Some(16 * GB), Some(0), ""), Some(9830));
        assert_eq!(heap_mb(Some(16 * GB), None, "--max_old_space_size=3000"), None);
        assert_eq!(heap_mb(None, None, ""), None);
        assert!(total_memory().is_some_and(|bytes| bytes > GB / 2));
    }

    #[test]
    fn reads_shortcut_arguments() {
        let (folder, config) = if cfg!(windows) { ("C:\\a", "C:\\b.json") } else { ("/a", "/b.json") };
        let args = ["--folder", folder, "--config", config].map(String::from);
        assert_eq!(project_from_args(args.into_iter()), Some(Project { folder: folder.into(), config: Some(config.into()) }));
        assert_eq!(project_from_args(std::iter::empty()), None);
        let relative = project_from_args(["--folder", "sub"].map(String::from).into_iter()).unwrap();
        assert!(Path::new(&relative.folder).is_absolute() && relative.folder.ends_with("sub"));
    }

    #[test]
    fn one_folder_is_listed_once() {
        #[cfg(windows)]
        {
            assert!(same_folder("C:/Dev/App", "c:\\dev\\app"));
            assert!(!same_folder("C:\\Dev\\App", "C:\\Dev\\App2"));
        }
        #[cfg(unix)]
        {
            assert!(same_folder("/home/a/App", "/home/a/App"));
            assert!(!same_folder("/home/a/App", "/home/a/app"));
        }
    }

    #[test]
    fn the_start_page_is_told_what_lay_is_doing() {
        assert_eq!(state_name(false, false, false), "idle");
        assert_eq!(state_name(true, false, false), "scanning");
        // lay is ready but its page is not shown yet: the start page stays, with its loader
        assert_eq!(state_name(true, true, false), "opening");
        // lay's own page is on screen
        assert_eq!(state_name(true, false, true), "idle");
        // nothing running, nothing to wait for
        assert_eq!(state_name(false, true, false), "idle");
    }

    #[test]
    fn running_out_of_memory_is_said_plainly() {
        assert!(stopped_message(true, "7: 00007FF6 node::OnFatalError").starts_with("lay ran out of memory"));
        assert_eq!(stopped_message(false, "lay: not a directory"), "lay stopped.\nlay: not a directory");
        assert_eq!(stopped_message(false, ""), "lay stopped unexpectedly.");
    }
}
