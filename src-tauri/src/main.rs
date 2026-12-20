//! Tauri boundary: a native picker, startup root, or current Mac Home. No frontend path.
#![forbid(unsafe_code)]

use disk_atlas_scanner::{scan_bound, scan_device, scan_home as scan_current_home, Snapshot, DEFAULT_INDEX_LIMIT};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone)]
enum SelectedRoot {
    Folder { path: PathBuf, expected: Option<(u64, u64)> },
    Device,
    Home,
}

impl SelectedRoot {
    fn folder_path(&self) -> Option<&Path> {
        match self { Self::Folder { path, .. } => Some(path), _ => None }
    }
    fn label(&self) -> &'static str {
        match self { Self::Folder { .. } => "the selected folder", Self::Device => "the startup disk", Self::Home => "Home" }
    }
}

struct SavedMount { id: usize, label: String, root: SelectedRoot }

#[derive(Default)]
struct ScanInner {
    job: Job,
    last_root: Option<SelectedRoot>,
    mounts: Vec<SavedMount>,
    next_id: usize,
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
        let result = match &root {
            SelectedRoot::Device => scan_device(&progress, &cancel),
            SelectedRoot::Home => scan_current_home(&progress, &cancel),
            SelectedRoot::Folder { path, expected } =>
                scan_bound(path, DEFAULT_INDEX_LIMIT, &progress, &cancel, *expected),
        };
        if let Ok(mut state) = manager.lock() {
            state.job = match result {
                Ok(snapshot) => {
                    let mut latest = root;
                    if save_mount {
                        if let SelectedRoot::Folder { expected, .. } = &mut latest {
                            *expected = Some(snapshot.root_identity);
                        }
                        if let Some(path) = latest.folder_path() {
                            let label = snapshot.nodes[0].name.clone();
                            if let Some(existing) = state.mounts.iter_mut().find(|m| m.root.folder_path() == Some(path)) {
                                existing.root = latest.clone();
                                existing.label = label;
                            } else {
                                let id = state.next_id;
                                state.next_id += 1;
                                state.mounts.push(SavedMount { id, label, root: latest.clone() });
                            }
                        }
                    }
                    state.last_root = Some(latest);
                    Job::Ready(snapshot)
                }
                Err(error) => Job::Error(format!("Could not scan {}: {error}", root.label())),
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
        if as_mount && state.mounts.len() >= 24 {
            return Err("Forget a saved mount before adding another.".into());
        }
        state.job = Job::Choosing;
    }
    let title = if as_mount { "Choose a mounted share" } else { "Choose a folder to scan" };
    app.dialog().file().set_title(title).pick_folder(move |chosen| {
        match chosen {
            Some(folder) => match folder.into_path() {
                Ok(path) => {
                    let _ = launch(&mgr, SelectedRoot::Folder { path, expected: None }, as_mount, true);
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
    let root = mgr.lock().map_err(|_| "Scan state unavailable")?.mounts.iter()
        .find(|m| m.id == id).map(|m| m.root.clone())
        .ok_or("This mount is no longer saved. Add it with the native folder picker.")?;
    launch(mgr, root, false, false)
}

#[tauri::command]
fn list_mounts(manager: State<'_, JobManager>) -> Result<Vec<MountView>, String> {
    let state = manager.inner().0.lock().map_err(|_| "Scan state unavailable")?;
    Ok(state.mounts.iter().map(|m| MountView { id: m.id, label: m.label.clone() }).collect())
}

#[tauri::command]
fn forget_mount(manager: State<'_, JobManager>, id: usize) -> Result<(), String> {
    let mut state = manager.inner().0.lock().map_err(|_| "Scan state unavailable")?;
    if matches!(state.job, Job::Choosing | Job::Running { .. }) {
        return Err("Wait for the active scan before forgetting a mount.".into());
    }
    let forgotten = state.mounts.iter().find(|m| m.id == id).and_then(|m| m.root.folder_path());
    if forgotten.is_some() && state.last_root.as_ref().and_then(SelectedRoot::folder_path) == forgotten {
        state.last_root = None;
    }
    state.mounts.retain(|m| m.id != id);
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
        .manage(JobManager::default())
        .invoke_handler(tauri::generate_handler![
            choose_scan_root, scan_this_device, scan_home, rescan_root, scan_mount, list_mounts, forget_mount,
            cancel_scan, scan_status,
        ])
        .run(tauri::generate_context!())
        .expect("Disk Atlas could not open its desktop window");
}
