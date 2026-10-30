// SPDX-License-Identifier: GPL-3.0-or-later

import { fromIni, fromNodeProviderChain } from '@aws-sdk/credential-providers';
import type { AWSCredentialProvider, AWSCredentials } from 'mongodb';
import { awsCredentialSource } from '@burrowly/core';
import type { ConnectionAuth, ConnectionSecrets } from '@burrowly/shared';

/** The parts of the AWS SDK used here; tests pass fakes. */
export interface AwsSdk {
  fromNodeProviderChain: (init?: Record<string, unknown>) => AWSCredentialProvider;
  fromIni: (init: { profile: string }) => AWSCredentialProvider;
}

const defaultSdk: AwsSdk = { fromNodeProviderChain, fromIni };

/** Temporary credentials are fetched again this long before they expire. */
const REFRESH_MARGIN_MS = 5 * 60_000;

/**
 * Builds the `AWS_CREDENTIAL_PROVIDER` the driver calls for MONGODB-AWS. The
 * driver takes credentials only this way: never from the connection string.
 *
 * - `default`: the SDK's chain (environment, SSO cache, web identity, shared
 *   config and credentials files, ECS and EC2 roles).
 * - `profile`: one named profile from the shared files, including SSO and
 *   assume-role profiles. Environment credentials do not override it.
 * - `accessKeys`: the access key ID from the form with the saved secret key
 *   and optional session token.
 *
 * The result is cached until shortly before it expires, so checking it before
 * connecting does not cost a second lookup when the driver asks.
 */
export function createAwsCredentialProvider(
  auth: ConnectionAuth,
  secrets: ConnectionSecrets,
  sdk: AwsSdk = defaultSdk,
): AWSCredentialProvider {
  switch (awsCredentialSource(auth)) {
    case 'accessKeys': {
      const credentials: AWSCredentials = {
        accessKeyId: auth.username ?? '',
        secretAccessKey: secrets.password ?? '',
        ...(secrets.awsSessionToken ? { sessionToken: secrets.awsSessionToken } : {}),
      };
      return () => Promise.resolve(credentials);
    }
    case 'profile':
      return cached(sdk.fromIni({ profile: auth.aws?.profile ?? '' }));
    case 'default':
      return cached(sdk.fromNodeProviderChain());
  }
}

function cached(provider: AWSCredentialProvider): AWSCredentialProvider {
  let current: { promise: Promise<AWSCredentials>; refreshAt?: number } | undefined;
  return () => {
    if (!current || (current.refreshAt !== undefined && Date.now() >= current.refreshAt)) {
      const entry: { promise: Promise<AWSCredentials>; refreshAt?: number } = {
        promise: provider(),
      };
      current = entry;
      entry.promise.then(
        (credentials) => {
          if (credentials.expiration) {
            entry.refreshAt = credentials.expiration.getTime() - REFRESH_MARGIN_MS;
          }
        },
        () => {
          // A failed lookup is retried on the next call.
          if (current === entry) current = undefined;
        },
      );
    }
    return current.promise;
  };
}
