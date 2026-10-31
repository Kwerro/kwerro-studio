// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import type { BsonValue } from '@burrowly/core';
import { fieldRules, type FieldContext } from './field-rules';

const document: BsonValue = { type: 'document', fields: [] };
const array: BsonValue = { type: 'array', items: [] };
const number: BsonValue = { type: 'int32', value: '1' };

const rules = (overrides: Partial<FieldContext>) =>
  fieldRules({
    editInline: null,
    hasId: true,
    shardKey: [],
    path: ['a'],
    value: number,
    ...overrides,
  });

describe('fieldRules', () => {
  it('offers value, rename and remove on a field, and adding inside containers', () => {
    expect(rules({})).toEqual({
      editValue: null,
      rename: null,
      remove: null,
      addField: undefined,
      addItem: undefined,
    });
    expect(rules({ path: [], value: document })).toEqual({
      editValue: undefined,
      rename: undefined,
      remove: undefined,
      addField: null,
      addItem: undefined,
    });
    expect(rules({ path: ['a', 0], value: array })).toMatchObject({
      rename: undefined,
      addItem: null,
    });
  });

  it('leaves _id and shard key fields to other tools', () => {
    expect(rules({ path: ['_id'] }).editValue).toBe('edit.off.id');
    expect(rules({ path: ['_id', 'x'] }).remove).toBe('edit.off.id');
    expect(rules({ shardKey: ['region'], path: ['region'] }).editValue).toBe('edit.off.shardKey');
    expect(rules({ shardKey: ['a.b'], path: ['a', 'c'] }).editValue).toBe('edit.off.shardKey');
    expect(rules({ shardKey: null }).editValue).toBeNull();
    // Adding fields to the document itself stays possible.
    expect(rules({ shardKey: ['region'], path: [], value: document }).addField).toBeNull();
  });

  it('turns everything off when the result cannot be edited in place', () => {
    expect(rules({ editInline: 'edit.off.projected' }).editValue).toBe('edit.off.projected');
    expect(rules({ hasId: false, path: [], value: document }).addField).toBe('edit.off.noId');
  });
});
