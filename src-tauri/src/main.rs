//! Tauri boundary: a native picker, startup root, or current Mac Home. No frontend path.
#![forbid(unsafe_code)]

use disk_atlas_scanner::{
    history::{History, Source}, mounts::{Mount, Mounts, UNAVAILABLE}, scan, scan_device, scan_home as scan_current_home,
    Completion, Snapshot, DEFAULT_INDEX_LIMIT,
};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone)]
enum SelectedRoot {
    Folder(PathBuf),
    Mount(Mount),
    Device,
    Home,
}

impl SelectedRoot {
    fn folder_path(&self) -> Option<&Path> {
        match self { Self::Folder(path) => Some(path), Self::Mount(m) => Some(m.path()), _ => None }
    }

    fn source(&self) -> Source {
        match self {
            Self::Folder(_) => Source::Folder,
            Self::Mount(_) => Source::Mount,
            Self::Device => Source::Device,
            Self::Home => Source::Home,
        }
    }

    fn run(
        self, save_mount: bool, progress: &AtomicUsize, cancel: &AtomicBool,
    ) -> Result<(Self, Snapshot), String> {
        let snapshot = match &self {
            Self::Device => scan_device(progress, cancel)
                .map_err(|e| format!("Could not scan the startup disk: {e}"))?,
            Self::Home => scan_current_home(progress, cancel)
                .map_err(|e| format!("Could not scan Home: {e}"))?,
            Self::Folder(path) if save_mount => {
                let (mount, snapshot) = Mount::choose(path, progress, cancel)?;
                return Ok((Self::Mount(mount), snapshot));
            }
            Self::Folder(path) => scan(path, DEFAULT_INDEX_LIMIT, progress, cancel)
                .map_err(|e| format!("Could not scan the selected folder: {e}"))?,
            Self::Mount(mount) => mount.scan(progress, cancel)?,
        };
        Ok((self, snapshot))
    }
}

#[derive(Default)]
struct ScanInner {
    job: Job,
    last_root: Option<SelectedRoot>,
    mounts: Option<Mounts>,
    history: Option<History>,
    from_history: bool,
}

#[derive(Default)]
enum Job {
    #[default]
    Idle,
    Choosing,
    Running { progress: Arc<AtomicUsize>, cancel: Arc<AtomicBool> },
    Saving,
    ForgettingMount,
    Ready { snapshot: Snapshot, saved: bool },
    Stopped(Completion),
    PickerClosed,
    Error(String),
}

impl Job {
    fn active(&self) -> bool {
        matches!(self, Self::Choosing | Self::Running { .. } | Self::Saving | Self::ForgettingMount)
    }
}

#[derive(Default)]
struct JobManager(Arc<Mutex<ScanInner>>);

#[derive(Serialize)]
struct MountView { id: usize, label: String }

#[derive(Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
enum Status {
    Idle,
    Choosing,
    Running { visited: usize, cancelling: bool },
    Saving,
    Ready { snapshot: Snapshot, saved: bool },
    Stopped { completion: Completion },
    PickerClosed,
    Error { message: String },
}

fn launch(
    mgr: &Arc<Mutex<ScanInner>>, root: SelectedRoot, save_mount: bool, from_picker: bool,
) -> Result<(), String> {
    let progress = Arc::new(AtomicUsize::new(0));
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut state = mgr.lock().map_err(|_| "Scan state unavailable")?;
        if matches!(state.job, Job::Running { .. } | Job::Saving | Job::ForgettingMount)
            || (matches!(state.job, Job::Choosing) != from_picker)
        {
            return Err("Another scan or folder picker is already active.".into());
        }
        state.job = Job::Running { progress: progress.clone(), cancel: cancel.clone() };
    }
    let manager = mgr.clone();
    let spawned = std::thread::Builder::new().name("atlas-scan".into()).spawn(move || {
        let result = root.run(save_mount, &progress, &cancel);
        let Ok(mut state) = manager.lock() else { return };
        let (latest, snapshot) = match result {
            Ok(result) => result,
            Err(error) => {
                state.job = Job::Error(error);
                return;
            }
        };
        if cancel.load(Relaxed) || snapshot.completion == Completion::Cancelled {
            state.job = Job::Stopped(Completion::Cancelled);
            return;
        }
        if snapshot.completion == Completion::SafetyLimit {
            state.job = Job::Stopped(Completion::SafetyLimit);
            return;
        }
        if let SelectedRoot::Mount(mount) = &latest {
            if save_mount {
                let saved = state.mounts.as_mut().ok_or(UNAVAILABLE)
                    .and_then(|book| book.remember(mount.clone()));
                if let Err(reason) = saved {
                    state.job = Job::Error(reason.into());
                    return;
                }
            }
        }
        let history = state.history.clone();
        state.job = Job::Saving;
        drop(state);
        // The scan is done. Serialize on this worker without blocking the webview
        // or permitting another scan to begin before the atomic write finishes.
        let saved = history.is_some_and(|h| h.save(latest.source(), &snapshot).unwrap_or(false));
        if let Ok(mut state) = manager.lock() {
            state.last_root = Some(latest);
            state.from_history = false;
            state.job = Job::Ready { snapshot, saved };
        }
    });
    if let Err(error) = spawned {
        let message = format!("Could not start scan: {error}");
        if let Ok(mut state) = mgr.lock() { state.job = Job::Error(message.clone()); }
        return Err(message);
    }
    Ok(())
}

#[tauri::command]
fn choose_scan_root(app: AppHandle, manager: State<'_, JobManager>, as_mount: bool) -> Result<(), String> {
    let mgr = manager.inner().0.clone();
    {
        let mut state = mgr.lock().map_err(|_| "Scan state unavailable")?;
        if state.job.active() {
            return Err("Another scan or folder picker is already active.".into());
        }
        if as_mount && state.mounts.is_none() {
            return Err(UNAVAILABLE.into());
        }
        state.job = Job::Choosing;
    }
    let title = if as_mount { "Choose a mounted share" } else { "Choose a folder to scan" };
    app.dialog().file().set_title(title).pick_folder(move |chosen| {
        match chosen {
            Some(folder) => match folder.into_path() {
                Ok(path) => {
                    let _ = launch(&mgr, SelectedRoot::Folder(path), as_mount, true);
                }
                Err(_) => {
                    if let Ok(mut s) = mgr.lock() {
                        s.job = Job::Error("Only mounted filesystem paths can be scanned.".into());
                    }
                }
            },
            None => { if let Ok(mut s) = mgr.lock() { s.job = Job::PickerClosed; } }
        }
    });
    Ok(())
}

#[tauri::command]
fn scan_this_device(manager: State<'_, JobManager>) -> Result<(), String> {
    launch(&manager.inner().0, SelectedRoot::Device, false, false)
}

#[tauri::command]
fn scan_home(manager: State<'_, JobManager>) -> Result<(), String> {
    if !cfg!(target_os = "macos") {
        return Err("The Home quick scan is available on macOS.".into());
    }
    launch(&manager.inner().0, SelectedRoot::Home, false, false)
}

#[tauri::command]
fn rescan_root(manager: State<'_, JobManager>) -> Result<(), String> {
    let mgr = &manager.inner().0;
    let root = mgr.lock().map_err(|_| "Scan state unavailable")?.last_root.clone()
        .ok_or("Choose a folder first.")?;
    launch(mgr, root, false, false)
}

#[tauri::command]
fn scan_mount(manager: State<'_, JobManager>, id: usize) -> Result<(), String> {
    let mgr = &manager.inner().0;
    let root = mgr.lock().map_err(|_| "Scan state unavailable")?
        .mounts.as_ref().ok_or(UNAVAILABLE)?.entries().iter()
        .find(|m| m.id == id).cloned().map(SelectedRoot::Mount)
        .ok_or("This mount is no longer saved. Add it with the native folder picker.")?;
    launch(mgr, root, false, false)
}

#[tauri::command]
fn list_mounts(manager: State<'_, JobManager>) -> Result<Vec<MountView>, String> {
    let state = manager.inner().0.lock().map_err(|_| "Scan state unavailable")?;
    Ok(state.mounts.as_ref().ok_or(UNAVAILABLE)?.entries().iter()
        .map(|m| MountView { id: m.id, label: m.label().to_owned() }).collect())
}

#[derive(Serialize)]
struct ForgetOutcome {
    rescan_cleared: bool,
    history_clear_failed: bool,
}

#[tauri::command]
async fn forget_mount(manager: State<'_, JobManager>, id: usize) -> Result<ForgetOutcome, String> {
    let mgr = manager.inner().0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (forgotten, cleared, prior_job, cleanup) = {
            let mut state = mgr.lock().map_err(|_| "Scan state unavailable")?;
            if state.job.active() {
                return Err("Wait for the active scan or mount update before forgetting a mount.");
            }
            // Reserve the exact cache file without decoding it. Busy cache
            // storage is a separate outcome and doesn't block forgetting.
            let cleanup = state.history.as_ref().map_or(Ok(None), History::prepare_mount_cleanup);
            let forgotten = state.mounts.as_mut().ok_or(UNAVAILABLE)?.forget(id)?;
            let cleared = state.last_root.as_ref().and_then(SelectedRoot::folder_path) == Some(forgotten.path());
            if cleared { state.last_root = None; }
            let prior_job = std::mem::replace(&mut state.job, Job::ForgettingMount);
            (forgotten, cleared, prior_job, cleanup)
        };
        // Decoding the bounded cache may take a while. Keep the writer
        // reservation, but release the JobManager lock before parsing.
        let history_clear_failed = cleanup.and_then(|reservation| {
            reservation.map_or(Ok(()), |file| file.remove_if_for(forgotten.path()))
        }).is_err();
        if let Ok(mut state) = mgr.lock() {
            state.job = prior_job;
        }
        Ok(ForgetOutcome { rescan_cleared: cleared, history_clear_failed })
    }).await.map_err(|_| "Could not finish forgetting the mount.".to_owned())?.map_err(str::to_owned)
}

#[derive(Serialize)]
struct Restored {
    snapshot: Snapshot,
    requires_picker: bool,
}

const HISTORY_UNAVAILABLE: &str = "The previous scan could not be read. You can still start a new scan.";
const HISTORY_NOT_CLEARED: &str = "Could not clear the saved scan. Check Disk Atlas's local data permissions.";

#[tauri::command]
async fn restore_last_scan(manager: State<'_, JobManager>) -> Result<Option<Restored>, String> {
    let mgr = manager.inner().0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let history = mgr.lock().map_err(|_| HISTORY_UNAVAILABLE)?.history.clone();
        let Some(history) = history else { return Ok(None) };
        let Some(saved) = history.load().map_err(|_| HISTORY_UNAVAILABLE)? else { return Ok(None) };
        let mut state = mgr.lock().map_err(|_| HISTORY_UNAVAILABLE)?;
        if !matches!(state.job, Job::Idle) {
            return Ok(None);
        }
        let root = match saved.source {
            Source::Device => Some(SelectedRoot::Device),
            Source::Home if cfg!(target_os = "macos") => Some(SelectedRoot::Home),
            Source::Home => return Ok(None),
            // Treat the stored filename and path strictly as display data. A
            // one-time selection must go through the native picker again.
            Source::Folder => None,
            Source::Mount => {
                let mount = state.mounts.as_ref().and_then(|book| book.entries().iter()
                    .find(|m| m.path() == Path::new(&saved.snapshot.root)));
                let Some(mount) = mount else { return Ok(None) };
                Some(SelectedRoot::Mount(mount.clone()))
            }
        };
        state.last_root = root;
        state.from_history = true;
        Ok(Some(Restored { snapshot: saved.snapshot, requires_picker: saved.source == Source::Folder }))
    }).await.map_err(|_| HISTORY_UNAVAILABLE.to_owned())?.map_err(str::to_owned)
}

#[tauri::command]
fn clear_saved_scan(manager: State<'_, JobManager>) -> Result<(), String> {
    let mut state = manager.inner().0.lock().map_err(|_| HISTORY_NOT_CLEARED)?;
    if state.job.active() {
        return Err("Wait for the active scan before clearing saved data.".into());
    }
    state.history.as_ref().ok_or(HISTORY_NOT_CLEARED)?.clear().map_err(|_| HISTORY_NOT_CLEARED)?;
    if state.from_history {
        state.last_root = None;
        state.from_history = false;
    }
    Ok(())
}

#[tauri::command]
fn cancel_scan(manager: State<'_, JobManager>) -> Result<(), String> {
    let state = manager.inner().0.lock().map_err(|_| "Scan state unavailable")?;
    if let Job::Running { cancel, .. } = &state.job { cancel.store(true, Relaxed); }
    Ok(())
}

#[tauri::command]
fn scan_status(manager: State<'_, JobManager>) -> Result<Status, String> {
    let mut state = manager.inner().0.lock().map_err(|_| "Scan state unavailable")?;
    match &state.job {
        Job::Choosing => return Ok(Status::Choosing),
        Job::Saving => return Ok(Status::Saving),
        Job::ForgettingMount => return Ok(Status::Idle),
        Job::Running { progress, cancel } => return Ok(Status::Running {
            visited: progress.load(Relaxed), cancelling: cancel.load(Relaxed),
        }),
        _ => {}
    }
    Ok(match std::mem::take(&mut state.job) {
        Job::Ready { snapshot, saved } => Status::Ready { snapshot, saved },
        Job::Stopped(completion) => Status::Stopped { completion },
        Job::PickerClosed => Status::PickerClosed,
        Job::Error(message) => Status::Error { message },
        _ => Status::Idle,
    })
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // Opening a saved list only reads app config, never a share.
            let config = app.path().app_config_dir().ok();
            let mounts = config.as_deref().and_then(|dir| Mounts::open(dir).ok());
            let history = config.as_deref().and_then(History::new);
            let state = ScanInner { mounts, history, ..Default::default() };
            app.manage(JobManager(Arc::new(Mutex::new(state))));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            choose_scan_root, scan_this_device, scan_home, rescan_root, scan_mount, list_mounts, forget_mount,
            cancel_scan, scan_status, restore_last_scan, clear_saved_scan,
        ])
        .run(tauri::generate_context!())
        .expect("Disk Atlas could not open its desktop window");
}
