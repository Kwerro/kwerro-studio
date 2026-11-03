// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { Bulk, BulkFind } from './bulk';
import { Cursor } from './cursor';
import { Collection, Database } from './database';
import { Explainable } from './explain';
import { attachHelp, helpEntries, methodHelp, topicHelp, type HelpTopicName } from './help';
import { ReplicaSet, Sharding } from './replica';
import { Mongo, Session } from './session';
import { SHELL_TEXT } from './shell-text';
import { ChangeStream } from './watch';

/** The methods user code can call on an object: its class's, and its own. */
function methodsOf(type: { prototype: object }, instance?: object): string[] {
  const names = new Set<string>();
  for (const source of [type.prototype, instance ?? {}]) {
    for (const name of Object.getOwnPropertyNames(source)) {
      const value = Object.getOwnPropertyDescriptor(source, name)?.value as unknown;
      if (name !== 'constructor' && name !== 'help' && typeof value === 'function') names.add(name);
    }
  }
  return [...names].sort();
}

const database = new Database('app');
const CLASSES: Array<[HelpTopicName, { prototype: object }, object?]> = [
  ['database', Database],
  ['collection', Collection],
  ['cursor', Cursor],
  ['bulk', Bulk],
  ['bulkFind', BulkFind],
  ['explainable', Explainable],
  ['changeStream', ChangeStream],
  ['mongo', Mongo],
  ['session', Session],
  ['rs', ReplicaSet, new ReplicaSet(() => undefined)],
  ['sh', Sharding, new Sharding()],
];

describe('help', () => {
  it.each(CLASSES)(
    'has one entry for each %s method, and none for a method it lacks',
    (topic, type, instance) => {
      expect(Object.keys(helpEntries(topic)).sort()).toEqual(methodsOf(type, instance));
    },
  );

  it('shows a topic as text, one method a line, and one method on its own', () => {
    attachHelp(Collection, 'collection');
    const collection = database.getCollection('orders');
    const shown = (collection as unknown as { help(): { [SHELL_TEXT](): string } }).help();
    const text = shown[SHELL_TEXT]();
    expect(text.split('\n')[0]).toBe('Collection methods (db.<collection>.…)');
    expect(text).toMatch(/^ {2}find\(filter\?, projection\?, options\?\) +A cursor over/m);
    const find = (collection.find as unknown as { help(): { [SHELL_TEXT](): string } }).help();
    expect(find[SHELL_TEXT]().split('\n')).toHaveLength(2);
    expect(methodHelp('collection', 'nope')[SHELL_TEXT]()).toBe(
      'Collection methods (db.<collection>.…)',
    );
  });

  it('says which helpers change the deployment, and refuses them', () => {
    const rs = new ReplicaSet(() => undefined);
    expect(() => (rs as unknown as { add(host: string): void }).add('h:1')).toThrow(
      'rs.add() changes the deployment',
    );
    expect(topicHelp('sh')[SHELL_TEXT]()).toMatch(
      /shardCollection\(namespace, key\) +Changes the deployment/,
    );
  });
});
