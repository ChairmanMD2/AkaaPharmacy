import { describe, expect, it } from 'vitest';
import { buildImportRows, inferMapping, normaliseImportDate } from './importRows';

describe('source inventory import compatibility', () => {
  const header = [
    'ITEM NAME','QTY IN UNITS','BATCH NO','CATEGORY','UCP','USP','BOX PRICE',
    'CARTON PRICE','UNIT SIZE','UNIT QTY PER BOX','UNIT QTY PER CARTON',
    'EXPIRY DATE','DATE RECEIVED','SOLD PER',
  ];

  it('maps the pharmacy stock export columns', () => {
    const mapping = inferMapping(header);
    expect(mapping.name).toBe(0);
    expect(mapping.quantity).toBe(1);
    expect(mapping.batch_number).toBe(2);
    expect(mapping.category).toBe(3);
    expect(mapping.cost_price).toBe(4);
    expect(mapping.selling_price).toBe(5);
    expect(mapping.expiry_date).toBe(11);
    expect(mapping.date_received).toBe(12);
  });

  it('does not interpret 0/1 date placeholders as dates', () => {
    expect(normaliseImportDate('0')).toBe('');
    expect(normaliseImportDate('1')).toBe('');
    expect(normaliseImportDate('200')).toBe('');
    expect(normaliseImportDate('20261205')).toBe('2026-12-05');
  });

  it('rejects a batch row whose source export has no real expiry date', () => {
    const rows = buildImportRows([header, [
      '10% DEXTROSE WATER','0','1101029','INJECTIONS/DRIPS','170.00','220.00',
      '0.00','0.00','0.00','0.00','0','0','0','0',
    ]], true, inferMapping(header));
    expect(rows).toHaveLength(1);
    expect(rows[0].data.cost_price).toBe('170.00');
    expect(rows[0].data.selling_price).toBe('220.00');
    expect(rows[0].errors.join(' ')).toContain('expiry_date must be a real date');
  });

  it('allows catalogue-only rows with zero quantity and no batch', () => {
    const mapping = inferMapping(header);
    const rows = buildImportRows([header, [
      'CATALOGUE ITEM','0','','MEDICINES','100.00','150.00','0.00','0.00','0.00','0.00','0','0','0','0',
    ]], true, mapping);
    expect(rows).toHaveLength(1);
    expect(rows[0].errors).toHaveLength(0);
    expect(rows[0].data.quantity).toBe('0');
  });

  it('preserves pack/carton fields as extra metadata', () => {
    const rows = buildImportRows([header, [
      '101 SPLASH','3','IMPB1223','PERFUME','1,500.00','2,000.00',
      '0.00','0.00','0.00','0.00','1','0','0','0',
    ]], true, inferMapping(header));
    const extra = JSON.parse(rows[0].data.additional_fields);
    expect(rows[0].data.cost_price).toBe('1500.00');
    expect(rows[0].data.selling_price).toBe('2000.00');
    expect(extra['BOX PRICE']).toBe('0.00');
    expect(extra['UNIT QTY PER CARTON']).toBe('1');
    expect(extra['SOLD PER']).toBe('0');
  });
});
