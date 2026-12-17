/*
 * Copyright 2019 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { mock, test } from 'node:test';
import assert from 'node:assert';

import { mkdirSync, promises as fs, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import * as setupGcloud from '@google-github-actions/setup-cloud-sdk';
import { TestToolCache } from '@google-github-actions/setup-cloud-sdk';
import * as core from '@actions/core';
import * as toolCache from '@actions/tool-cache';

import { hasGcloudGo, isAtLeastVersion, isGcloudGoSupportedPlatform, run } from '../src/main';

// These are mock data for github actions inputs, where camel case is expected.
const fakeInputs: { [key: string]: string } = {
  version: '999',
  project_id: 'test',
};

const defaultMocks = (
  m: typeof mock,
  overrideInputs?: Record<string, string>,
): Record<string, any> => {
  const inputs = Object.assign({}, fakeInputs, overrideInputs);
  return {
    startGroup: m.method(core, 'startGroup', () => {}),
    endGroup: m.method(core, 'endGroup', () => {}),
    group: m.method(core, 'group', () => {}),
    logDebug: m.method(core, 'debug', () => {}),
    logError: m.method(core, 'error', () => {}),
    logInfo: m.method(core, 'info', () => {}),
    logNotice: m.method(core, 'notice', () => {}),
    logWarning: m.method(core, 'warning', () => {}),
    exportVariable: m.method(core, 'exportVariable', () => {}),
    setSecret: m.method(core, 'setSecret', () => {}),
    addPath: m.method(core, 'addPath', () => {}),
    setOutput: m.method(core, 'setOutput', () => {}),
    setFailed: m.method(core, 'setFailed', (msg: string) => {
      throw new Error(msg);
    }),
    getBooleanInput: m.method(core, 'getBooleanInput', (name: string) => {
      return !!inputs[name];
    }),
    getMultilineInput: m.method(core, 'getMultilineInput', (name: string) => {
      return inputs[name];
    }),
    getInput: m.method(core, 'getInput', (name: string) => {
      return inputs[name];
    }),

    authenticateGcloudSDK: m.method(setupGcloud, 'authenticateGcloudSDK', () => {}),
    isAuthenticated: m.method(setupGcloud, 'isAuthenticated', () => {}),
    isInstalled: m.method(setupGcloud, 'isInstalled', () => {
      return true;
    }),
    installGcloudSDK: m.method(setupGcloud, 'installGcloudSDK', async () => {
      return '1.2.3';
    }),
    installComponent: m.method(setupGcloud, 'installComponent', () => {}),
    setProject: m.method(setupGcloud, 'setProject', () => {}),
    getLatestGcloudSDKVersion: m.method(setupGcloud, 'getLatestGcloudSDKVersion', () => {
      return '1.2.3';
    }),

    writeFile: m.method(fs, 'writeFile', () => {}),
  };
};

test('#run', { concurrency: true }, async (suite) => {
  const originalEnv = Object.assign({}, process.env);

  suite.beforeEach(async () => {
    delete process.env.CLOUDSDK_USE_GOCLOUD;
    await TestToolCache.start();
  });

  suite.afterEach(async () => {
    process.env = Object.assign({}, originalEnv);
    await TestToolCache.stop();
  });

  await suite.test('downloads when no version is provided', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '',
    });
    await run();

    assert.match(mocks.installGcloudSDK.mock.calls?.at(0)?.arguments?.at(0), /\d+\.\d+\.\d+/);
  });

  await suite.test('downloads when version is "latest"', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '',
    });
    await run();

    assert.match(mocks.installGcloudSDK.mock.calls?.at(0)?.arguments?.at(0), /\d+\.\d+\.\d+/);
  });

  await suite.test('downloads when version is not installed', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '5.6.7',
    });
    await run();

    assert.deepStrictEqual(mocks.installGcloudSDK.mock.calls?.at(0)?.arguments?.at(0), '5.6.7');
  });

  await suite.test('downloads when version constraint is not satisfied', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '>= 10.0.0',
    });
    await run();

    assert.deepStrictEqual(mocks.installGcloudSDK.mock.calls?.at(0)?.arguments?.at(0), '>= 10.0.0');
  });

  await suite.test(
    'downloads when a version is installed but the version constraint is not satisfied',
    async (t) => {
      const mocks = defaultMocks(t.mock, {
        version: '>= 10.0.0',
      });
      await installFakeGcloud('9.8.7');
      await run();

      assert.deepStrictEqual(
        mocks.installGcloudSDK.mock.calls?.at(0)?.arguments?.at(0),
        '>= 10.0.0',
      );
    },
  );

  await suite.test('does not download when version is installed', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '1.2.3',
    });
    await installFakeGcloud('1.2.3');
    await run();

    assert.deepStrictEqual(mocks.installGcloudSDK.mock.callCount(), 0);
  });

  await suite.test('does not download when a version constraint is satisfied', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '>= 1.0.0',
    });
    await installFakeGcloud('1.2.3');
    await run();

    assert.deepStrictEqual(mocks.installGcloudSDK.mock.callCount(), 0);
  });

  await suite.test('installs 1 additional component', async (t) => {
    const mocks = defaultMocks(t.mock, {
      install_components: 'beta',
    });
    await run();

    assert.deepStrictEqual(mocks.installComponent.mock.calls?.at(0)?.arguments?.at(0), ['beta']);
  });

  await suite.test('installs additional components', async (t) => {
    const mocks = defaultMocks(t.mock, {
      install_components: 'alpha, beta',
    });
    await run();

    assert.deepStrictEqual(mocks.installComponent.mock.calls?.at(0)?.arguments?.at(0), [
      'alpha',
      'beta',
    ]);
  });

  await suite.test('authenticates if GOOGLE_GHA_CREDS is set', async (t) => {
    const mocks = defaultMocks(t.mock, {
      install_components: 'alpha, beta',
    });

    process.env.GOOGLE_GHA_CREDS_PATH = '/foo/bar/path.json';

    await run();

    assert.deepStrictEqual(mocks.authenticateGcloudSDK.mock.callCount(), 1);
  });

  await suite.test('sets the project ID if provided', async (t) => {
    const mocks = defaultMocks(t.mock, {
      project_id: 'test',
    });
    await run();

    assert.deepStrictEqual(mocks.setProject.mock.calls?.at(0)?.arguments?.at(0), 'test');
  });

  await suite.test('does not set the project ID if not provided', async (t) => {
    const mocks = defaultMocks(t.mock, {
      project_id: '',
    });
    await run();

    assert.deepStrictEqual(mocks.setProject.mock.callCount(), 0);
  });

  await suite.test('installs gcloud-go by default for version >= 597.0.0', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '597.0.0',
    });
    await run();

    assert.deepStrictEqual(mocks.installComponent.mock.calls?.at(0)?.arguments?.at(0), [
      'gcloud-go',
    ]);
  });

  await suite.test(
    'installs user components and gcloud-go separately for version >= 597.0.0',
    async (t) => {
      const mocks = defaultMocks(t.mock, {
        version: '597.0.0',
        install_components: 'alpha, beta',
      });
      await run();

      assert.deepStrictEqual(mocks.installComponent.mock.callCount(), 2);
      assert.deepStrictEqual(mocks.installComponent.mock.calls?.at(0)?.arguments?.at(0), [
        'alpha',
        'beta',
      ]);
      assert.deepStrictEqual(mocks.installComponent.mock.calls?.at(1)?.arguments?.at(0), [
        'gcloud-go',
      ]);
    },
  );

  await suite.test(
    'does not reinstall gcloud-go when already listed in install_components',
    async (t) => {
      const mocks = defaultMocks(t.mock, {
        version: '597.0.0',
        install_components: 'alpha, gcloud-go, beta',
      });
      await run();

      assert.deepStrictEqual(mocks.installComponent.mock.callCount(), 1);
      assert.deepStrictEqual(mocks.installComponent.mock.calls?.at(0)?.arguments?.at(0), [
        'alpha',
        'gcloud-go',
        'beta',
      ]);
    },
  );

  await suite.test('warns and continues when automatic gcloud-go installation fails', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '597.0.0',
    });
    mocks.isAuthenticated.mock.mockImplementation(async () => true);
    mocks.installComponent.mock.mockImplementation(async () => {
      throw new Error('offline');
    });
    await run();

    const warnings = mocks.logWarning.mock.calls.map((call: { arguments: unknown[] }) =>
      String(call.arguments.at(0)),
    );
    assert.ok(
      warnings.some((msg: string) => /gcloud-go.*offline/.test(msg)),
      `expected gcloud-go warning, got: ${JSON.stringify(warnings)}`,
    );
  });

  await suite.test('fails when explicitly requested gcloud-go installation fails', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '597.0.0',
      install_components: 'gcloud-go',
    });
    mocks.installComponent.mock.mockImplementation(async () => {
      throw new Error('network error');
    });

    await assert.rejects(() => run(), /network error/);
  });

  await suite.test('does not install gcloud-go for version < 597.0.0', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '596.0.0',
    });
    await run();

    assert.deepStrictEqual(mocks.installComponent.mock.callCount(), 0);
  });

  await suite.test('does not install gcloud-go when skip_install is true', async (t) => {
    const mocks = defaultMocks(t.mock, {
      skip_install: 'true',
      version: '597.0.0',
    });
    await run();

    assert.deepStrictEqual(mocks.installComponent.mock.callCount(), 0);
  });

  await suite.test(
    'installs gcloud-go when version constraint resolves to >= 597.0.0',
    async (t) => {
      const sdkRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-gcloud-version-'));
      try {
        writeFileSync(path.join(sdkRoot, 'VERSION'), '597.0.0\n');
        const mocks = defaultMocks(t.mock, {
          version: '>= 363.0.0',
        });
        mocks.installGcloudSDK.mock.mockImplementation(async () => sdkRoot);
        await run();

        assert.deepStrictEqual(mocks.installComponent.mock.calls?.at(0)?.arguments?.at(0), [
          'gcloud-go',
        ]);
      } finally {
        await fs.rm(sdkRoot, { recursive: true, force: true });
      }
    },
  );

  await suite.test(
    'does not install gcloud-go when version constraint resolves to < 597.0.0',
    async (t) => {
      const sdkRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-gcloud-version-'));
      try {
        writeFileSync(path.join(sdkRoot, 'VERSION'), '596.0.0\n');
        const mocks = defaultMocks(t.mock, {
          version: '>= 363.0.0',
        });
        mocks.installGcloudSDK.mock.mockImplementation(async () => sdkRoot);
        await run();

        assert.deepStrictEqual(mocks.installComponent.mock.callCount(), 0);
      } finally {
        await fs.rm(sdkRoot, { recursive: true, force: true });
      }
    },
  );

  await suite.test(
    'skips gcloud-go on tool-cache hit when gocloud binary is already installed',
    async (t) => {
      const cachedDir = await installFakeGcloud('597.0.0');
      writeFileSync(path.join(cachedDir, 'VERSION'), '597.0.0\n');
      mkdirSync(path.join(cachedDir, 'bin'), { recursive: true });
      const binName = process.platform === 'win32' ? 'gocloud.exe' : 'gocloud';
      writeFileSync(path.join(cachedDir, 'bin', binName), 'binary');

      const mocks = defaultMocks(t.mock, {
        version: '>= 363.0.0',
      });
      await run();

      assert.deepStrictEqual(mocks.installGcloudSDK.mock.callCount(), 0);
      assert.deepStrictEqual(mocks.installComponent.mock.callCount(), 0);
    },
  );

  await suite.test(
    'skips gcloud-go when SDK ships native Go launcher directly as gcloud',
    async (t) => {
      const sdkRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-gcloud-native-'));
      try {
        writeFileSync(path.join(sdkRoot, 'VERSION'), '601.0.0\n');
        mkdirSync(path.join(sdkRoot, 'bin'), { recursive: true });
        if (process.platform === 'win32') {
          writeFileSync(path.join(sdkRoot, 'bin', 'gcloud.exe'), 'MZ');
        } else {
          writeFileSync(path.join(sdkRoot, 'bin', 'gcloud'), new Uint8Array([0x7f, 0x45, 0x4c]));
        }

        const mocks = defaultMocks(t.mock, {
          version: '601.0.0',
        });
        mocks.installGcloudSDK.mock.mockImplementation(async () => sdkRoot);
        await run();

        assert.deepStrictEqual(mocks.installComponent.mock.callCount(), 0);
      } finally {
        await fs.rm(sdkRoot, { recursive: true, force: true });
      }
    },
  );
});

test('#run CLOUDSDK_USE_GOCLOUD opt-out', async (suite) => {
  const originalEnv = Object.assign({}, process.env);

  suite.beforeEach(async () => {
    process.env.CLOUDSDK_USE_GOCLOUD = '0';
    await TestToolCache.start();
  });

  suite.afterEach(async () => {
    process.env = Object.assign({}, originalEnv);
    await TestToolCache.stop();
  });

  await suite.test('skips automatic gcloud-go installation', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '597.0.0',
    });
    await run();

    assert.deepStrictEqual(mocks.installComponent.mock.callCount(), 0);
  });

  await suite.test('still installs explicit install_components', async (t) => {
    const mocks = defaultMocks(t.mock, {
      version: '597.0.0',
      install_components: 'alpha',
    });
    await run();

    assert.deepStrictEqual(mocks.installComponent.mock.callCount(), 1);
    assert.deepStrictEqual(mocks.installComponent.mock.calls?.at(0)?.arguments?.at(0), ['alpha']);
  });
});

test('#hasGcloudGo', async () => {
  const sdkRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-gcloud-has-go-'));
  try {
    const binDir = path.join(sdkRoot, 'bin');
    mkdirSync(binDir, { recursive: true });

    assert.strictEqual(await hasGcloudGo(sdkRoot, 'linux'), false);
    assert.strictEqual(await hasGcloudGo(sdkRoot, 'win32'), false);

    writeFileSync(path.join(binDir, 'gcloud'), '#!/bin/sh\necho py\n');
    assert.strictEqual(await hasGcloudGo(sdkRoot, 'linux'), false);

    writeFileSync(path.join(binDir, 'gocloud'), 'binary');
    assert.strictEqual(await hasGcloudGo(sdkRoot, 'linux'), true);
    await fs.rm(path.join(binDir, 'gocloud'));

    writeFileSync(path.join(binDir, 'gcloud'), new Uint8Array([0x7f, 0x45, 0x4c, 0x46]));
    assert.strictEqual(await hasGcloudGo(sdkRoot, 'linux'), true);

    writeFileSync(path.join(binDir, 'gocloud.exe'), 'MZ');
    assert.strictEqual(await hasGcloudGo(sdkRoot, 'win32'), true);
    await fs.rm(path.join(binDir, 'gocloud.exe'));
    writeFileSync(path.join(binDir, 'gcloud.exe'), 'MZ');
    assert.strictEqual(await hasGcloudGo(sdkRoot, 'win32'), true);
  } finally {
    await fs.rm(sdkRoot, { recursive: true, force: true });
  }
});

test('#isAtLeastVersion', async () => {
  assert.strictEqual(isAtLeastVersion('597.0.0', '597.0.0'), true);
  assert.strictEqual(isAtLeastVersion('597.0.1', '597.0.0'), true);
  assert.strictEqual(isAtLeastVersion('598.0.0', '597.0.0'), true);
  assert.strictEqual(isAtLeastVersion('596.9.9', '597.0.0'), false);
  assert.strictEqual(isAtLeastVersion('>= 363.0.0', '597.0.0'), false);
  assert.strictEqual(isAtLeastVersion('999', '597.0.0'), false);
});

test('#isGcloudGoSupportedPlatform', async () => {
  assert.strictEqual(isGcloudGoSupportedPlatform('linux', 'x64'), true);
  assert.strictEqual(isGcloudGoSupportedPlatform('linux', 'arm64'), true);
  assert.strictEqual(isGcloudGoSupportedPlatform('darwin', 'x64'), true);
  assert.strictEqual(isGcloudGoSupportedPlatform('darwin', 'arm64'), true);
  assert.strictEqual(isGcloudGoSupportedPlatform('win32', 'x64'), true);
  assert.strictEqual(isGcloudGoSupportedPlatform('win32', 'arm64'), false);
  assert.strictEqual(isGcloudGoSupportedPlatform('linux', 'ia32'), false);
  assert.strictEqual(isGcloudGoSupportedPlatform('freebsd', 'x64'), false);
});

/**
 * installFakeGcloud puts a fake gcloud version into the temporary toolcache.
 * It's not actually gcloud and not actually executable.
 */
const installFakeGcloud = async (version: string): Promise<string> => {
  return await toolCache.cacheFile('action.yml', 'action.yml', 'gcloud', version);
};
