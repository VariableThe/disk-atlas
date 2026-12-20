import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARCHIVE, assetUrl, buildChecksum, checkVersions, manualCask, publishedArchive, releaseDue, versionFor } from '../scripts/release-metadata.mjs';

const SHA = 'a'.repeat(64);
function published(tag = 'v0.4.5', digest = SHA, size = 8192) {
  return { tag_name: tag, draft: false, immutable: true, prerelease: false, assets: [
    { name: ARCHIVE, digest: 'sha256:' + digest, state: 'uploaded', size, browser_download_url: assetUrl(tag) },
  ] };
}
test('only stable, precise version tags and matching project manifests can release', () => {
  assert.equal(checkVersions('v0.4.5', Array(4).fill('0.4.5')), '0.4.5');
  for (const bad of ['v01.2.3','v1.2.3-rc.1','v1.2.3+beta','1.2.3','v1.2.3/inner','v1.2.3\nx','v1.2.3\n']) {
    assert.throws(() => versionFor(bad));
  }
  assert.throws(() => checkVersions('v0.4.5', ['0.4.5','0.4.5','0.4.4','0.4.5']));
});
test('new versions release without repeating or downgrading', () => {
  assert(releaseDue('v0.4.5', []));
  assert(releaseDue('v0.4.10', ['v0.4.9','v0.4.10-beta']));
  assert(!releaseDue('v0.4.5', ['v0.4.5']));
  assert(!releaseDue('v1.19.99', ['v2.0.0']));
});
test('source release verification reports protection without treating it as an asset digest', () => {
  const tag = 'v0.4.5';
  assert.deepEqual(publishedArchive(published(), tag), {sha256:SHA,size:8192,immutability:'immutable'});
  assert.deepEqual(publishedArchive({...published(),immutable:false}, tag), {sha256:SHA,size:8192,immutability:'mutable'});
  assert.equal(publishedArchive({...published(),immutable:undefined}, tag).immutability, 'not confirmed');
  assert.equal(publishedArchive({...published(),immutable:'true'}, tag).immutability, 'not confirmed');
});
test('clear immutability information does not excuse draft, wrong or unpublished assets', () => {
  const tag = 'v0.4.5';
  for (const patch of [{draft:true},{prerelease:true},{tag_name:'v0.4.4'}]) {
    assert.throws(() => publishedArchive({...published(), ...patch}, tag));
  }
  for (const patch of [{state:'new'},{digest:'invalid'},{name:'Disk-Atlas-macos-x64.zip'},
    {browser_download_url:'https://github.com/VariableThe/disk-atlas/actions/runs/1/artifacts/1'},{size:0},
    {digest:'sha256:' + SHA + '\n'}]) {
    assert.throws(() => publishedArchive({...published(), assets:[{...published().assets[0], ...patch}]}, tag));
  }
  assert.throws(() => publishedArchive({...published(), assets:[published().assets[0],published().assets[0]]}, tag));
});
test('manual cask requires an independent checksum and agrees with the fetched exact bytes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'disk-atlas-manual-test-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const zip = join(dir, ARCHIVE), tag = 'v0.4.5';
  const body = Buffer.from('synthetic package fixture');
  const digest = createHash('sha256').update(body).digest('hex');
  const release = {...published(tag, digest, body.length), immutable:false};
  await writeFile(zip, body);
  const checksums = digest + '  ' + ARCHIVE + '\n';
  const expected = buildChecksum(checksums);
  const text = await manualCask(tag, release, expected, zip);
  assert.match(text, /\bapp "Disk Atlas.app"/);
  assert.match(text, /depends_on arch: :arm64/);
  assert(text.includes('sha256 "' + expected + '"'));
  assert(text.includes('/releases/download/v#{version}/' + ARCHIVE));
  assert.doesNotMatch(text, /postflight|zap|quarantine|system_command/);
  assert.throws(() => buildChecksum(checksums + checksums));
  assert.throws(() => buildChecksum(checksums.replace(ARCHIVE,'other.zip')));
  await assert.rejects(manualCask(tag, release, SHA, zip), /independent build checksum/);
  await assert.rejects(manualCask(tag, {...release,prerelease:true}, expected, zip), /exact stable tag/);
  const alias = join(dir, 'alias.zip');
  await symlink(zip, alias);
  await assert.rejects(manualCask(tag, release, expected, alias));
  await writeFile(zip, Buffer.alloc(body.length, 0));
  await assert.rejects(manualCask(tag, release, expected, zip), /bytes do not match/);
});
