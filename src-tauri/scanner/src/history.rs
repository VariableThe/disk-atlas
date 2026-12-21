//! One private, versioned scan snapshot. Reads never go to the scanned location.
use super::{Completion, Kind, Scope, Snapshot, DEFAULT_INDEX_LIMIT, NAME_BYTES_LIMIT, WARNING_LIMIT};
use nix::{libc, unistd::geteuid};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, DirBuilder, File, Metadata, OpenOptions},
    io::{self, BufReader, BufWriter, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

const VERSION: u8 = 1;
const FILE_NAME: &str = "latest.json";
// The live scanner already limits index entries and name bytes. Bound the
// serialized index independently, including JSON escape expansion.
const MAX_BYTES: u64 = 128 * 1024 * 1024;
const MAX_PATH_BYTES: usize = 8 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Device,
    Home,
    Folder,
    Mount,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedScan {
    version: u8,
    pub source: Source,
    pub snapshot: Snapshot,
}

#[derive(Serialize)]
struct Save<'a> {
    version: u8,
    source: Source,
    snapshot: &'a Snapshot,
}

#[derive(Clone)]
pub struct History(PathBuf);

/// Reserve the cache before forgetting a bookmark, but don't decode it under
/// the desktop job lock. Holding the file and directory reservation means
/// a newer snapshot cannot be overwritten or mistaken for this one.
pub struct MountCleanup {
    directory: File,
    file: File,
    path: PathBuf,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid saved Disk Atlas scan")
}

fn current_user(metadata: &Metadata) -> bool {
    metadata.uid() == geteuid().as_raw()
}

fn private(metadata: &Metadata) -> bool {
    current_user(metadata) && metadata.mode() & 0o077 == 0
}

fn eligible(snapshot: &Snapshot) -> bool {
    matches!(snapshot.completion, Completion::Complete | Completion::Partial)
}

fn valid(source: Source, snapshot: &Snapshot) -> bool {
    let scope = match source {
        Source::Device => Scope::Device,
        Source::Home => Scope::Home,
        Source::Folder | Source::Mount => Scope::Folder,
    };
    let count = snapshot.nodes.len();
    if !eligible(snapshot)
        || snapshot.scope != scope
        || !snapshot.root.starts_with('/')
        || snapshot.root.len() > MAX_PATH_BYTES
        || count == 0
        || count > DEFAULT_INDEX_LIMIT
        || snapshot.nodes[0].parent.is_some()
        || snapshot.nodes[0].kind != Kind::Folder
        || snapshot.warnings.len() > WARNING_LIMIT
        || snapshot.warnings.iter().any(|w| w.node >= count || w.reason.len() > 256)
    {
        return false;
    }
    if snapshot.mac_privacy.as_ref().and_then(|mac| mac.home_node).is_some_and(|id| {
        (id == 0 && source != Source::Home)
            || snapshot.nodes.get(id).is_none_or(|node| node.kind != Kind::Folder)
    }) {
        return false;
    }
    let mut names = 0usize;
    snapshot.nodes.iter().enumerate().all(|(id, node)| {
        names = names.saturating_add(node.name.len());
        names <= NAME_BYTES_LIMIT + MAX_PATH_BYTES
            && node.anchor.as_ref().is_none_or(|p| p.starts_with('/') && p.len() <= MAX_PATH_BYTES)
            && (id == 0 || node.parent.is_some_and(|p| p < id && snapshot.nodes[p].kind == Kind::Folder))
    })
}

struct BoundedWriter<W>(W, u64);

impl<W: Write> Write for BoundedWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() as u64 > self.1 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "Saved scan exceeds its size limit"));
        }
        let written = self.0.write(bytes)?;
        self.1 -= written as u64;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

impl History {
    pub fn new(app_config: &Path) -> Option<Self> {
        app_config.is_absolute().then(|| Self(app_config.join("scan-history")))
    }

    fn directory(&self, create: bool) -> io::Result<Option<File>> {
        let parent = self.0.parent().ok_or_else(invalid)?;
        match fs::symlink_metadata(parent) {
            Ok(meta) if meta.is_dir() && current_user(&meta) && meta.mode() & 0o022 == 0 => {}
            Ok(_) => return Err(invalid()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        if create {
            DirBuilder::new().recursive(true).mode(0o700).create(&self.0)?;
        }
        let dir = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(&self.0)
        {
            Ok(dir) => dir,
            Err(e) if e.kind() == io::ErrorKind::NotFound && !create => return Ok(None),
            Err(e) => return Err(e),
        };
        if !private(&dir.metadata()?) {
            return Err(invalid());
        }
        Ok(Some(dir))
    }

    fn file(&self) -> io::Result<Option<File>> {
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.0.join(FILE_NAME))
        {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let meta = file.metadata()?;
        if !meta.is_file() || meta.nlink() != 1 || !private(&meta) {
            return Err(invalid());
        }
        Ok(Some(file))
    }

    fn decode(file: File) -> io::Result<SavedScan> {
        if file.metadata()?.len() > MAX_BYTES {
            return Err(invalid());
        }
        let saved: SavedScan = serde_json::from_reader(BufReader::new(file.take(MAX_BYTES + 1)))?;
        if saved.version != VERSION || !valid(saved.source, &saved.snapshot) {
            return Err(invalid());
        }
        Ok(saved)
    }

    pub fn load(&self) -> io::Result<Option<SavedScan>> {
        if self.directory(false)?.is_none() {
            return Ok(None);
        }
        self.file()?.map(Self::decode).transpose()
    }

    /// Incomplete attempts and write errors cannot replace the previous file.
    pub fn save(&self, source: Source, snapshot: &Snapshot) -> io::Result<bool> {
        if !eligible(snapshot) {
            return Ok(false);
        }
        if !valid(source, snapshot) {
            return Err(invalid());
        }
        let directory = self.directory(true)?.ok_or_else(invalid)?;
        directory.try_lock().map_err(io::Error::other)?;
        // Do not touch unexpected links, devices, or other users' files.
        let _ = self.file()?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.0)?;
        {
            let mut writer = BoundedWriter(BufWriter::new(temp.as_file_mut()), MAX_BYTES);
            serde_json::to_writer(&mut writer, &Save { version: VERSION, source, snapshot })?;
            writer.flush()?;
        }
        temp.as_file().sync_all()?;
        temp.persist(self.0.join(FILE_NAME))?;
        let _ = directory.sync_all();
        Ok(true)
    }

    /// Only removes the application's private file, never anything it indexes.
    pub fn clear(&self) -> io::Result<()> {
        let Some(directory) = self.directory(false)? else { return Ok(()) };
        directory.try_lock().map_err(io::Error::other)?;
        let Some(_file) = self.file()? else { return Ok(()) };
        fs::remove_file(self.0.join(FILE_NAME))?;
        let _ = directory.sync_all();
        Ok(())
    }

    pub fn prepare_mount_cleanup(&self) -> io::Result<Option<MountCleanup>> {
        let Some(directory) = self.directory(false)? else { return Ok(None) };
        directory.try_lock().map_err(io::Error::other)?;
        let Some(file) = self.file()? else { return Ok(None) };
        Ok(Some(MountCleanup { directory, file, path: self.0.join(FILE_NAME) }))
    }
}

impl MountCleanup {
    pub fn remove_if_for(self, mount: &Path) -> io::Result<()> {
        let saved = History::decode(self.file)?;
        if saved.source == Source::Mount && Path::new(&saved.snapshot.root) == mount {
            fs::remove_file(&self.path)?;
            let _ = self.directory.sync_all();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scan;
    use std::{
        os::unix::fs::{symlink, PermissionsExt},
        sync::atomic::{AtomicBool, AtomicUsize},
    };

    fn scan_fixture(source: &Path) -> Snapshot {
        scan(source, DEFAULT_INDEX_LIMIT, &AtomicUsize::new(0), &AtomicBool::new(false)).unwrap()
    }

    #[test]
    fn restores_real_index_without_opening_the_removed_source() {
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path().join("config");
        let source = temp.path().join("synthetic");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("fixture.mp4"), b"not part of the cache").unwrap();
        let snapshot = scan_fixture(&source);
        let history = History::new(&config).unwrap();
        assert!(history.load().unwrap().is_none());
        assert!(!config.exists());
        assert!(history.save(Source::Folder, &snapshot).unwrap());
        let file_path = history.0.join(FILE_NAME);
        assert_eq!(fs::metadata(&history.0).unwrap().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(&file_path).unwrap().mode() & 0o777, 0o600);
        assert!(!fs::read_to_string(&file_path).unwrap().contains("not part of the cache"));
        fs::rename(&source, temp.path().join("offline")).unwrap();

        let reopened = History::new(&config).unwrap().load().unwrap().unwrap();
        assert_eq!(reopened.source, Source::Folder);
        assert_eq!(reopened.snapshot.generated, snapshot.generated);
        assert_eq!(reopened.snapshot.files, 1);
        assert_eq!(reopened.snapshot.nodes[1].name, "fixture.mp4");
        assert_eq!(reopened.snapshot.root_identity, (0, 0), "do not persist inode information");
        history.clear().unwrap();
        assert!(history.load().unwrap().is_none());
        assert!(temp.path().join("offline/fixture.mp4").is_file());
    }

    #[test]
    fn a_cancelled_or_unusable_index_preserves_the_previous_file() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("synthetic");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("keep"), b"x").unwrap();
        let mut snapshot = scan_fixture(&source);
        let history = History::new(&temp.path().join("config")).unwrap();
        assert!(history.save(Source::Folder, &snapshot).unwrap());
        let file_path = history.0.join(FILE_NAME);
        let before = fs::read(&file_path).unwrap();
        for completion in [Completion::Cancelled, Completion::SafetyLimit] {
            snapshot.completion = completion;
            assert!(!history.save(Source::Folder, &snapshot).unwrap());
        }
        snapshot.completion = Completion::Complete;
        snapshot.nodes[1].parent = Some(1);
        assert!(history.save(Source::Folder, &snapshot).is_err());
        assert_eq!(fs::read(file_path).unwrap(), before);
    }

    #[test]
    fn invalid_versions_limits_and_permissions_are_not_loaded() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("synthetic");
        fs::create_dir(&source).unwrap();
        let snapshot = scan_fixture(&source);
        let history = History::new(&temp.path().join("config")).unwrap();
        history.save(Source::Folder, &snapshot).unwrap();
        let path = history.0.join(FILE_NAME);
        let raw = fs::read_to_string(&path).unwrap();
        fs::write(&path, raw.replacen("\"version\":1", "\"version\":2", 1)).unwrap();
        assert!(history.load().is_err());
        fs::write(&path, raw).unwrap();
        fs::set_permissions(&path, PermissionsExt::from_mode(0o644)).unwrap();
        assert!(history.load().is_err());
        assert!(history.save(Source::Folder, &snapshot).is_err());
        fs::set_permissions(&path, PermissionsExt::from_mode(0o600)).unwrap();
        OpenOptions::new().write(true).open(&path).unwrap().set_len(MAX_BYTES + 1).unwrap();
        assert!(history.load().is_err());
        history.clear().unwrap();
        assert!(history.load().unwrap().is_none());
        assert!(BoundedWriter(Vec::new(), 1).write_all(b"two").is_err());
    }

    #[test]
    fn history_never_reads_or_writes_a_symlink_target() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("synthetic");
        fs::create_dir(&source).unwrap();
        let snapshot = scan_fixture(&source);
        let history = History::new(&temp.path().join("config")).unwrap();
        history.save(Source::Folder, &snapshot).unwrap();
        history.clear().unwrap();
        let external = temp.path().join("other");
        fs::write(&external, b"keep").unwrap();
        fs::set_permissions(&external, PermissionsExt::from_mode(0o600)).unwrap();
        symlink(&external, history.0.join(FILE_NAME)).unwrap();
        assert!(history.load().is_err());
        assert!(history.save(Source::Folder, &snapshot).is_err());
        assert!(history.clear().is_err());
        assert_eq!(fs::read(external).unwrap(), b"keep");
    }

    #[test]
    fn forgetting_a_mount_purges_only_its_history_even_offline() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("mounted-share");
        fs::create_dir(&source).unwrap();
        let snapshot = scan_fixture(&source);
        let history = History::new(&temp.path().join("config")).unwrap();
        history.save(Source::Mount, &snapshot).unwrap();
        fs::rename(&source, temp.path().join("offline")).unwrap();
        let cleanup = history.prepare_mount_cleanup().unwrap().unwrap();
        assert!(history.save(Source::Mount, &snapshot).is_err(), "a newer snapshot cannot race cleanup");
        assert!(history.prepare_mount_cleanup().is_err(), "a second cleanup cannot race the first");
        cleanup.remove_if_for(Path::new("/a-different-share")).unwrap();
        assert!(history.load().unwrap().is_some());
        let cleanup = history.prepare_mount_cleanup().unwrap().unwrap();
        cleanup.remove_if_for(Path::new(&snapshot.root)).unwrap();
        assert!(history.load().unwrap().is_none());
    }

    #[test]
    fn reports_corrupt_mount_cleanup_and_allows_explicit_clear() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("mounted-share");
        fs::create_dir(&source).unwrap();
        let snapshot = scan_fixture(&source);
        let history = History::new(&temp.path().join("config")).unwrap();
        history.save(Source::Mount, &snapshot).unwrap();
        let path = history.0.join(FILE_NAME);
        fs::write(&path, b"invalid private snapshot").unwrap();
        let cleanup = history.prepare_mount_cleanup().unwrap().unwrap();
        assert!(cleanup.remove_if_for(Path::new(&snapshot.root)).is_err());
        assert_eq!(fs::read(path).unwrap(), b"invalid private snapshot");
        history.clear().unwrap();
        assert!(history.load().unwrap().is_none());
    }
}
