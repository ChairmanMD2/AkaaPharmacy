/** Stock-import helpers. Pure functions are deliberately separated from the UI for testability. */
export const COLS = [
  'name','generic_name','category','nafdac_number','barcode','unit_type',
  'cost_price','selling_price','wholesale_price','reorder_level',
  'requires_prescription','batch_number','expiry_date','quantity','date_received',
] as const;
export const SAMPLE = [
  'Amoxicillin 500mg Capsules','Amoxicillin','Antibiotics','A4-1234','6151100012345',
  'Pack','1200','1800','1500','20','yes','BTX-2026A','2027-08-31','45','2026-12-01',
];
export type ImportField = typeof COLS[number];
export interface ImpRow { n: number; data: Record<string, string>; errors: string[] }
export type ImportMapping = Record<ImportField, number | null>;

export const FIELD_LABELS: Record<ImportField,string> = {
  name:'Item / medicine name',
  generic_name:'Generic name',
  category:'Category',
  nafdac_number:'NAFDAC number',
  barcode:'Barcode',
  unit_type:'Sales unit',
  cost_price:'Unit cost',
  selling_price:'Selling price',
  wholesale_price:'Wholesale price',
  reorder_level:'Reorder level',
  requires_prescription:'Prescription required',
  batch_number:'Batch number',
  expiry_date:'Expiry date',
  quantity:'Batch quantity',
  date_received:'Date received',
};

const ALIASES: Record<ImportField,string[]> = {
  name:['name','item name','drug name','product name','medicine name','description','item description'],
  generic_name:['generic name','generic','active ingredient'],
  category:['category','drug category','product category','class'],
  nafdac_number:['nafdac number','nafdac no','nafdac registration','registration number'],
  barcode:['barcode','bar code','ean','ean code','upc'],
  unit_type:['sales unit','sale unit','unit type','unit','packaging unit','selling unit','pack size'],
  cost_price:['unit cost','cost price','cost','purchase price','buying price','unit purchase price','ucp','unit cost price'],
  selling_price:['selling price','retail price','unit selling price','price','selling rate','usp','unit selling price usp'],
  wholesale_price:['wholesale price','wholesale rate','trade price'],
  reorder_level:['reorder level','reorder quantity','minimum stock','min stock'],
  requires_prescription:['requires prescription','prescription required','prescription only','rx'],
  batch_number:['batch number','batch no','batch','lot number','lot no','lot'],
  expiry_date:['expiry date','expiry','exp date','expiration date','date of expiry'],
  quantity:['quantity','qty','stock quantity','stock','closing stock','balance','available quantity','qty in units','quantity in units','qty units'],
  date_received:['date received','received date','date of receipt','received at','date stocked','stock received date'],
};

export function normaliseCell(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
}

export function normaliseHeader(v: unknown): string {
  return String(v ?? '').replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function inferMapping(header: string[]): ImportMapping {
  const normalized = header.map(normaliseHeader);
  const mapping = {} as ImportMapping;
  for (const field of COLS) {
    const aliases = ALIASES[field].map(normaliseHeader);
    const index = normalized.findIndex((value) => aliases.includes(value));
    mapping[field] = index >= 0 ? index : null;
  }
  // Avoid accidentally assigning the same source column to multiple destination fields.
  const used = new Set<number>();
  for (const field of COLS) {
    const index = mapping[field];
    if (index == null) continue;
    if (used.has(index)) mapping[field] = null;
    else used.add(index);
  }
  return mapping;
}

export function emptyMapping(): ImportMapping {
  return Object.fromEntries(COLS.map((field) => [field, null])) as ImportMapping;
}

export function normaliseImportDate(value: unknown): string {
  const text = normaliseCell(value);
  if (!text) return '';
  // The source export uses 0/1 as missing-date placeholders, not real dates.
  if (/^\d{1,4}(?:\.0+)?$/.test(text)) return '';
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const excelDays = Number(text);
    if (excelDays >= 20000 && excelDays <= 100000) return new Date(Date.UTC(1899,11,30)+excelDays*86400000).toISOString().slice(0,10);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const compact = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) {
    const year = Number(compact[1]), month = Number(compact[2]), day = Number(compact[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
      return [year, String(month).padStart(2,'0'), String(day).padStart(2,'0')].join('-');
    }
  }
  const numeric = text.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (numeric) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    const year = Number(numeric[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
      return [year, String(month).padStart(2,'0'), String(day).padStart(2,'0')].join('-');
    }
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? text : parsed.toISOString().slice(0,10);
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10) === value;
}

export function validateRow(n: number, data: Record<string, string>): ImpRow {
  const errors: string[] = [];
  if (!data.name) errors.push('Item name is required');
  for (const key of ['cost_price','selling_price','wholesale_price']) {
    if (data[key] && (!Number.isFinite(Number(data[key])) || Number(data[key]) < 0)) errors.push(`${key} must be a finite non-negative number`);
  }
  if (data.reorder_level && !/^\d+$/.test(data.reorder_level)) errors.push('reorder_level must be a whole number');
  if (data.requires_prescription && !/^(yes|no|y|n|true|false|1|0)$/i.test(data.requires_prescription)) errors.push('requires_prescription must be yes or no');
  if (data.quantity && !/^\d+$/.test(data.quantity)) errors.push('quantity must be a whole number');
  if (data.batch_number) {
    if (!isRealDate(data.expiry_date || '')) errors.push('expiry_date must be a real date (DD/MM/YYYY or YYYY-MM-DD)');
  } else if ((data.quantity && Number(data.quantity) > 0) || data.expiry_date || data.date_received) {
    errors.push('A batch number is required when positive quantity, expiry or date received is supplied');
  }
  if (data.date_received && !isRealDate(data.date_received)) errors.push('date_received must be a real date');
  return { n, data, errors };
}

export function buildImportRows(
  table: string[][],
  headerRow: boolean,
  mapping: ImportMapping,
): ImpRow[] {
  const firstDataRow = headerRow ? 1 : 0;
  const seen = new Set<string>();
  const output: ImpRow[] = [];
  table.slice(firstDataRow).forEach((source, index) => {
    const data: Record<string,string> = {};
    for (const field of COLS) {
      const column = mapping[field];
      const raw = column == null ? '' : normaliseCell(source[column]);
      data[field] = field === 'expiry_date' || field === 'date_received'
        ? normaliseImportDate(raw)
        : ['cost_price','selling_price','wholesale_price','reorder_level','quantity'].includes(field)
          ? raw.replace(/[₦,\s]/g, '')
          : raw;
    }
    const usedColumns = new Set(Object.values(mapping).filter((column): column is number => column !== null));
    const sourceLabels = headerRow ? table[0] : source.map((_, column) => `Column ${column+1}`);
    const additional: Record<string,string> = {};
    source.forEach((value,column)=>{
      const key = normaliseCell(sourceLabels[column]) || `Column ${column+1}`;
      const cell = normaliseCell(value);
      if (!usedColumns.has(column) && cell) additional[key] = cell;
    });
    if (Object.keys(additional).length) data.additional_fields = JSON.stringify(additional);
    if (Object.values(data).every((value) => !value)) return;
    const row = validateRow(index + firstDataRow + 1, data);
    const productKey = (data.barcode || data.name).trim().toLowerCase().replace(/\s+/g,' ');
    const duplicateKey = productKey + '|' + (data.batch_number || '<no-batch>').trim().toLowerCase();
    if (productKey && seen.has(duplicateKey)) row.errors.push('Duplicate product and batch combination in this file');
    else if (productKey) seen.add(duplicateKey);
    output.push(row);
  });
  return output;
}
