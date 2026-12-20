// Strict metadata for release CI. Does not fetch, publish or install anything.
import { createHash } from 'node:crypto';
import { appendFileSync, constants, readFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const ARCHIVE = 'Disk-Atlas-macos-arm64.zip';
export const REPO = 'VariableThe/disk-atlas';
const semver = '(?:0|[1-9][0-9]{0,7})';
const tagPattern = new RegExp('^v' + semver + '\\.' + semver + '\\.' + semver + '$');
const digestPattern = /^[0-9a-f]{64}$/;
function isDigest(value) { return typeof value === 'string' && value.length === 64 && digestPattern.test(value); }

export function versionFor(tag) {
  if (typeof tag !== 'string' || /[\r\n]/.test(tag) || !tagPattern.test(tag)) throw new Error('Expected an exact stable vX.Y.Z tag.');
  return tag.slice(1);
}
export function checkVersions(tag, versions) {
  const version = versionFor(tag);
  if (versions.length !== 4 || versions.some(v => v !== version)) {
    throw new Error('Release tag must match all four checked-in version fields.');
  }
  return version;
}
export function assetUrl(tag) {
  versionFor(tag);
  return 'https://github.com/' + REPO + '/releases/download/' + tag + '/' + ARCHIVE;
}
export function publishedArchive(release, tag) {
  versionFor(tag);
  if (release?.tag_name !== tag || release.draft !== false || release.prerelease !== false) {
    throw new Error('Expected a published release for the exact stable tag.');
  }
  const matches = release.assets?.filter(asset => asset.name === ARCHIVE) ?? [];
  const item = matches[0];
  if (matches.length !== 1 || item.state !== 'uploaded' || item.browser_download_url !== assetUrl(tag) ||
      !(Number.isSafeInteger(item.size) && item.size > 0 && item.size <= 300 * 1024 * 1024) ||
      typeof item.digest !== 'string' || !item.digest.startsWith('sha256:') || !isDigest(item.digest.slice(7))) {
    throw new Error('Missing or invalid expected Apple Silicon archive.');
  }
  const immutability = release.immutable === true ? 'immutable' : release.immutable === false ? 'mutable' : 'not confirmed';
  return { sha256: item.digest.slice(7), size: item.size, immutability };
}

// Use only for a reviewed cask PR, not an automatic source-to-tap fallback.
// The expected digest comes from the exact successful build before publication.
export function buildChecksum(contents) {
  const sha = contents.slice(0, 64);
  if (!isDigest(sha) || contents !== sha + '  ' + ARCHIVE + '\n') {
    throw new Error('Expected one archive checksum from the original successful build.');
  }
  return sha;
}
export async function manualCask(tag, release, expected, zip) {
  const asset = publishedArchive(release, tag);
  if (!isDigest(expected) || asset.sha256 !== expected) {
    throw new Error('The published digest does not match the independent build checksum.');
  }
  const file = await open(zip, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || metadata.size !== asset.size) throw new Error('Downloaded archive has an unexpected size or file type.');
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of file.createReadStream({autoClose:false})) {
      bytes += chunk.length;
      if (bytes > asset.size) throw new Error('Downloaded archive changed while checking it.');
      hash.update(chunk);
    }
    if (bytes !== asset.size || hash.digest('hex') !== expected) {
      throw new Error('Downloaded archive bytes do not match the original build checksum.');
    }
  } finally {
    await file.close();
  }
  return [
    'cask "disk-atlas" do',
    '  version "' + versionFor(tag) + '"',
    '  sha256 "' + expected + '"',
    '',
    '  url "https://github.com/VariableThe/disk-atlas/releases/download/v#{version}/Disk-Atlas-macos-arm64.zip"',
    '  name "Disk Atlas"',
    '  desc "Read-only disk usage explorer"',
    '  homepage "https://github.com/VariableThe/disk-atlas"',
    '',
    '  depends_on macos: :sequoia',
    '  depends_on arch: :arm64',
    '',
    '  app "Disk Atlas.app"',
    'end',
    '',
  ].join('\n');
}
export function releaseDue(tag, publishedTags) {
  const target = versionFor(tag).split('.').map(Number);
  return !publishedTags.some(prior => {
    if (!tagPattern.test(prior)) return false;
    const earlier = versionFor(prior).split('.').map(Number);
    for (let i = 0; i < earlier.length; i++) {
      if (earlier[i] !== target[i]) return earlier[i] > target[i];
    }
    return true;
  });
}
function readCargoVersion(file) {
  const packageSection = /^\[package\]\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
  return /^version\s*=\s*"([^"\r\n]+)"\s*$/m.exec(packageSection)?.[1] ?? '';
}
async function cli([command, tag, a, b, c]) {
  switch (command) {
    case 'validate': {
      const version = checkVersions(tag, [
        JSON.parse(readFileSync('package.json', 'utf8')).version,
        JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).version,
        readCargoVersion('src-tauri/Cargo.toml'),
        readCargoVersion('src-tauri/scanner/Cargo.toml'),
      ]);
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'version=' + version + '\n');
      else console.log(version);
      break;
    }
    case 'verify':
      console.log(JSON.stringify(publishedArchive(JSON.parse(readFileSync(a, 'utf8')), tag))); break;
    case 'manual-cask':
      process.stdout.write(await manualCask(tag, JSON.parse(readFileSync(a, 'utf8')), buildChecksum(readFileSync(b, 'utf8')), c)); break;
    case 'due':
      console.log(releaseDue(tag, readFileSync(a, 'utf8').split('\n'))); break;
    default: throw new Error('Unknown release operation.');
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await cli(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
