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
use std::collections::{BTreeMap, VecDeque};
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
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, DragDropEvent, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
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
/// The guides that the page links to: GUIDE in ui/src/commands.ts, PACK_GUIDE in
/// ui/src/util.ts, and the one in ui/src/live/LiveFeed.tsx.
const GUIDES: [&str; 3] = [
    "https://github.com/ShadowsKeep/lay#readme",
    "https://github.com/ShadowsKeep/lay/blob/main/docs/PACKS.md",
    "https://github.com/ShadowsKeep/lay/blob/main/docs/LIVE.md",
];
/// Where a known problem of a package is described, as src/security/records.ts writes it: the number of the
/// problem comes after it, and after the last one the name of a PHP package.
const RECORDS: [&str; 4] = [
    "https://github.com/advisories/",
    "https://osv.dev/vulnerability/",
    "https://packagist.org/security-advisories/",
    "https://packagist.org/packages/",
];
/// What a page may ask of the window, by going to `lay:<action>`: DESKTOP_ACTIONS in ui/src/desktop.ts.
const ACTIONS: [&str; 9] = ["open", "open-with", "recent", "rescan", "browser", "close-folder", "minimize", "maximize", "exit"];
/// What the page saves that is kept for the next start and for the app's other page: KEPT in ui/src/desktop.ts.
const KEPT: [&str; 3] = ["lay.settings", "lay.sizes", "lay.commands"];
/// The most of it that is taken.
const KEPT_MAX: usize = 32 * 1024;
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
    /// The folders as the page was last told them: it asks for one by its number.
    recent: Vec<Project>,
    maximized: bool,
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

/// Both wait for an answer: not for the main thread.
fn choose_folder(app: &AppHandle) -> Option<String> {
    let picked = file_dialog(app).set_title("Choose a project folder").blocking_pick_folder()?;
    picked.into_path().ok().map(|p| plain(&p))
}

fn choose_config(app: &AppHandle) -> Option<String> {
    let picked = file_dialog(app)
        .set_title("Choose a lay settings file")
        .add_filter("lay settings (.json)", &["json"])
        .blocking_pick_file()?;
    picked.into_path().ok().map(|p| plain(&p))
}

#[tauri::command]
async fn pick_config(app: AppHandle) -> Option<String> {
    choose_config(&app)
}

#[tauri::command]
fn open(app: AppHandle, project: Project) {
    switch_to(&app, project, false);
}

#[tauri::command]
fn cancel(app: AppHandle, shared: tauri::State<'_, Shared>) {
    stop(&mut shared.lock());
    go_to_start_page(&app);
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
        // So many files open at once (manyAtOnce in src/analyze/ahead.ts); only the environment can say it.
        .env("UV_THREADPOOL_SIZE", std::env::var("UV_THREADPOOL_SIZE").ok().filter(|n| !n.is_empty()).unwrap_or_else(|| "16".into()))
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
        let folder = inner.project.as_ref().map(|p| p.folder.clone());
        drop(inner);
        if let Some(window) = app.get_webview_window("main") {
            let name = folder.as_deref().and_then(|f| Path::new(f).file_name()).map(|n| n.to_string_lossy().into_owned());
            let _ = window.set_title(&name.map_or("lay".to_string(), |n| format!("{n} - lay")));
            go_to(&window, page_address(&app, url));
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

/// A folder that is opened by itself: with the settings file it was opened with before, if that is still there.
fn as_before(recent: &[Project], folder: String) -> Project {
    let config = recent.iter().find(|p| same_folder(&p.folder, &folder)).and_then(|p| p.config.clone());
    Project { folder, config: config.filter(|file| Path::new(file).is_file()) }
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
    tell(app);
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

/// A link of the page that opens in the browser: a guide of lay, or the page about a known problem, whose address
/// is put together here again. No other is passed on: the page shows text from scanned code and from the services.
fn outside_link(url: &Url) -> Option<String> {
    let url = url.as_str();
    if GUIDES.contains(&url) {
        return Some(url.into());
    }
    let plain_name = |part: &str| {
        part.len() <= 128
            && part.starts_with(|c: char| c.is_ascii_alphanumeric())
            && part.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
    };
    RECORDS.into_iter().find_map(|page| {
        let parts: Vec<&str> = url.strip_prefix(page)?.split('/').collect();
        let wanted = if page == RECORDS[3] { 2 } else { 1 };
        (parts.len() == wanted && parts.iter().all(|part| plain_name(part))).then(|| format!("{page}{}", parts.join("/")))
    })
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

/// `lay:recent/2`: what a page asks for, if it is on the list.
fn page_asks(url: &Url) -> Option<(&'static str, Option<usize>)> {
    if url.scheme() != "lay" || !url.cannot_be_a_base() || url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    let (name, at) = match url.path().split_once('/') {
        Some((name, at)) => (name, Some(at.parse().ok()?)),
        None => (url.path(), None),
    };
    let action = ACTIONS.into_iter().find(|a| *a == name)?;
    (at.is_some() == (action == "recent")).then_some((action, at))
}

/// `lay:keep?<JSON>`: what the page saved, as text by its name. Only the names in KEPT are taken.
fn page_keeps(url: &Url) -> Option<String> {
    if url.scheme() != "lay" || url.path() != "keep" || url.fragment().is_some() {
        return None;
    }
    let (text, _) = url.query_pairs().next()?;
    if text.len() > KEPT_MAX {
        return None;
    }
    let mut all: BTreeMap<String, String> = serde_json::from_str(&text).ok()?;
    all.retain(|name, _| KEPT.contains(&name.as_str()));
    serde_json::to_string(&all).ok()
}

fn kept_file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("page.json"))
}

fn save_kept(app: &AppHandle, text: &str) {
    if let Some(file) = kept_file(app) {
        if let Some(dir) = file.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(file, text);
    }
}

/// The address of a page with what was kept, which public/theme.js in ui/ takes over before anything is drawn. The start
/// page and lay's page have different addresses, and so a storage each.
fn with_kept(mut url: Url, kept: Option<String>) -> Url {
    if let Some(kept) = kept.filter(|text| text.len() <= KEPT_MAX) {
        url.query_pairs_mut().append_pair("kept", &kept);
    }
    url
}

fn page_address(app: &AppHandle, url: Url) -> Url {
    with_kept(url, kept_file(app).and_then(|file| fs::read_to_string(file).ok()))
}

/// What the page knows of the window: `Desktop` in ui/src/desktop.ts. `bare`: the page draws the title row.
fn told(recent: &[Project], maximized: bool) -> String {
    let folders: Vec<&str> = recent.iter().map(|p| p.folder.as_str()).collect();
    let desktop = serde_json::json!({ "bare": cfg!(windows), "maximized": maximized, "recent": folders });
    format!("window.layDesktop={desktop};window.dispatchEvent(new Event('lay-desktop'));")
}

fn tell(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let recent = read_recent(app);
    let maximized = window.is_maximized().unwrap_or(false);
    let script = told(&recent, maximized);
    {
        let shared = app.state::<Shared>();
        let mut inner = shared.lock();
        inner.recent = recent;
        inner.maximized = maximized;
    }
    let _ = window.eval(script);
}

/// Shows a page in place of the one there. The back button of a mouse must not lead from a project to the start page,
/// where nothing says that the project is still open, so the old page does not stay in the window's history.
fn go_to(window: &WebviewWindow, url: Url) {
    if window.eval(in_place(&url)).is_err() {
        let _ = window.navigate(url);
    }
}

fn in_place(url: &Url) -> String {
    format!("location.replace({})", serde_json::json!(url.as_str()))
}

/// The start page that is showing already stays as it is.
fn go_to_start_page(app: &AppHandle) {
    if let (Ok(url), Some(window)) = (Url::parse(START_PAGE), app.get_webview_window("main")) {
        let _ = window.set_title("lay");
        if !window.url().is_ok_and(|now| now.scheme() == url.scheme() && now.host_str() == url.host_str()) {
            go_to(&window, page_address(app, url));
        }
    }
}

/// Another project in place of the one that shows. The start page says how far it is.
fn switch_to(app: &AppHandle, project: Project, rescan: bool) {
    go_to_start_page(app);
    start_or_say(app, project, rescan);
}

/// What goes wrong is in the next `status`.
fn start_or_say(app: &AppHandle, project: Project, rescan: bool) {
    let name = Path::new(&project.folder).file_name().map(|n| n.to_string_lossy().into_owned());
    if let (Some(name), Some(window)) = (name, app.get_webview_window("main")) {
        let _ = window.set_title(&format!("{name} - lay"));
    }
    if let Err(e) = start(app, project.clone(), rescan) {
        let shared = app.state::<Shared>();
        let mut inner = shared.lock();
        stop(&mut inner); // the old map is no longer on screen
        inner.project = Some(project);
        inner.error = Some(e);
    }
}

/// From the page, or from the menu where the system has one. It can wait for an answer: not for the main thread.
fn act(app: &AppHandle, action: &str, at: Option<usize>) {
    let shared = app.state::<Shared>().inner().clone();
    let window = app.get_webview_window("main");
    match action {
        "open" => {
            if let Some(folder) = choose_folder(app) {
                switch_to(app, as_before(&read_recent(app), folder), false);
            }
        }
        "open-with" => {
            if let Some(folder) = choose_folder(app) {
                if let Some(config) = choose_config(app) {
                    switch_to(app, Project { folder, config: Some(config) }, false);
                }
            }
        }
        "recent" => {
            let project = at.and_then(|at| shared.lock().recent.get(at).cloned());
            if let Some(project) = project {
                switch_to(app, project, false);
            }
        }
        "close-folder" => {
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
                switch_to(app, project, true);
            }
        }
        "browser" => {
            // Nothing is served while the start page shows: there is no page to open.
            let port = shared.lock().port;
            if let Some(port) = port {
                open_with_system(&browser_url(port));
            }
        }
        "minimize" => {
            let _ = window.map(|w| w.minimize());
        }
        "maximize" => {
            let _ = window.map(|w| if w.is_maximized().unwrap_or(false) { w.unmaximize() } else { w.maximize() });
        }
        "exit" => app.exit(0),
        _ => {}
    }
}

/// The menu bar of macOS and Linux. On Windows the page has the menus, in the one row at the top of the window.
#[cfg(not(windows))]
fn add_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, Submenu};
    let handle = app.handle();
    let open_item = MenuItem::with_id(handle, "close-folder", "Open another project", true, None::<&str>)?;
    let rescan_item = MenuItem::with_id(handle, "rescan", "Scan again", true, None::<&str>)?;
    let browser_item = MenuItem::with_id(handle, "browser", "Open in browser", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(handle, "exit", "Quit", true, None::<&str>)?;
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
    app.on_menu_event(|app, event| act(app, event.id().as_ref(), None));
    Ok(())
}

/// The web view of an app that was cut off keeps its folder in use: mostly for a moment, now and then for minutes.
/// `make` hears how often it was tried before.
fn with_patience<T, E>(patience: Duration, pause: Duration, make: impl Fn(u32) -> Result<T, E>) -> Result<T, E> {
    let began = Instant::now();
    let mut before = 0;
    loop {
        match make(before) {
            Err(_) if began.elapsed() < patience => thread::sleep(pause),
            done => return done,
        }
        before += 1;
    }
}

/// The spare folders of windows that have ended go away. One that is still in use cannot be renamed, and stays.
fn clear_spares(folder: &Path) {
    for path in std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()) {
        let gone = path.with_extension("gone");
        if path.file_name().is_some_and(|n| n.to_string_lossy().starts_with("spare-")) && std::fs::rename(&path, &gone).is_ok() {
            let _ = std::fs::remove_dir_all(gone);
        }
    }
}

/// Without a window there is no page to say it on.
fn give_up(reason: &str) -> ! {
    eprintln!("{reason}");
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        extern "system" {
            fn MessageBoxW(owner: *const std::ffi::c_void, text: *const u16, title: *const u16, kind: u32) -> i32;
        }
        let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (text, title) = (wide(reason), wide("lay"));
        const STOP_SIGN: u32 = 0x10;
        // SAFETY: both texts end with a zero and live until the call is over.
        unsafe {
            MessageBoxW(std::ptr::null(), text.as_ptr(), title.as_ptr(), STOP_SIGN);
        }
    }
    std::process::exit(1)
}

/// The window with the start page in it. `spare`: with a folder of its own for the web view, not the usual one.
fn window(app: &tauri::App, before: u32, spare: bool) -> tauri::Result<()> {
    let navigation = app.state::<Shared>().inner().clone();
    let asked = app.handle().clone();
    let first = page_address(app.handle(), Url::parse(START_PAGE).map_err(tauri::Error::InvalidUrl)?);
    let page = format!("index.html{}", first.query().map(|q| format!("?{q}")).unwrap_or_default());
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App(page.into()))
        .title("lay")
        .inner_size(1400.0, 900.0)
        .min_inner_size(400.0, 270.0)
        // a window that may fail again does not flash up
        .visible(before == 0)
        .initialization_script(told(&read_recent(app.handle()), false))
        .on_page_load(|window, page| {
            if page.event() == tauri::webview::PageLoadEvent::Finished {
                tell(window.app_handle());
            }
        })
        .on_navigation(move |url| {
            if let Some((action, at)) = page_asks(url) {
                let app = asked.clone();
                thread::spawn(move || act(&app, action, at));
            } else if let Some(kept) = page_keeps(url) {
                save_kept(&asked, &kept);
            }
            !opened_outside(url) && allowed(url, navigation.lock().port)
        })
        .on_new_window(|url, _| {
            if let Some(link) = outside_link(&url) {
                open_with_system(&link);
            }
            NewWindowResponse::Deny
        });
    // One row at the top, drawn by the page: it moves the window and has its buttons.
    #[cfg(windows)]
    let window = window.decorations(false).shadow(true);
    let window = if spare { window.data_directory(app.path().app_local_data_dir()?.join(format!("spare-{}", std::process::id()))) } else { window };
    let window = window.build()?;
    if before > 0 {
        window.show()?;
        window.set_focus()?;
    }
    Ok(())
}

fn main() {
    let shared = Shared::default();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(shared.clone())
        .manage(screen::Looked::default())
        .invoke_handler(tauri::generate_handler![
            status, recent, pick_config, open, cancel,
            screen::projects, screen::forget, screen::packs, screen::kit_preview, screen::kit_import, screen::kit_show, screen::kit_trust,
            screen::kit_untrust, screen::kit_remove, screen::kit_export, screen::kit_library, screen::kit_add, screen::ai_setup, screen::save_skill
        ])
        .setup(|app| {
            #[cfg(not(windows))]
            add_menu(app)?;

            with_patience(Duration::from_secs(2), Duration::from_millis(250), |before| window(app, before, false))
                .or_else(|_| window(app, 1, true))
                .unwrap_or_else(|e| give_up(&format!("The window could not be opened.\n\n{e}")));
            if let Ok(folder) = app.path().app_local_data_dir() {
                thread::spawn(move || clear_spares(&folder));
            }

            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                        screen::dropped(&handle, paths);
                    }
                    #[cfg(windows)]
                    if let WindowEvent::Resized(_) = event {
                        let now = handle.get_webview_window("main").and_then(|w| w.is_maximized().ok()).unwrap_or(false);
                        let before = handle.state::<Shared>().lock().maximized;
                        if now != before {
                            tell(&handle);
                        }
                    }
                });
            }

            if let Some(project) = project_from_args(std::env::args().skip(1)) {
                start_or_say(app.handle(), project, false);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|e| give_up(&format!("lay could not start.\n\n{e}")))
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
    fn a_window_that_is_in_use_is_tried_again() {
        let tries = std::cell::Cell::new(0);
        let made = with_patience(Duration::from_secs(5), Duration::ZERO, |before| {
            tries.set(tries.get() + 1);
            if before < 3 { Err("in use") } else { Ok(before) }
        });
        assert_eq!((made, tries.get()), (Ok(3), 4));
        let never: Result<(), _> = with_patience(Duration::ZERO, Duration::ZERO, |_| Err("in use"));
        assert_eq!(never, Err("in use"));
    }

    #[test]
    fn only_spare_folders_are_cleared_away() {
        let folder = std::env::temp_dir().join(format!("lay-spares-{}", std::process::id()));
        for name in ["spare-1", "spare-22.gone", "EBWebView"] {
            std::fs::create_dir_all(folder.join(name).join("inside")).unwrap();
        }
        clear_spares(&folder);
        let left: Vec<_> = std::fs::read_dir(&folder).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(left, ["EBWebView"]);
        std::fs::remove_dir_all(&folder).unwrap();
        clear_spares(&folder);
    }

    #[test]
    fn a_page_takes_the_place_of_the_one_before() {
        let url = Url::parse("http://127.0.0.1:4777/?kept=\"a'b\"").unwrap();
        assert_eq!(in_place(&url), "location.replace(\"http://127.0.0.1:4777/?kept=%22a%27b%22\")");
    }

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
    fn only_guides_and_known_problems_open_in_the_browser() {
        let outside = |u: &str| outside_link(&Url::parse(u).unwrap());
        for yes in GUIDES.into_iter().chain([
            "https://github.com/advisories/GHSA-abcd-1234-wxyz",
            "https://osv.dev/vulnerability/MAL-2026-1",
            "https://osv.dev/vulnerability/DRUPAL-CONTRIB-2026-001",
            "https://packagist.org/security-advisories/PKSA-1234-abcd-5678",
            "https://packagist.org/packages/acme/some.thing_else-2",
        ]) {
            assert_eq!(outside(yes).as_deref(), Some(yes));
        }
        let long = format!("https://osv.dev/vulnerability/{}", "a".repeat(300));
        for no in [
            "https://github.com/ShadowsKeep/lay/issues",
            "https://github.com/advisories/",
            "https://github.com/advisories/GHSA-a/b",
            "https://github.com/advisories/GHSA-a?to=https://example.com",
            "https://github.com/advisories/GHSA-a#x",
            "https://github.com/advisories/../login/oauth",
            "https://github.com/advisories/%2e%2e%2flogin",
            "https://github.com/advisories/-rf",
            "http://github.com/advisories/GHSA-a",
            "https://github.com:8443/advisories/GHSA-a",
            "https://somebody@github.com/advisories/GHSA-a",
            "https://github.com.example.com/advisories/GHSA-a",
            "https://packagist.org/packages/acme",
            "https://packagist.org/packages/acme/a/b",
            "https://packagist.org/packages/acme/%20",
            "https://example.com/",
            "vscode://publisher.extension/run",
            &long,
        ] {
            assert_eq!(outside(no), None, "{no}");
        }
    }

    #[test]
    fn a_page_can_only_ask_for_what_is_on_the_list() {
        let ask = |address: &str| page_asks(&Url::parse(address).unwrap());
        assert_eq!(ask("lay:open"), Some(("open", None)));
        assert_eq!(ask("lay:recent/2"), Some(("recent", Some(2))));
        for no in ["lay:recent", "lay:open/1", "lay:recent/-1", "lay:recent/x", "lay:delete", "lay:", "lay://open", "lay:open?x", "http://lay/open", "vscode:open"] {
            assert_eq!(ask(no), None, "{no}");
        }
    }

    #[test]
    fn a_page_can_only_keep_what_is_on_the_list() {
        let keep = |address: &str| page_keeps(&Url::parse(address).unwrap());
        // written by keepAddress: test/desktop-links.test.ts
        let from_page = "lay:keep?%7B%22lay.settings%22%3A%22%7B%5C%22a%5C%22%3A%5C%22b%20%26%20c%2Bd%20%C3%A9%5C%22%7D%22%7D";
        assert_eq!(keep(from_page).unwrap(), r#"{"lay.settings":"{\"a\":\"b & c+d é\"}"}"#);
        assert_eq!(keep("lay:keep?%7B%22other%22%3A%22x%22%7D").unwrap(), "{}");
        for no in ["lay:keep", "lay:keep?x", "lay:keep?%7B%22lay.sizes%22%3A1%7D", "lay:open?%7B%7D", "http://lay/keep?%7B%7D"] {
            assert_eq!(keep(no), None, "{no}");
        }
        assert_eq!(keep(&format!("lay:keep?%7B%22lay.sizes%22%3A%22{}%22%7D", "x".repeat(KEPT_MAX))), None);
    }

    #[test]
    fn a_page_gets_what_was_kept_with_its_address() {
        let page = Url::parse("http://127.0.0.1:4777/").unwrap();
        assert_eq!(with_kept(page.clone(), None).as_str(), "http://127.0.0.1:4777/");
        let kept = r#"{"lay.settings":"b & c+d"}"#;
        let url = with_kept(page, Some(kept.to_string()));
        assert_eq!(url.query_pairs().next().unwrap().1, kept);
        assert!(allowed(&url, Some(4777)));
    }

    #[test]
    fn a_folder_opens_with_the_settings_it_had() {
        let file = std::env::current_exe().unwrap().to_string_lossy().into_owned();
        let before = [Project { folder: "/a".into(), config: Some(file.clone()) }, Project { folder: "/b".into(), config: Some("/gone.json".into()) }];
        assert_eq!(as_before(&before, "/a".into()).config, Some(file));
        assert_eq!(as_before(&before, "/b".into()).config, None);
        assert_eq!(as_before(&before, "/c".into()).config, None);
    }

    #[test]
    fn the_page_is_told_folders_as_text() {
        let project = |folder: &str| Project { folder: folder.into(), config: None };
        let script = told(&[project("C:\\a\"b"), project("C:\\c")], true);
        let told = format!(r#"window.layDesktop={{"bare":{},"maximized":true,"recent":["C:\\a\"b","C:\\c"]}};"#, cfg!(windows));
        assert!(script.starts_with(&told), "{script}");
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
