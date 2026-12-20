import test from 'node:test';
import assert from 'node:assert/strict';
import { ARCHIVE, assetUrl, checkVersions, publishedChecksum, releaseDue, versionFor } from '../scripts/release-metadata.mjs';

const SHA = 'a'.repeat(64);
function published(tag = 'v0.4.5') {
  return { tag_name: tag, draft: false, immutable: true, prerelease: false, assets: [
    { name: ARCHIVE, digest: 'sha256:' + SHA, state: 'uploaded', size: 8192, browser_download_url: assetUrl(tag) },
  ] };
}
test('only stable, precise version tags and matching project manifests can release', () => {
  assert.equal(checkVersions('v0.4.5', Array(4).fill('0.4.5')), '0.4.5');
  for (const bad of ['v01.2.3','v1.2.3-rc.1','v1.2.3+beta','1.2.3','v1.2.3/inner','v1.2.3\nx','v1.2.3\n']) {
    // Disallow even a trailing newline in a value passed across CI steps.
    assert.throws(() => versionFor(bad));
  }
  assert.throws(() => checkVersions('v0.4.5', ['0.4.5','0.4.5','0.4.4','0.4.5']));
});
test('new versions are proposed without repeat or downgrade', () => {
  assert(releaseDue('v0.4.5', []));
  assert(releaseDue('v0.4.10', ['v0.4.9','v0.4.10-beta']));
  assert(!releaseDue('v0.4.5', ['v0.4.5']));
  assert(!releaseDue('v1.19.99', ['v2.0.0']));
});
test('release verification rejects mutable, draft, prerelease, wrong and unpublished assets', () => {
  const tag = 'v0.4.5';
  assert.equal(publishedChecksum(published(), tag), SHA);
  for (const patch of [{draft:true},{immutable:false},{prerelease:true},{tag_name:'v0.4.4'}]) {
    assert.throws(() => publishedChecksum({...published(), ...patch}, tag));
  }
  for (const patch of [{state:'new'},{digest:'invalid'},{name:'Disk-Atlas-macos-x64.zip'},
    {browser_download_url:'https://github.com/VariableThe/disk-atlas/actions/runs/1/artifacts/1'},{size:0}]) {
    assert.throws(() => publishedChecksum({...published(), assets:[{...published().assets[0], ...patch}]}, tag));
  }
  assert.throws(() => publishedChecksum({...published(), assets:[published().assets[0],published().assets[0]]}, tag));
});
