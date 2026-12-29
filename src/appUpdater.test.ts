import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareSemver,
  findLatestAndroidApkRelease,
  GITHUB_RELEASES_PAGE,
  normalizeVersionLabel,
  parseReleaseVersion,
} from './appUpdater.ts';

describe('appUpdater semver and independent Android release detection', () => {
  it('parses standard and platform-prefixed release tags cleanly', () => {
    assert.deepEqual(parseReleaseVersion('v1.0.2'), [1, 0, 2]);
    assert.deepEqual(parseReleaseVersion('android-v1.2.3'), [1, 2, 3]);
    assert.deepEqual(parseReleaseVersion('desktop-v2.0.0'), [2, 0, 0]);
    assert.equal(normalizeVersionLabel('android-v1.0.5'), '1.0.5');
    assert.ok(compareSemver('1.0.2', '1.0.1') > 0);
    assert.ok(compareSemver('1.1.0', '1.0.9') > 0);
    assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  });

  it('skips PC-only releases without APK assets and picks independent Android releases', () => {
    const releases = [
      {
        tag_name: 'v1.0.3',
        body: 'PC-only hotfix',
        html_url: `${GITHUB_RELEASES_PAGE}/tag/v1.0.3`,
        assets: [
          { name: 'XingYueNote_1.0.3_x64-setup.exe', browser_download_url: `${GITHUB_RELEASES_PAGE}/download/v1.0.3/setup.exe`, size: 12_000_000 },
          { name: 'latest.json', browser_download_url: `${GITHUB_RELEASES_PAGE}/download/v1.0.3/latest.json`, size: 1024 },
        ],
      },
      {
        tag_name: 'android-v1.0.2',
        body: 'Android sync optimization',
        html_url: `${GITHUB_RELEASES_PAGE}/tag/android-v1.0.2`,
        assets: [
          { name: 'xingyuenote-android-1.0.2.apk', browser_download_url: `${GITHUB_RELEASES_PAGE}/download/android-v1.0.2/app.apk`, size: 25_000_000 },
        ],
      },
      {
        tag_name: 'v1.0.4-beta.1',
        prerelease: true,
        assets: [
          { name: 'xingyuenote-beta.apk', browser_download_url: `${GITHUB_RELEASES_PAGE}/download/v1.0.4-beta.1/beta.apk`, size: 25_000_000 },
        ],
      },
    ];

    const result = findLatestAndroidApkRelease(releases, '1.0.0');
    assert.equal(result.available, true);
    assert.equal(result.version, '1.0.2');
    assert.equal(result.apkUrl, `${GITHUB_RELEASES_PAGE}/download/android-v1.0.2/app.apk`);

    const upToDate = findLatestAndroidApkRelease(releases, '1.0.2');
    assert.equal(upToDate.available, false);
  });
});
