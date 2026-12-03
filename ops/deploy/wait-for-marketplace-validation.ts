/*
 * Copyright 2026 Snyk Ltd.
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

import * as GalleryInterfaces from 'azure-devops-node-api/interfaces/GalleryInterfaces';

import { getExtensionInfo } from './lib/azure-devops';
import { marketplaceVersionStatus } from './lib/azure-devops/extension-status';
import { PollOptions, pollUntilReady, ProbeResult } from './lib/poll';

// Marketplace validation regularly outlasts the ~4 minutes tfx-cli waits, and
// a prod release cannot simply be re-run once semantic-release has tagged it.
const POLL_OPTIONS: PollOptions = {
  intervalMs: 30 * 1000,
  timeoutMs: 20 * 60 * 1000,
};

export async function waitForMarketplaceValidation(
  getMarketplaceExtension: () => Promise<
    GalleryInterfaces.PublishedExtension | undefined
  >,
  expectedVersion: string,
  options: PollOptions,
): Promise<void> {
  await pollUntilReady(
    'Marketplace validation',
    async (): Promise<ProbeResult> => {
      try {
        const extensionDetails = await getMarketplaceExtension();
        return marketplaceVersionStatus(extensionDetails, expectedVersion);
      } catch (err) {
        return {
          status: 'pending',
          detail: `could not read the Marketplace extension info: ${err.message}`,
        };
      }
    },
    options,
  );
}

async function main() {
  const publisherName = process.env.AZ_PUBLISHER || '';
  // warning: the Marketplace stuff calls this extensionId - the rest of the extension stuff calls it name
  const extensionName = process.env.AZ_EXTENSION_ID || '';
  const azToken = process.env.AZURE_DEVOPS_EXT_PAT || '';

  const expectedVersion = process.argv[2];
  if (!expectedVersion) {
    console.error('version must be passed in');
    process.exit(1);
  }

  console.log(
    `Waiting for the Marketplace to validate ${publisherName}.${extensionName} version ${expectedVersion}`,
  );

  await waitForMarketplaceValidation(
    () => getExtensionInfo(azToken, publisherName, extensionName),
    expectedVersion,
    POLL_OPTIONS,
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
