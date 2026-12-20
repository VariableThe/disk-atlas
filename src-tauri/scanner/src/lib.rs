//! Read-only, directory-relative filesystem traversal for Disk Atlas.
#![forbid(unsafe_code)]

use cap_fs_ext::DirExt;
use cap_std::ambient_authority;
use cap_std::fs::{Dir, Metadata, MetadataExt, ReadDir};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
    time::{SystemTime, UNIX_EPOCH},
};

/// Bounds the GUI detail index, not the number of entries the scan examines.
pub const DEFAULT_INDEX_LIMIT: usize = 340_000;
const NAME_BYTES_LIMIT: usize = 24 * 1024 * 1024;
const IDENTITY_LIMIT: usize = 1_500_000;
const DEPTH_LIMIT: usize = 128;
const WARNING_LIMIT: usize = 48;
const DATA_PATH: &str = "/System/Volumes/Data";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind { Folder, File, Skipped }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope { Folder, Device }

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Rollup {
    pub entries: usize,
    pub allocated: u64,
    pub logical: u64,
}
impl Rollup {
    fn empty(&self) -> bool { self.entries == 0 }
    fn add(&mut self, node: &Node) {
        self.entries = self.entries.saturating_add(1);
        self.allocated = self.allocated.saturating_add(node.allocated);
        self.logical = self.logical.saturating_add(node.logical);
    }
}

#[derive(Debug, Serialize)]
pub struct Node {
    pub parent: Option<usize>,
    pub name: String,
    pub kind: Kind,
    /// Direct usage initially, then the sum of this record and all descendants.
    pub allocated: u64,
    pub logical: u64,
    pub modified: Option<i64>,
    pub hard_link_alias: bool,
    pub incomplete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<&'static str>,
    #[serde(skip_serializing_if = "Rollup::empty")]
    pub rollup: Rollup,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Completion { Complete, Partial, Cancelled, SafetyLimit }

#[derive(Debug, Serialize)]
pub struct Warning {
    pub node: usize,
    pub reason: &'static str,
}

#[derive(Debug, Serialize)]
pub struct Snapshot {
    pub root: String,
    pub scope: Scope,
    pub startup_data: bool,
    pub generated: u64,
    pub nodes: Vec<Node>,
    pub completion: Completion,
    pub examined: usize,
    pub unindexed: usize,
    pub files: usize,
    pub folders: usize,
    pub skipped: usize,
    pub errors: usize,
    pub warnings: Vec<Warning>,
    #[serde(skip_serializing)]
    pub root_identity: (u64, u64),
}

struct Frame {
    // Opening and listing the directory need not consume a detailed index slot.
    index: Option<usize>,
    owner: usize,
    depth: usize,
    device: u64,
    dir: Dir,
    entries: ReadDir,
}

struct IndexBudget {
    limit: usize,
    used: usize,
    name_bytes: usize,
    ordinary: usize,
    ordinary_names: usize,
}

impl IndexBudget {
    fn new(limit: usize, root_name_len: usize) -> Self {
        Self { limit: limit.max(1), used: 1, name_bytes: root_name_len, ordinary: 0, ordinary_names: 0 }
    }
    fn take(&mut self, name_bytes: usize, priority: bool) -> bool {
        // Reserve room for top-level directory names even if a deep, wide tree fills the index first.
        let reserve = (self.limit / 6).min(40_000);
        let names_reserve = NAME_BYTES_LIMIT / 6;
        if self.used >= self.limit || self.name_bytes.saturating_add(name_bytes) > NAME_BYTES_LIMIT {
            return false;
        }
        if !priority {
            if self.ordinary >= self.limit.saturating_sub(1 + reserve)
                || self.ordinary_names.saturating_add(name_bytes) > NAME_BYTES_LIMIT - names_reserve
            {
                return false;
            }
            self.ordinary += 1;
            self.ordinary_names += name_bytes;
        }
        self.used += 1;
        self.name_bytes += name_bytes;
        true
    }
}

fn identity(m: &Metadata) -> (u64, u64) { (m.dev(), m.ino()) }

fn node(parent: Option<usize>, name: String, kind: Kind, meta: &Metadata, alias: bool) -> Node {
    let allocated = if alias || kind == Kind::Skipped { 0 } else { meta.blocks().saturating_mul(512) };
    let logical = if alias || kind != Kind::File { 0 } else { meta.len() };
    Node {
        parent, name, kind, allocated, logical, modified: Some(meta.mtime()),
        hard_link_alias: alias, incomplete: kind == Kind::Skipped, anchor: None, rollup: Rollup::default(),
    }
}

fn record(snapshot: &mut Snapshot, budget: &mut IndexBudget, frame: &Frame, item: Node) -> Option<usize> {
    let priority = frame.depth < 3 && item.kind == Kind::Folder;
    if frame.index.is_some() && budget.take(item.name.len(), priority) {
        let id = snapshot.nodes.len();
        snapshot.nodes.push(item);
        Some(id)
    } else {
        if item.kind != Kind::Skipped {
            snapshot.unindexed += 1;
            snapshot.nodes[frame.owner].rollup.add(&item);
        }
        None
    }
}

fn warning(snapshot: &mut Snapshot, node_id: usize, reason: &'static str, error: bool) {
    if error { snapshot.errors += 1; } else { snapshot.skipped += 1; }
    snapshot.nodes[node_id].incomplete = true;
    if snapshot.warnings.len() < WARNING_LIMIT {
        snapshot.warnings.push(Warning { node: node_id, reason });
    }
}

fn io_reason(e: &io::Error) -> &'static str {
    match e.kind() {
        io::ErrorKind::PermissionDenied => "Permission denied",
        io::ErrorKind::NotFound => "Item moved or disappeared during scan",
        _ => "Could not read filesystem metadata",
    }
}

#[cfg(target_os = "macos")]
fn startup_data(root: &Dir, root_device: u64) -> Option<(Dir, Metadata, ReadDir)> {
    // This is the only cross-device exception. Pin actual directory handles and
    // accept only the standard local APFS Data mount, not a folder/symlink or share.
    use nix::{mount::MntFlags, sys::statfs::fstatfs};
    let sys = root.open_dir_nofollow("System").ok()?;
    let volumes = sys.open_dir_nofollow("Volumes").ok()?;
    let dir = volumes.open_dir_nofollow("Data").ok()?;
    let fs = fstatfs(&dir).ok()?;
    let meta = dir.dir_metadata().ok()?;
    if fs.filesystem_type_name() != "apfs" || !fs.flags().contains(MntFlags::MNT_LOCAL)
        || meta.dev() == root_device || meta.dev() == volumes.dir_metadata().ok()?.dev()
    {
        return None;
    }
    let entries = dir.entries().ok()?;
    Some((dir, meta, entries))
}

#[cfg(not(target_os = "macos"))]
fn startup_data(_: &Dir, _: u64) -> Option<(Dir, Metadata, ReadDir)> { None }

/// Scan a user-selected root with a bounded in-memory detail index.
pub fn scan(
    root: &Path, detail_limit: usize, visited: &AtomicUsize, cancel: &AtomicBool,
) -> io::Result<Snapshot> {
    scan_bound(root, detail_limit, visited, cancel, None)
}

/// Refuse to scan a saved mount when the opened directory has changed.
pub fn scan_bound(
    root: &Path, detail_limit: usize, visited: &AtomicUsize, cancel: &AtomicBool,
    expected: Option<(u64, u64)>,
) -> io::Result<Snapshot> {
    scan_impl(root, detail_limit, visited, cancel, expected, Scope::Folder)
}

/// Start at the current OS root. Never accepts a caller-supplied path, follows
/// symbolic links, requests elevated access, or enumerates other devices.
pub fn scan_device(visited: &AtomicUsize, cancel: &AtomicBool) -> io::Result<Snapshot> {
    scan_impl(Path::new("/"), DEFAULT_INDEX_LIMIT, visited, cancel, None, Scope::Device)
}

fn scan_impl(
    root: &Path, detail_limit: usize, visited: &AtomicUsize, cancel: &AtomicBool,
    expected: Option<(u64, u64)>, scope: Scope,
) -> io::Result<Snapshot> {
    let root: PathBuf = fs::canonicalize(root)?;
    let root_dir = match (root.parent(), root.file_name()) {
        (Some(parent), Some(name)) => {
            Dir::open_ambient_dir(parent, ambient_authority())?.open_dir_nofollow(name)?
        }
        _ => Dir::open_ambient_dir(&root, ambient_authority())?,
    };
    let meta = root_dir.dir_metadata()?;
    if expected.is_some_and(|id| id != identity(&meta)) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "The saved mount has changed or disconnected. Add it again once mounted."));
    }
    let device = meta.dev();
    let root_entries = root_dir.entries()?;
    let data = if scope == Scope::Device && root == Path::new("/") {
        startup_data(&root_dir, device)
    } else {
        None
    };
    let mut known_dirs = HashSet::from([identity(&meta)]);
    let mut known_links = HashSet::new();
    let root_title = root.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "/".into());
    let mut budget = IndexBudget::new(detail_limit, root_title.len());
    let mut snap = Snapshot {
        root: root.to_string_lossy().into_owned(),
        scope,
        startup_data: data.is_some(),
        generated: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs(),
        nodes: vec![node(None, root_title, Kind::Folder, &meta, false)],
        completion: Completion::Complete,
        examined: 0,
        unindexed: 0,
        files: 0,
        folders: 1,
        skipped: 0,
        errors: 0,
        warnings: Vec::new(),
        root_identity: identity(&meta),
    };
    let mut stack = vec![Frame { index: Some(0), owner: 0, depth: 0, device, dir: root_dir, entries: root_entries }];
    let mut data_device = None;
    if let Some((dir, meta, entries)) = data {
        let name = "Mac Data".to_string();
        let id = if budget.take(name.len(), true) {
            let mut data_node = node(Some(0), name, Kind::Folder, &meta, false);
            data_node.anchor = Some(DATA_PATH);
            let id = snap.nodes.len();
            snap.nodes.push(data_node);
            Some(id)
        } else {
            snap.unindexed += 1;
            snap.nodes[0].rollup.add(&node(None, name, Kind::Folder, &meta, false));
            None
        };
        snap.folders += 1;
        known_dirs.insert(identity(&meta));
        data_device = Some(meta.dev());
        stack.push(Frame { index: id, owner: id.unwrap_or(0), depth: 1, device: meta.dev(), dir, entries });
    }
    loop {
        if cancel.load(Relaxed) {
            snap.completion = Completion::Cancelled;
            break;
        }
        let Some(frame) = stack.last_mut() else { break };
        let Some(entry) = frame.entries.next() else {
            stack.pop();
            continue;
        };
        snap.examined = snap.examined.saturating_add(1);
        if snap.examined % 64 == 0 { visited.store(snap.examined, Relaxed); }
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) => { warning(&mut snap, frame.owner, io_reason(&e), true); continue; }
        };
        let name_os = entry.file_name();
        let name = name_os.to_string_lossy().into_owned();
        let meta = match frame.dir.symlink_metadata(&name_os) {
            Ok(meta) => meta,
            Err(e) => { warning(&mut snap, frame.owner, io_reason(&e), true); continue; }
        };
        let kind = if meta.is_dir() { Kind::Folder } else if meta.is_file() { Kind::File } else { Kind::Skipped };
        let switched = meta.dev() != frame.device;
        if switched || kind == Kind::Skipped {
            let reason = if switched && data_device == Some(meta.dev()) {
                "Alias goes to Mac Data; counted only there"
            } else if switched {
                "Other filesystem not followed"
            } else if meta.is_symlink() {
                "Symbolic link not followed"
            } else {
                "Special file not read"
            };
            let item = node(frame.index, name, Kind::Skipped, &meta, false);
            let id = record(&mut snap, &mut budget, frame, item).unwrap_or(frame.owner);
            warning(&mut snap, id, reason, false);
            continue;
        }
        if kind == Kind::File {
            let aliases = meta.nlink() > 1;
            let ident = identity(&meta);
            if aliases && !known_links.contains(&ident) && known_dirs.len()+known_links.len() >= IDENTITY_LIMIT {
                snap.completion = Completion::SafetyLimit;
                break;
            }
            let alias = aliases && !known_links.insert(ident);
            snap.files += 1;
            let item = node(frame.index, name, Kind::File, &meta, alias);
            record(&mut snap, &mut budget, frame, item);
            continue;
        }
        let ident = identity(&meta);
        if known_dirs.contains(&ident) {
            let item = node(frame.index, name, Kind::Skipped, &meta, false);
            let id = record(&mut snap, &mut budget, frame, item).unwrap_or(frame.owner);
            warning(&mut snap, id, "Directory already visited", false);
            continue;
        }
        if known_dirs.len()+known_links.len() >= IDENTITY_LIMIT {
            snap.completion = Completion::SafetyLimit;
            break;
        }
        known_dirs.insert(ident);
        snap.folders += 1;
        let item = node(frame.index, name, Kind::Folder, &meta, false);
        let id = record(&mut snap, &mut budget, frame, item);
        let owner = id.unwrap_or(frame.owner);
        let depth = frame.depth + 1;
        let device = frame.device;
        if depth >= DEPTH_LIMIT {
            warning(&mut snap, owner, "Directory depth limit reached", true);
            continue;
        }
        // No-follow open and fd identity check detect replacement and avoid alias traversal.
        let dir = match frame.dir.open_dir_nofollow(&name_os) {
            Ok(dir) => dir,
            Err(e) => { warning(&mut snap, owner, io_reason(&e), true); continue; }
        };
        let opened = match dir.dir_metadata() {
            Ok(opened) => opened,
            Err(e) => { warning(&mut snap, owner, io_reason(&e), true); continue; }
        };
        if ident != identity(&opened) {
            warning(&mut snap, owner, "Directory changed during scan", true);
            continue;
        }
        match dir.entries() {
            Ok(entries) => stack.push(Frame { index: id, owner, depth, device, dir, entries }),
            Err(e) => warning(&mut snap, owner, io_reason(&e), true),
        }
    }
    if snap.completion == Completion::Cancelled || snap.completion == Completion::SafetyLimit {
        for frame in &stack { snap.nodes[frame.owner].incomplete = true; }
    }
    visited.store(snap.examined, Relaxed);
    for id in (0..snap.nodes.len()).rev() {
        let n = &mut snap.nodes[id];
        n.allocated = n.allocated.saturating_add(n.rollup.allocated);
        n.logical = n.logical.saturating_add(n.rollup.logical);
        let (parent, a, l, incomplete) = (n.parent, n.allocated, n.logical, n.incomplete);
        if let Some(parent) = parent {
            let p = &mut snap.nodes[parent];
            p.allocated = p.allocated.saturating_add(a);
            p.logical = p.logical.saturating_add(l);
            p.incomplete |= incomplete;
        }
    }
    if snap.completion == Completion::Complete && snap.errors > 0 {
        snap.completion = Completion::Partial;
    }
    Ok(snap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn run(path: &Path, limit: usize, is_cancelled: bool) -> Snapshot {
        scan(path, limit, &AtomicUsize::new(0), &AtomicBool::new(is_cancelled)).unwrap()
    }

    #[test]
    fn accounts_for_nested_usage_hardlinks_and_sparse_files_once() {
        let root = tempfile::tempdir().unwrap();
        let nested = root.path().join("nested");
        fs::create_dir(&nested).unwrap();
        let file = nested.join("original");
        fs::write(&file, vec![1_u8; 2048]).unwrap();
        fs::hard_link(&file, root.path().join("alias")).unwrap();
        let sparse = fs::File::create(root.path().join("sparse")).unwrap();
        sparse.set_len(1024 * 1024).unwrap();

        let result = run(root.path(), DEFAULT_INDEX_LIMIT, false);
        assert_eq!(result.files, 3);
        assert_eq!(result.folders, 2);
        assert_eq!(result.completion, Completion::Complete);
        assert_eq!(result.nodes[0].logical, 2048 + 1024 * 1024);
        assert_eq!(result.nodes.iter().filter(|n| n.hard_link_alias).count(), 1);
        let sparse_node = result.nodes.iter().find(|n| n.name == "sparse").unwrap();
        assert_eq!(sparse_node.logical, 1024 * 1024);
        assert!(sparse_node.allocated <= sparse_node.logical);
    }

    #[test]
    fn does_not_follow_cycles_or_symlinks_to_sibling_trees() {
        let roots = tempfile::tempdir().unwrap();
        let root = roots.path().join("scan");
        let outside = roots.path().join("outside");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("private.txt"), b"never counted").unwrap();
        symlink(&root, root.join("loop")).unwrap();
        symlink(&outside, root.join("link")).unwrap();
        let result = run(&root, DEFAULT_INDEX_LIMIT, false);
        assert_eq!(result.files, 0);
        assert_eq!(result.nodes[0].logical, 0);
        assert_eq!(result.skipped, 2);
        assert_eq!(result.nodes.iter().filter(|n| n.kind == Kind::Skipped).count(), 2);
    }

    #[test]
    fn detail_index_overflow_keeps_totals_and_progress_of_the_full_scan() {
        let root = tempfile::tempdir().unwrap();
        let nested = root.path().join("deep");
        fs::create_dir(&nested).unwrap();
        let origin = nested.join("original");
        fs::write(&origin, b"same file").unwrap();
        fs::hard_link(&origin, root.path().join("linked")).unwrap();
        for n in 0..12 { fs::write(nested.join(n.to_string()), b"x").unwrap(); }
        let full = run(root.path(), DEFAULT_INDEX_LIMIT, false);
        let limited = run(root.path(), 4, false);
        assert_eq!(limited.completion, Completion::Complete);
        assert!(limited.nodes.len() <= 4);
        assert!(limited.unindexed > 0);
        assert_eq!(limited.files, full.files);
        assert_eq!(limited.folders, full.folders);
        assert_eq!(limited.examined, full.examined);
        assert_eq!(limited.nodes[0].logical, full.nodes[0].logical);
        assert_eq!(limited.nodes[0].allocated, full.nodes[0].allocated);
        assert_eq!(limited.nodes.len() + limited.unindexed, full.nodes.len());
        assert!(limited.nodes.iter().any(|n| !n.rollup.empty()));
    }

    #[test]
    fn cancellation_is_partial_even_before_enumeration() {
        let root = tempfile::tempdir().unwrap();
        let cancelled = run(root.path(), DEFAULT_INDEX_LIMIT, true);
        assert_eq!(cancelled.completion, Completion::Cancelled);
        assert!(cancelled.nodes[0].incomplete);
        assert_eq!(cancelled.examined, 0);
    }

    #[test]
    fn priority_slots_keep_near_root_folders_visible() {
        let mut budget = IndexBudget::new(12, 1);
        while budget.take(1, false) {}
        assert!(budget.take(1, true));
    }

    #[test]
    fn permission_failures_do_not_abort_an_otherwise_readable_folder() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let private = root.path().join("private");
        fs::create_dir(&private).unwrap();
        fs::write(private.join("data"), b"x").unwrap();
        fs::set_permissions(&private, fs::Permissions::from_mode(0)).unwrap();
        let enforced = fs::read_dir(&private).is_err();
        let result = run(root.path(), DEFAULT_INDEX_LIMIT, false);
        fs::set_permissions(&private, fs::Permissions::from_mode(0o700)).unwrap();
        if enforced {
            assert_eq!(result.completion, Completion::Partial);
            assert_eq!(result.errors, 1);
            assert!(result.nodes[0].incomplete);
        }
    }

    #[test]
    fn saved_mount_refuses_a_replacement_path() {
        let original = tempfile::tempdir().unwrap();
        let replacement = tempfile::tempdir().unwrap();
        let identity = run(original.path(), DEFAULT_INDEX_LIMIT, false).root_identity;
        let result = scan_bound(replacement.path(), DEFAULT_INDEX_LIMIT, &AtomicUsize::new(0), &AtomicBool::new(false), Some(identity));
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn missing_root_is_a_reported_error() {
        let parent = tempfile::tempdir().unwrap();
        let attempt = scan(&parent.path().join("absent"), DEFAULT_INDEX_LIMIT, &AtomicUsize::new(0), &AtomicBool::new(false));
        assert_eq!(attempt.unwrap_err().kind(), io::ErrorKind::NotFound);
    }
}
