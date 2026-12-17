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

import * as core from '@actions/core';
import * as toolCache from '@actions/tool-cache';
import {
  authenticateGcloudSDK,
  bestVersion,
  installComponent,
  installGcloudSDK,
  isAuthenticated,
  setProject,
} from '@google-github-actions/setup-cloud-sdk';
import {
  errorMessage,
  isPinnedToHead,
  pinnedToHeadWarning,
  parseBoolean,
  presence,
} from '@google-github-actions/actions-utils';
import { promises as fs } from 'fs';
import path from 'path';

const GCLOUD_GO_COMPONENT = 'gcloud-go';
const GCLOUD_GO_MIN_VERSION = '597.0.0';

function parseSemverTuple(version: string): [number, number, number] | undefined {
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    return undefined;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isAtLeastVersion(version: string, minVersion: string): boolean {
  const current = parseSemverTuple(version);
  const minimum = parseSemverTuple(minVersion);
  if (!current || !minimum) {
    return false;
  }
  for (let i = 0; i < 3; i++) {
    if (current[i] !== minimum[i]) {
      return current[i] > minimum[i];
    }
  }
  return true;
}

export function isGcloudGoSupportedPlatform(
  platform: string = process.platform,
  arch: string = process.arch,
): boolean {
  if (platform === 'linux' || platform === 'darwin') {
    return arch === 'x64' || arch === 'arm64';
  }
  if (platform === 'win32') {
    return arch === 'x64';
  }
  return false;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function hasGcloudGo(
  toolPath: string,
  platform: string = process.platform,
): Promise<boolean> {
  if (!toolPath) {
    return false;
  }
  const binDir = path.join(toolPath, 'bin');
  if (platform === 'win32') {
    return (
      (await fileExists(path.join(binDir, 'gocloud.exe'))) ||
      (await fileExists(path.join(binDir, 'gcloud.exe')))
    );
  }
  if (await fileExists(path.join(binDir, 'gocloud'))) {
    return true;
  }
  // Go-default releases ship the compiled binary directly at bin/gcloud.
  try {
    const handle = await fs.open(path.join(binDir, 'gcloud'), 'r');
    try {
      const header = new Uint8Array(2);
      const { bytesRead } = await handle.read(header, 0, 2, 0);
      return bytesRead === 2 && !(header[0] === 0x23 && header[1] === 0x21);
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

async function resolveInstalledVersion(
  toolPath: string,
  requestedVersion: string,
): Promise<string | undefined> {
  if (toolPath) {
    try {
      const versionFile = await fs.readFile(path.join(toolPath, 'VERSION'), 'utf8');
      const installedVersion = versionFile.trim();
      if (parseSemverTuple(installedVersion)) {
        return installedVersion;
      }
    } catch {
      // Fall back to requestedVersion when the SDK root has no VERSION file.
    }
  }
  return parseSemverTuple(requestedVersion) ? requestedVersion.trim() : undefined;
}

// Do not listen to the linter - this can NOT be rewritten as an ES6 import
// statement.
const { version: appVersion } = require('../package.json');

export async function run(): Promise<void> {
  // Note: unlike the other actions, we actually want to export this as a
  // persistent variable for future steps. Other actions should set process.env
  // or use stubEnv to only set metrics for the duration of the step.
  core.exportVariable('CLOUDSDK_METRICS_ENVIRONMENT', 'github-actions-setup-gcloud');
  core.exportVariable('CLOUDSDK_METRICS_ENVIRONMENT_VERSION', appVersion);

  process.env.CLOUDSDK_CORE_DISABLE_PROMPTS = '1';

  // Warn if pinned to HEAD
  if (isPinnedToHead()) {
    core.warning(pinnedToHeadWarning('v3'));
  }

  try {
    const skipInstall = parseBoolean(core.getInput('skip_install'));
    let version = presence(core.getInput('version'));
    const components = core.getInput('install_components');
    const projectId = core.getInput('project_id');
    const cache = parseBoolean(core.getInput('cache'));

    let toolPath = '';
    let installedVersion: string | undefined;
    if (skipInstall) {
      core.info(`Skipping installation ("skip_install" was true)`);
      if (version && version !== 'latest') {
        core.warning(`Ignoring "version" because "skip_install" was true!`);
      }

      if (components) {
        core.warning(
          `Installing custom components with the system-provided gcloud may fail. ` +
            `Set "skip_install" to false to install a managed version.`,
        );
      }
    } else {
      // Compute the version information. If the version was not specified,
      // accept any installed version. If the version was specified as "latest",
      // compute the latest version. Otherwise, accept the version/version
      // constraint as-is.
      if (!version) {
        core.debug(`version was unset, defaulting to any version`);
        version = '> 0.0.0';
      }
      if (version === 'latest') {
        core.debug(`resolving latest version`);
        version = await bestVersion('> 0.0.0');
        core.debug(`resolved latest version to ${version}`);
      }

      // Install the gcloud if not already present
      toolPath = toolCache.find('gcloud', version);
      if (toolPath !== '') {
        core.addPath(path.join(toolPath, 'bin'));
      } else {
        core.debug(`no version of gcloud matching "${version}" is installed`);
        toolPath = await installGcloudSDK(version, cache);
      }
      installedVersion = await resolveInstalledVersion(toolPath, version);
    }

    // Install additional components
    const userComponents = components
      ? components
          .split(',')
          .map((comp) => comp.trim())
          .filter(Boolean)
      : [];
    if (userComponents.length > 0) {
      await installComponent(userComponents);
    }

    // Wrappers on 597.0.0+ route to gcloud-go automatically unless
    // CLOUDSDK_USE_GOCLOUD=0.
    if (
      installedVersion &&
      isAtLeastVersion(installedVersion, GCLOUD_GO_MIN_VERSION) &&
      isGcloudGoSupportedPlatform() &&
      process.env.CLOUDSDK_USE_GOCLOUD !== '0' &&
      !userComponents.includes(GCLOUD_GO_COMPONENT) &&
      !(await hasGcloudGo(toolPath))
    ) {
      try {
        core.debug(`installing ${GCLOUD_GO_COMPONENT} component`);
        await installComponent([GCLOUD_GO_COMPONENT]);
      } catch (err) {
        core.warning(
          `Failed to install ${GCLOUD_GO_COMPONENT}; falling back to standard gcloud CLI: ` +
            `${errorMessage(err)}`,
        );
      }
    }

    // Authenticate - this comes from google-github-actions/auth
    const credFile = process.env.GOOGLE_GHA_CREDS_PATH;
    if (credFile) {
      await authenticateGcloudSDK(credFile);
      core.info('Successfully authenticated');
    } else {
      let authed;
      try {
        authed = await isAuthenticated();
      } catch {
        authed = false;
      }

      if (!authed) {
        core.warning(
          `The gcloud CLI is not authenticated (or it is not installed). ` +
            `Authenticate by adding the "google-github-actions/auth" step ` +
            `prior this one.`,
        );
      }
    }

    // Set the project ID, if given.
    if (projectId) {
      await setProject(projectId);
      core.info('Successfully set default project');
    }

    core.setOutput('version', version);
  } catch (err) {
    const msg = errorMessage(err);
    core.setFailed(`google-github-actions/setup-gcloud failed with: ${msg}`);
  }
}

if (require.main === module) {
  run();
}
