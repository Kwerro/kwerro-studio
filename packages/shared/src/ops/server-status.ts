// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';
import { RequestIdSchema } from '../browse/documents';

/** How often the server tab may poll status: never faster than every 2 seconds. */
export const statusPollSeconds = [0, 2, 5, 10, 30] as const;
export type StatusPollSeconds = (typeof statusPollSeconds)[number];

/** `serverStatus` of the server the connection reaches (a replica set's primary, or mongos). */
export const ServerStatusRequestSchema = z.strictObject({
  requestId: RequestIdSchema,
  connectionId: z.uuid(),
});
export type ServerStatusRequest = z.infer<typeof ServerStatusRequestSchema>;

export const ServerStatusResponseSchema = z.object({
  /** The reply as canonical Extended JSON, without the cluster's time fields. */
  status: z.string().max(8 * 1024 * 1024),
  at: z.iso.datetime(),
});
export type ServerStatusResponse = z.infer<typeof ServerStatusResponseSchema>;
