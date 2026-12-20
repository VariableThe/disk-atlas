//! Private native bookmarks. Listing and forgetting never open the target.
//! Only a fresh picker selection can bind or replace a directory identity.
use super::{identity, open_selected, walk, Pinned, Plan, Scope, Snapshot, DEFAULT_INDEX_LIMIT};
use nix::{libc, sys::statfs::fstatfs, unistd::geteuid};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, DirBuilder, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicUsize},
};

const LIMIT: usize = 24;
const MAX_BYTES: u64 = 256 * 1024;
const FILE_NAME: &str = "saved.json";
const NOT_SAVED: &str = "Could not update saved mounts. Check local app config permissions and reopen Disk Atlas. The previous list was not changed.";
pub const UNAVAILABLE: &str = "The local mount list is unreadable or invalid. Check saved.json in the app’s mounts config folder, then reopen Disk Atlas. No bookmarks were changed.";
const RESELECT: &str = "This mount is unavailable or has changed. Check it in your file manager, then use Add mounted folder to reselect it.";

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Mount {
    // UI ids are assigned in memory only; paths and identities never come from IPC.
    #[serde(skip)]
    pub id: usize,
    path: PathBuf,
    directory: (u64, u64),
    volume: String,
}

fn valid_path(path: &Path) -> bool {
    let Some(text) = path.to_str() else { return false };
    text.len() <= 4096 && !text.chars().any(char::is_control)
        && text.strip_prefix('/').is_some_and(|rest| rest.split('/').all(|part|
            !matches!(part, "" | "." | "..") && part.len() <= 255
        ))
}

// Check the exact open handle we will walk. Device/inode alone can be
// recycled after a reboot or a network volume being mounted elsewhere.
// No server address, mount options, auth material or device list is read.
fn volume_id(root: &Pinned) -> Option<String> {
    let fsid = fstatfs(&root.dir).ok()?.filesystem_id();
    #[cfg(target_os = "macos")]
    let session = {
        use sysctl::{Ctl, Sysctl};
        Ctl::new("kern.bootsessionuuid").ok()?.value_string().ok()?
    };
    #[cfg(target_os = "linux")]
    let session = {
        use rustix::fs::{statx, AtFlags, StatxFlags};
        let boot = fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?;
        // Linux 6.8+ offers a per-boot non-recycled mount id. Older
        // kernels report the traditional id; also require fsid and inode.
        const UNIQUE: u32 = 0x4000; // STATX_MNT_ID_UNIQUE
        let mask = StatxFlags::from_bits_retain(UNIQUE) | StatxFlags::MNT_ID;
        let info = statx(&root.dir, "", AtFlags::EMPTY_PATH, mask).ok()?;
        let flags = info.stx_mask & mask.bits();
        if flags == 0 || boot.trim().is_empty() { return None; }
        format!("{}:{}:{}", boot.trim(), flags, info.stx_mnt_id)
    };
    if session.trim().is_empty() { return None; }
    Some(format!("{}:{fsid:?}", session.trim()))
}

impl Mount {
    pub fn label(&self) -> &str {
        // Derived, not stored separately: the label cannot misrepresent the chosen basename.
        self.path.file_name().and_then(|name| name.to_str()).unwrap_or("Mounted folder")
    }

    pub fn path(&self) -> &Path { &self.path }

    pub fn choose(
        path: &Path, progress: &AtomicUsize, cancel: &AtomicBool,
    ) -> Result<(Self, Snapshot), &'static str> {
        let root = open_selected(path, None).map_err(|_| RESELECT)?;
        if !valid_path(&root.path) {
            return Err("Choose a mounted folder with a supported name, not the startup root.");
        }
        let selected = Self {
            id: 0,
            path: root.path.clone(),
            directory: identity(&root.meta),
            volume: volume_id(&root).ok_or("Cannot verify this volume. Use Choose folder for a one-time scan.")?,
        };
        let snapshot = walk(Plan::plain(root, Scope::Folder), DEFAULT_INDEX_LIMIT, progress, cancel)
            .map_err(|_| RESELECT)?;
        Ok((selected, snapshot))
    }

    pub fn scan(&self, progress: &AtomicUsize, cancel: &AtomicBool) -> Result<Snapshot, &'static str> {
        let root = open_selected(&self.path, Some(self.directory)).map_err(|_| RESELECT)?;
        if root.path != self.path || volume_id(&root).as_ref() != Some(&self.volume) {
            return Err(RESELECT);
        }
        walk(Plan::plain(root, Scope::Folder), DEFAULT_INDEX_LIMIT, progress, cancel)
            .map_err(|_| RESELECT)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    version: u8,
    entries: Vec<Mount>,
}

impl Saved {
    fn valid(&self) -> bool {
        self.version == 1 && self.entries.len() <= LIMIT
            && self.entries.iter().enumerate().all(|(i, m)| {
                valid_path(&m.path) && !m.volume.is_empty() && m.volume.len() <= 256
                    && !m.volume.chars().any(char::is_control)
                    && !self.entries[..i].iter().any(|prev| prev.path == m.path)
            })
    }
}

pub struct Mounts {
    directory: PathBuf,
    data: Saved,
    next_id: usize,
    previous: Option<Vec<u8>>,
}

fn private(metadata: &fs::Metadata) -> bool {
    metadata.uid() == geteuid().as_raw() && metadata.mode() & 0o077 == 0
}

// Tauri's own app config directory may already exist with 0755 permissions.
// Never follow a replacement symlink or write through another user's directory.
fn check_config(folder: &Path) -> Result<(), &'static str> {
    let config = folder.parent().ok_or(UNAVAILABLE)?;
    match fs::symlink_metadata(config) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Ok(meta) if meta.is_dir() && meta.uid() == geteuid().as_raw()
            && meta.mode() & 0o022 == 0 => Ok(()),
        _ => Err(UNAVAILABLE),
    }
}

fn load(folder: &Path) -> Result<Option<Vec<u8>>, &'static str> {
    check_config(folder)?;
    match fs::symlink_metadata(folder) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_dir() && private(&meta) => {}
        _ => return Err(UNAVAILABLE),
    }
    let file = match OpenOptions::new().read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(folder.join(FILE_NAME))
    {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Ok(file) => file,
        _ => return Err(UNAVAILABLE),
    };
    let meta = file.metadata().map_err(|_| UNAVAILABLE)?;
    if !meta.is_file() || meta.nlink() != 1 || !private(&meta) || meta.len() > MAX_BYTES {
        return Err(UNAVAILABLE);
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 > MAX_BYTES { return Err(UNAVAILABLE); }
    Ok(Some(bytes))
}

impl Mounts {
    pub fn open(config: &Path) -> Result<Self, &'static str> {
        if !config.is_absolute() { return Err(UNAVAILABLE); }
        let directory = config.join("mounts");
        let previous = load(&directory)?;
        let mut data: Saved = match &previous {
            Some(bytes) => serde_json::from_slice(bytes).map_err(|_| UNAVAILABLE)?,
            None => Saved { version: 1, entries: vec![] },
        };
        if !data.valid() { return Err(UNAVAILABLE); }
        for (id, entry) in data.entries.iter_mut().enumerate() { entry.id = id; }
        Ok(Self { directory, next_id: data.entries.len(), data, previous })
    }

    pub fn entries(&self) -> &[Mount] { &self.data.entries }

    fn commit(&mut self, entries: Vec<Mount>) -> Result<(), &'static str> {
        let data = Saved { version: 1, entries };
        if !data.valid() { return Err(NOT_SAVED); }
        let bytes = serde_json::to_vec(&data).map_err(|_| NOT_SAVED)?;
        if bytes.len() as u64 > MAX_BYTES { return Err(NOT_SAVED); }

        check_config(&self.directory)?;
        DirBuilder::new().recursive(true).mode(0o700).create(&self.directory).map_err(|_| NOT_SAVED)?;
        let directory = OpenOptions::new().read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(&self.directory).map_err(|_| NOT_SAVED)?;
        // Serialize writers across app instances and reject stale edits so
        // an older window cannot silently resurrect a forgotten bookmark.
        directory.try_lock().map_err(|_| NOT_SAVED)?;
        if load(&self.directory)? != self.previous {
            return Err("The mount list changed on disk. Reopen Disk Atlas before editing it.");
        }
        let mut temp = tempfile::NamedTempFile::new_in(&self.directory).map_err(|_| NOT_SAVED)?;
        temp.write_all(&bytes).map_err(|_| NOT_SAVED)?;
        temp.as_file().sync_all().map_err(|_| NOT_SAVED)?;
        temp.persist(self.directory.join(FILE_NAME)).map_err(|_| NOT_SAVED)?;
        self.data = data;
        self.previous = Some(bytes);
        // The atomic rename already succeeded. A platform that does not
        // support directory fsync should not surface a false "not saved".
        let _ = directory.sync_all();
        Ok(())
    }

    pub fn remember(&mut self, mut selected: Mount) -> Result<(), &'static str> {
        let mut entries = self.data.entries.clone();
        if let Some(old) = entries.iter_mut().find(|m| m.path == selected.path) {
            selected.id = old.id;
            *old = selected;
        } else {
            if entries.len() >= LIMIT { return Err("Forget a saved mount before adding another."); }
            selected.id = self.next_id;
            entries.push(selected);
        }
        self.commit(entries)?;
        self.next_id += 1;
        Ok(())
    }

    pub fn forget(&mut self, id: usize) -> Result<Mount, &'static str> {
        let mut entries = self.data.entries.clone();
        let position = entries.iter().position(|m| m.id == id).ok_or("This mount is no longer saved.")?;
        let removed = entries.remove(position);
        self.commit(entries)?;
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    fn choose(path: &Path) -> Mount {
        Mount::choose(path, &AtomicUsize::new(0), &AtomicBool::new(false)).unwrap().0
    }

    #[test]
    fn restart_remembers_label_and_identity_then_forgets_while_offline() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join("app");
        let share = tmp.path().join("Lab 研究");
        fs::create_dir(&share).unwrap();
        fs::write(share.join("private-fixture"), b"x").unwrap();
        let mut book = Mounts::open(&config).unwrap();
        assert!(!config.exists(), "opening the list must not create config");
        book.remember(choose(&share)).unwrap();
        let file = book.directory.join(FILE_NAME);
        assert_eq!(fs::metadata(&book.directory).unwrap().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, 0o600);
        assert!(!fs::read_to_string(&file).unwrap().contains("private-fixture"));
        drop(book);
        let book = Mounts::open(&config).unwrap();
        assert_eq!(book.entries().len(), 1);
        let bookmark = &book.entries()[0];
        assert_eq!(bookmark.label(), "Lab 研究");
        let snapshot = bookmark.scan(&AtomicUsize::new(0), &AtomicBool::new(false)).unwrap();
        assert_eq!(snapshot.files, 1);
        fs::rename(&share, tmp.path().join("unmounted")).unwrap();
        let mut book = Mounts::open(&config).unwrap();
        let bookmark = &book.entries()[0];
        assert_eq!(bookmark.label(), "Lab 研究");
        let id = bookmark.id;
        assert_eq!(bookmark.scan(&AtomicUsize::new(0), &AtomicBool::new(false)).unwrap_err(), RESELECT);
        book.forget(id).unwrap();
        assert!(Mounts::open(&config).unwrap().entries().is_empty());
        assert!(!fs::read_to_string(file).unwrap().contains("Lab"));
    }

    #[test]
    fn refuses_replacement_until_explicit_reselection_and_checks_mount_generation() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join("app");
        let share = tmp.path().join("Share");
        fs::create_dir(&share).unwrap();
        let mut book = Mounts::open(&config).unwrap();
        book.remember(choose(&share)).unwrap();
        let mut book = Mounts::open(&config).unwrap();
        let bookmark = book.entries()[0].clone();
        let visited = AtomicUsize::new(0);
        let cancel = AtomicBool::new(false);
        // Same path/device/inode but a different mount incarnation must not pass.
        let mut recycled = bookmark.clone();
        recycled.volume.push_str("-different");
        assert_eq!(recycled.scan(&visited, &cancel).unwrap_err(), RESELECT);
        let elsewhere = tmp.path().join("elsewhere");
        fs::rename(&share, &elsewhere).unwrap();
        symlink(&elsewhere, &share).unwrap();
        assert_eq!(bookmark.scan(&visited, &cancel).unwrap_err(), RESELECT);
        fs::remove_file(&share).unwrap();
        fs::create_dir(&share).unwrap();
        assert_eq!(bookmark.scan(&visited, &cancel).unwrap_err(), RESELECT);
        fs::write(share.join("not-authorized-yet"), [0; 12]).unwrap();
        assert_eq!(bookmark.scan(&visited, &cancel).unwrap_err(), RESELECT);
        assert_eq!(visited.load(std::sync::atomic::Ordering::Relaxed), 0);
        book.remember(choose(&share)).unwrap();
        assert_eq!(book.entries().len(), 1);
        assert_eq!(book.entries()[0].id, bookmark.id);
        let reopened = Mounts::open(&config).unwrap();
        assert_eq!(reopened.entries()[0].scan(&visited, &cancel).unwrap().files, 1);
    }

    #[test]
    fn invalid_config_is_not_overwritten_and_unsafe_file_types_are_never_read() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join("config");
        let mut book = Mounts::open(&config).unwrap();
        let share = tmp.path().join("fixture");
        fs::create_dir(&share).unwrap();
        book.remember(choose(&share)).unwrap();
        let file = book.directory.join(FILE_NAME);
        let alias = tmp.path().join("alias-config");
        symlink(&config, &alias).unwrap();
        assert!(Mounts::open(&alias).is_err());
        let original = fs::read(&file).unwrap();
        let id = book.entries()[0].id;
        for bytes in [
            b"{".to_vec(), br#"{"version":2,"entries":[]}"#.to_vec(),
            br#"{"version":1,"entries":[],"unknown":true}"#.to_vec(),
            br#"{"version":1,"entries":[{"path":"/share/../folder","directory":[1,2],"volume":"id"}]}"#.to_vec(),
            vec![0; MAX_BYTES as usize + 1],
        ] {
            fs::write(&file, &bytes).unwrap();
            assert!(Mounts::open(&config).is_err());
            assert!(book.forget(id).is_err());
            assert_eq!(book.entries().len(), 1);
            assert_eq!(fs::read(&file).unwrap(), bytes);
        }
        fs::write(&file, &original).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(Mounts::open(&config).is_err());
        let target = tmp.path().join("unrelated");
        fs::rename(&file, &target).unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&target, &file).unwrap();
        assert!(Mounts::open(&config).is_err());
        assert!(book.forget(id).is_err());
        assert_eq!(fs::read(&target).unwrap(), original);
        assert_eq!(book.entries().len(), 1);
    }

    #[test]
    fn stale_window_cannot_restore_a_forgotten_mount_or_claim_a_failed_write() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join("cfg");
        let share = tmp.path().join("fixture");
        fs::create_dir(&share).unwrap();
        let mut first = Mounts::open(&config).unwrap();
        let selected = choose(&share);
        first.remember(selected.clone()).unwrap();
        let mut stale = Mounts::open(&config).unwrap();
        first.forget(0).unwrap();
        assert!(stale.remember(selected.clone()).is_err());
        assert!(Mounts::open(&config).unwrap().entries().is_empty());
        let missing = tmp.path().join("missing");
        let mut blocked = Mounts::open(&missing).unwrap();
        fs::write(&missing, b"not a config folder").unwrap();
        assert!(blocked.remember(selected).is_err());
        assert!(blocked.entries().is_empty());
    }

    #[test]
    fn bounded_list_allows_rebinding_at_capacity_but_never_accepts_duplicates_on_load() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join("cfg");
        let mut book = Mounts::open(&config).unwrap();
        let mut selected = choose(tmp.path());
        for i in 0..LIMIT {
            selected.path = tmp.path().join(i.to_string());
            book.remember(selected.clone()).unwrap();
        }
        book.remember(selected.clone()).unwrap();
        assert_eq!(book.entries().len(), LIMIT);
        selected.path = tmp.path().join("excess");
        assert!(book.remember(selected).is_err());
        assert_eq!(Mounts::open(&config).unwrap().entries().len(), LIMIT);
        let duplicate = vec![book.entries()[0].clone(), book.entries()[0].clone()];
        let bytes = serde_json::to_vec(&Saved {version: 1, entries: duplicate}).unwrap();
        fs::write(book.directory.join(FILE_NAME), bytes).unwrap();
        assert!(Mounts::open(&config).is_err());
        for invalid in ["", "/", "//path", "not-absolute", "/../etc", "/a//b", "/unsafe\0", "/a/./b"] {
            assert!(!valid_path(Path::new(invalid)));
        }
    }
}
