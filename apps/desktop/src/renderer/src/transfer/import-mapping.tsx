// SPDX-License-Identifier: GPL-3.0-or-later

import { csvValueTypes, type CsvValueType } from '@burrowly/shared';
import { Button, Checkbox, Input, Select } from '@burrowly/ui';
import { moved, type FieldRow } from '../browse/export-fields';
import { t, type MessageKey } from '../i18n';
import { clashingRows, type ColumnRow } from './import-model';

const TYPE_NAMES: Record<CsvValueType, MessageKey> = {
  string: 'import.type.string',
  boolean: 'import.type.boolean',
  int32: 'import.type.int32',
  int64: 'import.type.int64',
  double: 'import.type.double',
  decimal128: 'import.type.decimal128',
  objectId: 'import.type.objectId',
  date: 'import.type.date',
  json: 'import.type.json',
};

function Clash({ shown }: { shown: boolean }) {
  if (!shown) return null;
  return (
    <p role="alert" className="text-sm text-danger">
      {t('import.fieldsClash')}
    </p>
  );
}

/** What each column of a CSV file becomes: skip it, name its field, choose its type. */
export function ColumnMapping({
  rows,
  onChange,
}: {
  rows: readonly ColumnRow[];
  onChange: (rows: ColumnRow[]) => void;
}) {
  const clashes = clashingRows(rows);
  const change = (column: number, update: Partial<ColumnRow>) => {
    onChange(rows.map((row) => (row.column === column ? { ...row, ...update } : row)));
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{t('import.columns')}</legend>
      <p className="text-xs text-muted">{t('import.columnsHint')}</p>
      <ul className="flex max-h-60 flex-col gap-1 overflow-y-auto">
        {rows.map(({ column, name, target, type, included }, at) => (
          <li key={column} className="flex items-center gap-2">
            <Checkbox
              label={name}
              className="min-w-0 flex-1 break-all"
              checked={included}
              onChange={(event) => change(column, { included: event.target.checked })}
            />
            <Input
              aria-label={t('import.fieldName', { field: name })}
              aria-invalid={clashes.has(at)}
              className="w-40"
              value={target}
              disabled={!included}
              onChange={(event) => change(column, { target: event.target.value })}
            />
            <Select
              aria-label={t('import.fieldType', { field: name })}
              className="w-36"
              value={type}
              disabled={!included}
              onChange={(event) => change(column, { type: event.target.value as CsvValueType })}
            >
              {csvValueTypes.map((value) => (
                <option key={value} value={value}>
                  {t(TYPE_NAMES[value])}
                </option>
              ))}
            </Select>
          </li>
        ))}
      </ul>
      <Clash shown={clashes.size > 0} />
    </fieldset>
  );
}

/** What happens to the fields of a JSON or BSON file: skip, rename, put in another order. */
export function FieldMapping({
  rows,
  onChange,
}: {
  rows: readonly FieldRow[];
  onChange: (rows: FieldRow[]) => void;
}) {
  const clashes = clashingRows(rows);
  const change = (source: string, update: Partial<FieldRow>) => {
    onChange(rows.map((row) => (row.source === source ? { ...row, ...update } : row)));
  };
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{t('import.fields')}</legend>
      <p className="text-xs text-muted">{t('import.fieldsHint')}</p>
      <ul className="flex max-h-60 flex-col gap-1 overflow-y-auto">
        {rows.map(({ source, target, included }, at) => (
          <li key={source} className="flex items-center gap-2">
            <Checkbox
              label={source}
              className="min-w-0 flex-1 break-all"
              checked={included}
              onChange={(event) => change(source, { included: event.target.checked })}
            />
            <Input
              aria-label={t('import.fieldName', { field: source })}
              aria-invalid={clashes.has(at)}
              className="w-40"
              value={target}
              disabled={!included}
              onChange={(event) => change(source, { target: event.target.value })}
            />
            <Button
              variant="secondary"
              aria-label={t('import.fieldUp', { field: source })}
              disabled={at === 0}
              onClick={() => onChange(moved(rows, at, -1))}
            >
              ↑
            </Button>
            <Button
              variant="secondary"
              aria-label={t('import.fieldDown', { field: source })}
              disabled={at === rows.length - 1}
              onClick={() => onChange(moved(rows, at, 1))}
            >
              ↓
            </Button>
          </li>
        ))}
      </ul>
      <Clash shown={clashes.size > 0} />
    </fieldset>
  );
}
