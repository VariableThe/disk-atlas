//! Tauri boundary: a native picker, startup root, or current Mac Home. No frontend path.
#![forbid(unsafe_code)]

use disk_atlas_scanner::{
    mounts::{Mount, Mounts, UNAVAILABLE}, scan, scan_device, scan_home as scan_current_home,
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
}

#[derive(Default)]
enum Job {
    #[default]
    Idle,
    Choosing,
    Running { progress: Arc<AtomicUsize>, cancel: Arc<AtomicBool> },
    Ready(Snapshot),
    PickerClosed,
    Error(String),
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
    Ready { snapshot: Snapshot },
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
        if matches!(state.job, Job::Running { .. })
            || (matches!(state.job, Job::Choosing) != from_picker)
        {
            return Err("Another scan or folder picker is already active.".into());
        }
        state.job = Job::Running { progress: progress.clone(), cancel: cancel.clone() };
    }
    let manager = mgr.clone();
    let spawned = std::thread::Builder::new().name("atlas-scan".into()).spawn(move || {
        let result = root.run(save_mount, &progress, &cancel);
        if let Ok(mut state) = manager.lock() {
            state.job = match result {
                Ok((latest, snapshot)) => {
                    if let SelectedRoot::Mount(mount) = &latest {
                        if save_mount && snapshot.completion != Completion::Cancelled {
                            let saved = state.mounts.as_mut().ok_or(UNAVAILABLE)
                                .and_then(|book| book.remember(mount.clone()));
                            if let Err(reason) = saved {
                                state.job = Job::Error(reason.into());
                                return;
                            }
                        }
                    }
                    state.last_root = Some(latest);
                    Job::Ready(snapshot)
                }
                Err(error) => Job::Error(error),
            };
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
        if matches!(state.job, Job::Choosing | Job::Running { .. }) {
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

#[tauri::command]
fn forget_mount(manager: State<'_, JobManager>, id: usize) -> Result<bool, String> {
    let mut state = manager.inner().0.lock().map_err(|_| "Scan state unavailable")?;
    if matches!(state.job, Job::Choosing | Job::Running { .. }) {
        return Err("Wait for the active scan before forgetting a mount.".into());
    }
    let forgotten = state.mounts.as_mut().ok_or(UNAVAILABLE)?.forget(id)?;
    let cleared = state.last_root.as_ref().and_then(SelectedRoot::folder_path) == Some(forgotten.path());
    if cleared { state.last_root = None; }
    Ok(cleared)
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
        Job::Running { progress, cancel } => return Ok(Status::Running {
            visited: progress.load(Relaxed), cancelling: cancel.load(Relaxed),
        }),
        _ => {}
    }
    Ok(match std::mem::take(&mut state.job) {
        Job::Ready(snapshot) => Status::Ready { snapshot },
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
            let mounts = app.path().app_config_dir().ok().and_then(|dir| Mounts::open(&dir).ok());
            let state = ScanInner { mounts, ..Default::default() };
            app.manage(JobManager(Arc::new(Mutex::new(state))));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            choose_scan_root, scan_this_device, scan_home, rescan_root, scan_mount, list_mounts, forget_mount,
            cancel_scan, scan_status,
        ])
        .run(tauri::generate_context!())
        .expect("Disk Atlas could not open its desktop window");
}
