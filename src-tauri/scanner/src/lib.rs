//! Read-only, directory-relative filesystem traversal for Disk Atlas.
#![forbid(unsafe_code)]

pub mod history;
pub mod mounts;

use cap_fs_ext::DirExt;
use cap_std::ambient_authority;
use cap_std::fs::{Dir, Metadata, MetadataExt, ReadDir};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    ffi::OsStr,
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
#[cfg(any(target_os = "macos", test))]
const DATA_PATH: &str = "/System/Volumes/Data";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind { Folder, File, Skipped }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope { Folder, Device, Home }

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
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

#[derive(Debug, Serialize, Deserialize)]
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
    pub anchor: Option<String>,
    #[serde(default, skip_serializing_if = "Rollup::empty")]
    pub rollup: Rollup,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Completion { Complete, Partial, Cancelled, SafetyLimit }

#[derive(Debug, Serialize, Deserialize)]
pub struct Warning {
    pub node: usize,
    pub reason: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Snapshot {
    pub root: String,
    pub scope: Scope,
    pub startup_data: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mac_privacy: Option<MacCoverage>,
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
    #[serde(skip)]
    pub root_identity: (u64, u64),
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct MacCoverage {
    /// The actual indexed Home node from this scan (not another scan or a path).
    pub home_node: Option<usize>,
    pub home_in_scope: bool,
    /// Named scope boundaries left unopened before any entry metadata lookup.
    pub excluded: usize,
}

struct Pinned {
    path: PathBuf,
    dir: Dir,
    meta: Metadata,
}

struct Plan {
    root: Pinned,
    scope: Scope,
    mac_auto: bool,
    data: Option<Pinned>,
    home: Option<Pinned>,
}

impl Plan {
    fn plain(root: Pinned, scope: Scope) -> Self {
        Self { root, scope, mac_auto: false, data: None, home: None }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Guard {
    None,
    MacRoot { data_is_separate: bool },
    MacData,
    MacSystem,
    MacUsers,
    MacHome,
    MacNested,
}

enum Omission { Silent, Note(&'static str) }

impl Guard {
    fn omission(self, name: &OsStr) -> Option<Omission> {
        if self == Self::None { return None; }
        // Shared is the only branch walked here. Test the OS name before UTF-8
        // conversion so even a malformed sibling name cannot fall through.
        if self == Self::MacUsers {
            return (name != OsStr::new("Shared")).then_some(Omission::Silent);
        }
        let name = name.to_str()?;
        let is = |other: &str| name.eq_ignore_ascii_case(other);
        if self == (Self::MacRoot { data_is_separate: true }) && is("Users") {
            return Some(Omission::Silent);
        }
        if (matches!(self, Self::MacRoot { .. } | Self::MacData)
            && ["Volumes", "Network", "net", "home"].into_iter().any(is))
            || (self == Self::MacSystem && is("Volumes"))
        {
            return Some(Omission::Note("Other volumes and network locations are outside this scan"));
        }
        if (self == Self::MacHome
            && ["Desktop", "Documents", "Downloads", "Library", ".Trash", "iCloud Drive"].into_iter().any(is))
            || name.rsplit_once('.').is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("photoslibrary"))
            || is("com.apple.TCC")
        {
            return Some(Omission::Note("Protected location left unopened by the automatic scan"));
        }
        None
    }

    fn child(self, name: &OsStr) -> Self {
        let is = |other: &str| name.to_str().is_some_and(|s| s.eq_ignore_ascii_case(other));
        match self {
            Self::None => Self::None,
            Self::MacRoot { .. } | Self::MacData if is("System") => Self::MacSystem,
            Self::MacRoot { .. } | Self::MacData if is("Users") => Self::MacUsers,
            _ => Self::MacNested,
        }
    }
}

struct Frame {
    // Opening and listing the directory need not consume a detailed index slot.
    index: Option<usize>,
    owner: usize,
    depth: usize,
    device: u64,
    guard: Guard,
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
        snapshot.warnings.push(Warning { node: node_id, reason: reason.into() });
    }
}

fn privacy_note(snapshot: &mut Snapshot, id: usize, reason: &'static str) {
    if let Some(coverage) = &mut snapshot.mac_privacy { coverage.excluded += 1; }
    warning(snapshot, id, reason, false);
}

fn uninspected(parent: Option<usize>, name: String) -> Node {
    Node {
        parent, name, kind: Kind::Skipped, allocated: 0, logical: 0, modified: None,
        hard_link_alias: false, incomplete: true, anchor: None, rollup: Rollup::default(),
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
fn startup_data(root: &Pinned) -> Option<Pinned> {
    // The only device scan exception. Pin actual directory handles and accept
    // only the standard local APFS Data mount, not a folder/symlink or share.
    use nix::{mount::MntFlags, sys::statfs::fstatfs};
    let sys = root.dir.open_dir_nofollow("System").ok()?;
    let volumes = sys.open_dir_nofollow("Volumes").ok()?;
    let dir = volumes.open_dir_nofollow("Data").ok()?;
    let filesystem = fstatfs(&dir).ok()?;
    let meta = dir.dir_metadata().ok()?;
    if filesystem.filesystem_type_name() != "apfs" || !filesystem.flags().contains(MntFlags::MNT_LOCAL)
        || meta.dev() == root.meta.dev() || meta.dev() == volumes.dir_metadata().ok()?.dev()
    {
        return None;
    }
    Some(Pinned { path: DATA_PATH.into(), dir, meta })
}

#[cfg(any(target_os = "macos", test))]
struct HomeAccount { path: PathBuf, uid: u32 }

#[cfg(target_os = "macos")]
fn current_account() -> io::Result<HomeAccount> {
    use nix::unistd::{geteuid, User};
    let uid = geteuid();
    if uid.as_raw() == 0 {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "Run Disk Atlas as your normal user to scan Home."));
    }
    let account = User::from_uid(uid)
        .map_err(|error| io::Error::from_raw_os_error(error as i32))?
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "The current user account was not found."))?;
    Ok(HomeAccount { path: account.dir, uid: uid.as_raw() })
}

#[cfg(any(target_os = "macos", test))]
fn local_directory(parent: &Dir, name: &OsStr, device: u64) -> io::Result<(Dir, Metadata)> {
    let expected = parent.symlink_metadata(name)?;
    if !expected.is_dir() || expected.dev() != device {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "Home is not on the verified startup filesystem."));
    }
    let dir = parent.open_dir_nofollow(name)?;
    let meta = dir.dir_metadata()?;
    if identity(&expected) != identity(&meta) {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "The home directory changed before it could be opened."));
    }
    Ok((dir, meta))
}

#[cfg(any(target_os = "macos", test))]
fn pin_home(base: &Pinned, account: &HomeAccount) -> io::Result<Pinned> {
    use std::path::Component;
    // Standard logical /Users and the verified Data equivalent are the only
    // quick-scan homes. Never interpret an environment variable or arbitrary
    // frontend path. Custom/network homes need an explicit native selection.
    let relative = account.path.strip_prefix("/Users")
        .or_else(|_| account.path.strip_prefix(Path::new(DATA_PATH).join("Users")))
        .map_err(|_| io::Error::new(io::ErrorKind::Unsupported, "Home is outside the standard startup Users folder. Choose its folder explicitly."))?;
    let mut components = relative.components();
    let name = match (components.next(), components.next()) {
        (Some(Component::Normal(name)), None) if !name.eq_ignore_ascii_case(OsStr::new("Shared")) => name,
        _ => return Err(io::Error::new(io::ErrorKind::Unsupported, "This Home needs to be selected explicitly.")),
    };
    let device = base.meta.dev();
    let (users, _) = local_directory(&base.dir, OsStr::new("Users"), device)?;
    let (dir, meta) = local_directory(&users, name, device)?;
    if meta.uid() != account.uid {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "The standard Home directory does not belong to the current user."));
    }
    #[cfg(target_os = "macos")]
    {
        use nix::{mount::MntFlags, sys::statfs::fstatfs};
        let filesystem = fstatfs(&dir).map_err(|error| io::Error::from_raw_os_error(error as i32))?;
        if !filesystem.flags().contains(MntFlags::MNT_LOCAL) {
            return Err(io::Error::new(io::ErrorKind::Unsupported, "Choose a network Home explicitly."));
        }
    }
    Ok(Pinned { path: Path::new("/Users").join(name), dir, meta })
}

fn open_selected(root: &Path, expected: Option<(u64, u64)>) -> io::Result<Pinned> {
    let path = fs::canonicalize(root)?;
    let dir = match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => {
            Dir::open_ambient_dir(parent, ambient_authority())?.open_dir_nofollow(name)?
        }
        _ => Dir::open_ambient_dir(&path, ambient_authority())?,
    };
    let meta = dir.dir_metadata()?;
    if expected.is_some_and(|id| id != identity(&meta)) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "The saved mount has changed or disconnected. Add it again once mounted."));
    }
    Ok(Pinned { path, dir, meta })
}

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
    walk(Plan::plain(open_selected(root, expected)?, Scope::Folder), detail_limit, visited, cancel)
}

/// Start at the startup root. The macOS plan adds verified Data and the
/// current user's local Home; it never scans arbitrary mounts or other homes.
pub fn scan_device(visited: &AtomicUsize, cancel: &AtomicBool) -> io::Result<Snapshot> {
    let root = open_selected(Path::new("/"), None)?;
    #[cfg(target_os = "macos")]
    let plan = {
        let data = startup_data(&root);
        let home = current_account().ok().and_then(|account| pin_home(data.as_ref().unwrap_or(&root), &account).ok());
        Plan { root, scope: Scope::Device, mac_auto: true, data, home }
    };
    #[cfg(not(target_os = "macos"))]
    let plan = Plan::plain(root, Scope::Device);
    walk(plan, DEFAULT_INDEX_LIMIT, visited, cancel)
}

/// Scan just the current macOS Home. No path is supplied by the UI.
#[cfg(target_os = "macos")]
pub fn scan_home(visited: &AtomicUsize, cancel: &AtomicBool) -> io::Result<Snapshot> {
    let root = open_selected(Path::new("/"), None)?;
    let data = startup_data(&root);
    let home = pin_home(data.as_ref().unwrap_or(&root), &current_account()?)?;
    let plan = Plan { root: home, scope: Scope::Home, mac_auto: true, data: None, home: None };
    walk(plan, DEFAULT_INDEX_LIMIT, visited, cancel)
}

#[cfg(not(target_os = "macos"))]
pub fn scan_home(_: &AtomicUsize, _: &AtomicBool) -> io::Result<Snapshot> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "The Home quick scan is available on macOS."))
}

fn add_scope(
    pinned: Pinned, name: &str, guard: Guard, snap: &mut Snapshot, budget: &mut IndexBudget,
    stack: &mut Vec<Frame>, known_dirs: &mut HashSet<(u64, u64)>,
) -> Option<Option<usize>> {
    let Pinned { path, dir, meta } = pinned;
    let entries = match dir.entries() {
        Ok(entries) => entries,
        Err(error) => { warning(snap, 0, io_reason(&error), true); return None; }
    };
    if !known_dirs.insert(identity(&meta)) {
        warning(snap, 0, "An additional root was already visited", false);
        return None;
    }
    let mut item = node(Some(0), name.into(), Kind::Folder, &meta, false);
    item.anchor = Some(path.to_string_lossy().into_owned());
    let id = if budget.take(name.len(), true) {
        let id = snap.nodes.len();
        snap.nodes.push(item);
        Some(id)
    } else {
        snap.unindexed += 1;
        snap.nodes[0].rollup.add(&item);
        None
    };
    snap.folders += 1;
    stack.push(Frame { index: id, owner: id.unwrap_or(0), depth: 1, device: meta.dev(), guard, dir, entries });
    Some(id)
}

fn walk(
    plan: Plan, detail_limit: usize, visited: &AtomicUsize, cancel: &AtomicBool,
) -> io::Result<Snapshot> {
    let Plan { root: Pinned { path, dir, meta }, scope, mac_auto, data, home } = plan;
    let device = meta.dev();
    let root_entries = dir.entries()?;
    let root_guard = if !mac_auto { Guard::None }
        else if scope == Scope::Home { Guard::MacHome }
        else { Guard::MacRoot { data_is_separate: data.is_some() } };
    let mut known_dirs = HashSet::from([identity(&meta)]);
    let mut known_links = HashSet::new();
    let root_title = if scope == Scope::Home { "Home".to_owned() } else {
        path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "/".into())
    };
    let mut budget = IndexBudget::new(detail_limit, root_title.len());
    let mut snap = Snapshot {
        root: path.to_string_lossy().into_owned(),
        scope,
        startup_data: false,
        mac_privacy: mac_auto.then(|| MacCoverage {
            home_node: (scope == Scope::Home).then_some(0),
            home_in_scope: scope == Scope::Home,
            excluded: 0,
        }),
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
    let mut stack = vec![Frame { index: Some(0), owner: 0, depth: 0, device, guard: root_guard, dir, entries: root_entries }];
    let mut data_device = None;
    if let Some(data) = data {
        let device = data.meta.dev();
        if add_scope(data, "Mac Data", Guard::MacData, &mut snap, &mut budget, &mut stack, &mut known_dirs).is_some() {
            data_device = Some(device);
            snap.startup_data = true;
        } else {
            // If Data cannot be listed, an accessible startup Users/Shared
            // still needs the normal same-device and no-follow checks.
            stack[0].guard = Guard::MacRoot { data_is_separate: false };
        }
    }
    if mac_auto && scope == Scope::Device {
        let added = home.and_then(|home| add_scope(home, "Home", Guard::MacHome, &mut snap, &mut budget, &mut stack, &mut known_dirs));
        if let Some(added) = added {
            if let Some(coverage) = &mut snap.mac_privacy {
                coverage.home_node = added;
                coverage.home_in_scope = true;
            }
        } else {
            privacy_note(&mut snap, 0, "The current user's local Home could not be included. Use Choose folder to select it explicitly.");
        }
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
        if let Some(omission) = frame.guard.omission(&name_os) {
            if let Omission::Note(reason) = omission {
                let skipped = uninspected(frame.index, name_os.to_string_lossy().into_owned());
                let id = record(&mut snap, &mut budget, frame, skipped).unwrap_or(frame.owner);
                privacy_note(&mut snap, id, reason);
            }
            continue;
        }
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
        let guard = frame.guard.child(&name_os);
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
            Ok(entries) => {
                if guard == Guard::MacUsers {
                    privacy_note(&mut snap, owner, "Only Shared is read here; other user profiles are outside the scan.");
                }
                stack.push(Frame { index: id, owner, depth, device, guard, dir, entries });
            }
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
    if snap.completion == Completion::Complete && (snap.errors > 0
        || snap.mac_privacy.as_ref().is_some_and(|coverage| coverage.excluded > 0)) {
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

    fn put(root: &Path, relative: &str, size: usize) {
        let file = root.join(relative);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, vec![b'x'; size]).unwrap();
    }

    #[test]
    fn mac_device_walk_pins_home_once_and_only_reads_shared_under_users() {
        let tree = tempfile::tempdir().unwrap();
        let os = tree.path().join("system");
        let data = tree.path().join("data");
        put(&os, "System/normal", 5);
        put(&os, "System/Volumes/alternate/sentinel", 713);
        put(&os, "Volumes/removable/sentinel", 547);
        put(&data, "Applications/Example.app/packed", 7);
        put(&data, "Users/atlas-fixture/Projects/demo", 11);
        put(&data, "Users/atlas-fixture/Documents/guarded", 429);
        put(&data, "Users/atlas-fixture/Library/Mail/guarded", 811);
        put(&data, "Users/atlas-fixture/Pictures/Family.photoslibrary/privacy", 541);
        put(&data, "Users/Shared/shared.txt", 13);
        put(&data, "Users/not-this-account/other-private.txt", 37);
        fs::hard_link(data.join("Users/atlas-fixture/Projects/demo"), data.join("Users/Shared/same-link")).unwrap();
        symlink(data.join("Users"), os.join("Users")).unwrap();
        let root = open_selected(&os, None).unwrap();
        let data = open_selected(&data, None).unwrap();
        let uid = data.dir.symlink_metadata("Users/atlas-fixture").unwrap().uid();
        let account = HomeAccount { path: "/Users/atlas-fixture".into(), uid };
        let home = pin_home(&data, &account).unwrap();
        // Synthetic directories exercise the same walker without mounting
        // volumes or inspecting any real Home files.
        let plan = Plan { root, scope: Scope::Device, mac_auto: true, data: Some(data), home: Some(home) };
        let visited = AtomicUsize::new(0);
        let result = walk(plan, DEFAULT_INDEX_LIMIT, &visited, &AtomicBool::new(false)).unwrap();
        let coverage = result.mac_privacy.as_ref().unwrap();
        let home_id = coverage.home_node.unwrap();
        let home = &result.nodes[home_id];
        assert!(coverage.home_in_scope && result.startup_data);
        assert_eq!(home.name, "Home");
        assert_eq!(home.parent, Some(0));
        assert_eq!(home.anchor.as_deref(), Some("/Users/atlas-fixture"));
        assert_eq!(home.logical, 11);
        assert_eq!(result.nodes[0].logical, 5 + 7 + 11 + 13);
        assert_eq!(result.nodes.iter().filter(|n| n.hard_link_alias).count(), 1);
        assert_eq!(result.nodes.iter().filter(|n| n.name == "Shared" && n.kind == Kind::Folder).count(), 1);
        assert_eq!(result.nodes.iter().filter(|n| n.name == "Home").count(), 1);
        assert!(result.nodes.iter().all(|n| n.name != "not-this-account" && n.name != "other-private.txt"));
        for name in ["Documents", "Library", "Family.photoslibrary"] {
            let node = result.nodes.iter().find(|n| n.name == name).unwrap();
            assert_eq!(node.kind, Kind::Skipped);
            assert_eq!(node.modified, None);
            assert_eq!(node.logical, 0);
        }
        assert!(result.nodes.iter().all(|n| n.name != "guarded" && n.name != "privacy" && n.name != "sentinel"));
        assert_eq!(result.completion, Completion::Partial);
        assert!(coverage.excluded >= 5 && result.errors == 0 && result.examined > 0);
        assert_eq!(visited.load(Relaxed), result.examined);
    }

    #[test]
    fn mac_home_quick_scope_is_current_home_only_and_the_explicit_picker_can_scan_one_omission() {
        let tree = tempfile::tempdir().unwrap();
        put(tree.path(), "Users/atlas-fixture/Notes/plain", 17);
        put(tree.path(), "Users/atlas-fixture/Downloads/one", 29);
        put(tree.path(), "Users/Shared/shared", 31);
        put(tree.path(), "Users/not-this-account/other", 33);
        let base = open_selected(tree.path(), None).unwrap();
        let uid = base.dir.symlink_metadata("Users/atlas-fixture").unwrap().uid();
        let account = HomeAccount { path: Path::new(DATA_PATH).join("Users/atlas-fixture"), uid };
        let home = pin_home(&base, &account).unwrap();
        let plan = Plan { root: home, scope: Scope::Home, mac_auto: true, data: None, home: None };
        let result = walk(plan, DEFAULT_INDEX_LIMIT, &AtomicUsize::new(0), &AtomicBool::new(false)).unwrap();
        assert_eq!(result.scope, Scope::Home);
        assert_eq!(result.root, "/Users/atlas-fixture");
        assert_eq!(result.nodes[0].logical, 17);
        assert_eq!(result.files, 1);
        assert_eq!(result.mac_privacy.as_ref().unwrap().home_node, Some(0));
        assert_eq!(result.completion, Completion::Partial);
        let explicitly_chosen = run(&tree.path().join("Users/atlas-fixture/Downloads"), DEFAULT_INDEX_LIMIT, false);
        assert_eq!(explicitly_chosen.scope, Scope::Folder);
        assert_eq!(explicitly_chosen.nodes[0].logical, 29);
        assert!(explicitly_chosen.mac_privacy.is_none());
    }

    #[test]
    fn mac_users_allowlist_matches_the_raw_shared_name_only() {
        use std::os::unix::ffi::OsStrExt;
        assert!(Guard::MacUsers.omission(OsStr::new("Shared")).is_none());
        assert!(matches!(Guard::MacUsers.omission(OsStr::new("shared")), Some(Omission::Silent)));
        assert!(matches!(Guard::MacUsers.omission(OsStr::from_bytes(b"not-utf8-\xff")), Some(Omission::Silent)));
    }

    #[test]
    fn mac_home_pin_rejects_wrong_owner_custom_paths_and_symlinks() {
        let tree = tempfile::tempdir().unwrap();
        put(tree.path(), "Users/atlas-fixture/notes", 1);
        symlink(tree.path().join("Users/atlas-fixture"), tree.path().join("Users/alias")).unwrap();
        let base = open_selected(tree.path(), None).unwrap();
        let uid = base.dir.symlink_metadata("Users/atlas-fixture").unwrap().uid();
        for (path,user) in [
            ("/Users/alias", uid),
            ("/Users/atlas-fixture", uid.wrapping_add(1)),
            ("/Users", uid),
            ("/Users/../Users/atlas-fixture", uid),
            ("/Users/Shared", uid),
            ("/Volumes/Network/atlas-fixture", uid),
        ]{
            assert!(pin_home(&base, &HomeAccount { path: path.into(), uid: user }).is_err(), "{path}");
        }
    }

    #[test]
    fn missing_root_is_a_reported_error() {
        let parent = tempfile::tempdir().unwrap();
        let attempt = scan(&parent.path().join("absent"), DEFAULT_INDEX_LIMIT, &AtomicUsize::new(0), &AtomicBool::new(false));
        assert_eq!(attempt.unwrap_err().kind(), io::ErrorKind::NotFound);
    }
}
