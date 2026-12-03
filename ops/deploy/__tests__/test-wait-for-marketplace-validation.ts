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

import { PollOptions } from '../lib/poll';
import { waitForMarketplaceValidation } from '../wait-for-marketplace-validation';

function published(
  version: string,
  details: Partial<GalleryInterfaces.ExtensionVersion> = {},
): GalleryInterfaces.PublishedExtension {
  return {
    versions: [{ version, ...details }],
  } as GalleryInterfaces.PublishedExtension;
}

const stillValidating = published('1.2.3');
const validated = published('1.2.3', {
  flags: GalleryInterfaces.ExtensionVersionFlags.Validated,
});

function testOptions(sleeps: number[]): PollOptions {
  let clock = 0;
  return {
    intervalMs: 1000,
    timeoutMs: 10000,
    now: () => clock,
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
      clock += milliseconds;
    },
    log: () => undefined,
  };
}

test('keeps waiting while the Marketplace is still validating the version', async () => {
  const sleeps: number[] = [];
  const getMarketplaceExtension = jest
    .fn()
    .mockResolvedValueOnce(published('1.2.2'))
    .mockResolvedValueOnce(stillValidating)
    .mockResolvedValue(validated);

  await waitForMarketplaceValidation(
    getMarketplaceExtension,
    '1.2.3',
    testOptions(sleeps),
  );

  expect(getMarketplaceExtension).toHaveBeenCalledTimes(3);
  expect(sleeps).toEqual([1000, 1000]);
});

test('fails with the Marketplace reason when the version is rejected', async () => {
  const rejected = published('1.2.3', {
    validationResultMessage: 'virus scan failed',
  });

  await expect(
    waitForMarketplaceValidation(
      async () => rejected,
      '1.2.3',
      testOptions([]),
    ),
  ).rejects.toThrow(
    'Marketplace validation failed: the Marketplace rejected version 1.2.3: virus scan failed',
  );
});

test('fails once the timeout elapses without the version being validated', async () => {
  await expect(
    waitForMarketplaceValidation(
      async () => stillValidating,
      '1.2.3',
      testOptions([]),
    ),
  ).rejects.toThrow(
    'Marketplace validation timed out after 10000ms. Last status: version 1.2.3 is uploaded but still being validated',
  );
});

test('keeps waiting when the Marketplace cannot be read', async () => {
  const getMarketplaceExtension = jest
    .fn()
    .mockRejectedValueOnce(new Error('503 Service Unavailable'))
    .mockResolvedValue(validated);

  await waitForMarketplaceValidation(
    getMarketplaceExtension,
    '1.2.3',
    testOptions([]),
  );

  expect(getMarketplaceExtension).toHaveBeenCalledTimes(2);
});
