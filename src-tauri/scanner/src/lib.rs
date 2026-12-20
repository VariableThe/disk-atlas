//! Read-only, directory-relative filesystem traversal for Disk Atlas.
#![forbid(unsafe_code)]

use cap_fs_ext::DirExt;
use cap_std::ambient_authority;
use cap_std::fs::{Dir, Metadata, MetadataExt, ReadDir};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs, io,
    path::Path,
    sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed},
    time::{SystemTime, UNIX_EPOCH},
};

/// Guard the GUI against unbounded trees, file descriptors, and error samples.
pub const DEFAULT_ENTRY_LIMIT: usize = 300_000;
const DEPTH_LIMIT: usize = 128;
const WARNING_LIMIT: usize = 48;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind { Folder, File, Skipped }

#[derive(Debug, Serialize)]
pub struct Node {
    pub parent: Option<usize>,
    pub name: String,
    pub kind: Kind,
    /// For a directory, includes both its own metadata and children's usage.
    pub allocated: u64,
    pub logical: u64,
    pub modified: Option<i64>,
    pub hard_link_alias: bool,
    pub incomplete: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Completion { Complete, Partial, Cancelled, EntryLimit }

#[derive(Debug, Serialize)]
pub struct Warning {
    pub node: usize,
    pub reason: &'static str,
}

#[derive(Debug, Serialize)]
pub struct Snapshot {
    pub root: String,
    pub generated: u64,
    pub nodes: Vec<Node>,
    pub completion: Completion,
    pub files: usize,
    pub folders: usize,
    pub skipped: usize,
    pub errors: usize,
    pub warnings: Vec<Warning>,
    #[serde(skip_serializing)]
    pub root_identity: (u64, u64),
}

struct Frame {
    id: usize,
    dir: Dir,
    entries: ReadDir,
}

fn identity(m: &Metadata) -> (u64, u64) { (m.dev(), m.ino()) }

fn node(
    parent: Option<usize>, name: String, kind: Kind, meta: &Metadata, alias: bool,
) -> Node {
    let allocated = if alias || kind == Kind::Skipped { 0 } else { meta.blocks().saturating_mul(512) };
    let logical = if alias || kind != Kind::File { 0 } else { meta.len() };
    Node {
        parent, name, kind, allocated, logical, modified: Some(meta.mtime()),
        hard_link_alias: alias, incomplete: kind == Kind::Skipped,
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

/// Scan a user-selected root. No file contents, writes, or elevation.
/// The chosen root is canonicalized once and then opened as a directory
/// capability. Descendant metadata and opens are relative to that capability.
pub fn scan(
    root: &Path, limit: usize, visited: &AtomicUsize, cancel: &AtomicBool,
) -> io::Result<Snapshot> {
    scan_bound(root, limit, visited, cancel, None)
}

/// Refuse to scan a saved mount when the opened directory has changed.
pub fn scan_bound(
    root: &Path,
    limit: usize,
    visited: &AtomicUsize,
    cancel: &AtomicBool,
    expected: Option<(u64, u64)>,
) -> io::Result<Snapshot> {
    let root = fs::canonicalize(root)?;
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
    let mut known_dirs = HashSet::from([identity(&meta)]);
    let mut known_links = HashSet::new();
    let mut snap = Snapshot {
        root: root.to_string_lossy().into_owned(),
        generated: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs(),
        nodes: vec![node(
            None,
            root.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "/".into()),
            Kind::Folder,
            &meta,
            false,
        )],
        completion: Completion::Complete,
        files: 0,
        folders: 1,
        skipped: 0,
        errors: 0,
        warnings: Vec::new(),
        root_identity: identity(&meta),
    };
    let mut stack = vec![Frame { id: 0, dir: root_dir, entries: root_entries }];
    let mut examined = 0usize;
    loop {
        if cancel.load(Relaxed) {
            for frame in &stack { snap.nodes[frame.id].incomplete = true; }
            snap.completion = Completion::Cancelled;
            break;
        }
        let depth = stack.len();
        let Some(frame) = stack.last_mut() else { break };
        let parent = frame.id;
        let Some(entry) = frame.entries.next() else {
            stack.pop();
            continue;
        };
        // Include unreadable entries in the work budget too.
        if examined.saturating_add(1) >= limit.max(1) {
            for frame in &stack { snap.nodes[frame.id].incomplete = true; }
            snap.completion = Completion::EntryLimit;
            break;
        }
        examined += 1;
        if examined % 64 == 0 { visited.store(examined, Relaxed); }
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) => { warning(&mut snap, parent, io_reason(&e), true); continue; }
        };
        let name_os = entry.file_name();
        let name = name_os.to_string_lossy().into_owned();
        let meta = match frame.dir.symlink_metadata(&name_os) {
            Ok(meta) => meta,
            Err(e) => { warning(&mut snap, parent, io_reason(&e), true); continue; }
        };
        let kind = if meta.is_dir() { Kind::Folder } else if meta.is_file() { Kind::File } else { Kind::Skipped };
        let switched_device = meta.dev() != device;
        let link_alias = kind == Kind::File && !switched_device && meta.nlink() > 1 && !known_links.insert(identity(&meta));
        let id = snap.nodes.len();
        let counted_kind = if switched_device { Kind::Skipped } else { kind };
        snap.nodes.push(node(Some(parent), name, counted_kind, &meta, link_alias));
        match counted_kind {
            Kind::Skipped => {
                let reason = if switched_device { "Different filesystem not followed" }
                    else if meta.is_symlink() { "Symbolic link not followed" }
                    else { "Special file not read" };
                warning(&mut snap, id, reason, false);
            }
            Kind::File => snap.files += 1,
            Kind::Folder => {
                snap.folders += 1;
                if depth >= DEPTH_LIMIT {
                    warning(&mut snap, id, "Directory depth limit reached", true);
                    continue;
                }
                // Recheck identity after a no-follow open so a concurrent rename
                // or replacement cannot silently change the traversed object.
                let dir = match frame.dir.open_dir_nofollow(&name_os) {
                    Ok(dir) => dir,
                    Err(e) => { warning(&mut snap, id, io_reason(&e), true); continue; }
                };
                let opened = match dir.dir_metadata() {
                    Ok(opened) => opened,
                    Err(e) => { warning(&mut snap, id, io_reason(&e), true); continue; }
                };
                if identity(&meta) != identity(&opened) {
                    warning(&mut snap, id, "Directory changed during scan", true);
                    continue;
                }
                if !known_dirs.insert(identity(&opened)) {
                    // Same-device bind mounts can otherwise create loops.
                    snap.nodes[id].allocated = 0;
                    snap.nodes[id].kind = Kind::Skipped;
                    snap.folders -= 1;
                    warning(&mut snap, id, "Directory already visited", false);
                    continue;
                }
                match dir.entries() {
                    Ok(entries) => stack.push(Frame { id, dir, entries }),
                    Err(e) => warning(&mut snap, id, io_reason(&e), true),
                }
            }
        }
    }
    visited.store(examined, Relaxed);
    for id in (1..snap.nodes.len()).rev() {
        let n = &snap.nodes[id];
        let (parent, a, l, incomplete) = (
            n.parent.expect("a non-root entry has a parent"), n.allocated, n.logical, n.incomplete,
        );
        let p = &mut snap.nodes[parent];
        p.allocated = p.allocated.saturating_add(a);
        p.logical = p.logical.saturating_add(l);
        p.incomplete |= incomplete;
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

        let result = run(root.path(), DEFAULT_ENTRY_LIMIT, false);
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
        let result = run(&root, DEFAULT_ENTRY_LIMIT, false);
        assert_eq!(result.files, 0);
        assert_eq!(result.nodes[0].logical, 0);
        assert_eq!(result.skipped, 2);
        assert_eq!(result.nodes.iter().filter(|n| n.kind == Kind::Skipped).count(), 2);
    }

    #[test]
    fn entry_limits_and_cancellation_return_honest_partial_snapshots() {
        let root = tempfile::tempdir().unwrap();
        for n in 0..12 { fs::write(root.path().join(n.to_string()), b"x").unwrap(); }
        let limited = run(root.path(), 4, false);
        assert_eq!(limited.completion, Completion::EntryLimit);
        assert_eq!(limited.nodes.len(), 4);
        assert!(limited.nodes[0].incomplete);
        let cancelled = run(root.path(), DEFAULT_ENTRY_LIMIT, true);
        assert_eq!(cancelled.completion, Completion::Cancelled);
        assert!(cancelled.nodes[0].incomplete);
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
        let result = run(root.path(), DEFAULT_ENTRY_LIMIT, false);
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
        let identity = run(original.path(), DEFAULT_ENTRY_LIMIT, false).root_identity;
        let result = scan_bound(replacement.path(), DEFAULT_ENTRY_LIMIT, &AtomicUsize::new(0), &AtomicBool::new(false), Some(identity));
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn missing_root_is_a_reported_error() {
        let parent = tempfile::tempdir().unwrap();
        let attempt = scan(&parent.path().join("absent"), DEFAULT_ENTRY_LIMIT, &AtomicUsize::new(0), &AtomicBool::new(false));
        assert_eq!(attempt.unwrap_err().kind(), io::ErrorKind::NotFound);
    }
}
