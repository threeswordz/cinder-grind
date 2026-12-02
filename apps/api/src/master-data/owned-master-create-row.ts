import { ownedMasterCreatePermissions } from '../authorization/owned-master-create-fixture';
import { masterInvalid, normalizeMasterCode, nullableMasterString, optionalMasterInteger, requiredMasterString } from './master-validation';

function exactRow(value: unknown, companyCode: string, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw masterInvalid('row', 'Invalid mapped row.');
  const row = value as Record<string, unknown>;
  const keys = ['companyCode', 'isActive', ...fields];
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key)) ||
      row.companyCode !== companyCode || row.isActive !== true) throw masterInvalid('row', 'Exact active scoped row required.');
  return row;
}
function exactString(row: Record<string, unknown>, field: string, limit: number): string {
  const value = requiredMasterString(row, field, limit);
  if (value !== row[field]) throw masterInvalid(field, 'Mapped string must already be canonical.');
  return value;
}
function exactCode(row: Record<string, unknown>, field: string, limit: number): string {
  const value = exactString(row, field, limit);
  if (normalizeMasterCode(value, field, limit) !== value) throw masterInvalid(field, 'Mapped code must already be canonical.');
  return value;
}
function exactNullable(row: Record<string, unknown>, field: string, limit: number): string | null {
  const value = nullableMasterString(row, field, limit);
  if (value === undefined || value !== row[field]) throw masterInvalid(field, 'Mapped nullable string must already be canonical.');
  return value;
}
export function parseOwnedMasterCreateRow(kind: string, value: unknown, companyCode: string) {
  switch (kind) {
    case 'customer': {
      const row = exactRow(value, companyCode, ['customerCode', 'customerName']);
      return { kind, permission: ownedMasterCreatePermissions.customer, data: {
        customerCode: exactCode(row, 'customerCode', 50), customerName: exactString(row, 'customerName', 200),
      } } as const;
    }
    case 'supplier': {
      const row = exactRow(value, companyCode, ['supplierCode', 'supplierName', 'shortName']);
      return { kind, permission: ownedMasterCreatePermissions.supplier, data: {
        supplierCode: exactCode(row, 'supplierCode', 50), supplierName: exactString(row, 'supplierName', 200),
        shortName: exactNullable(row, 'shortName', 100),
      } } as const;
    }
    case 'uom': {
      const row = exactRow(value, companyCode, ['uomCode', 'uomName', 'decimalPlaces']);
      const decimalPlaces = optionalMasterInteger(row, 'decimalPlaces', 0, 6);
      if (decimalPlaces === undefined) throw masterInvalid('decimalPlaces', 'Required.');
      return { kind, permission: ownedMasterCreatePermissions.uom, data: {
        uomCode: exactCode(row, 'uomCode', 30), uomName: exactString(row, 'uomName', 100), decimalPlaces,
      } } as const;
    }
    case 'material': {
      const row = exactRow(value, companyCode, ['materialCode', 'materialName', 'description', 'defaultUomCode', 'materialCategory']);
      return { kind, permission: ownedMasterCreatePermissions.material, data: {
        materialCode: exactCode(row, 'materialCode', 80), materialName: exactString(row, 'materialName', 200),
        description: exactNullable(row, 'description', 10000), defaultUomCode: exactCode(row, 'defaultUomCode', 30),
        materialCategory: exactNullable(row, 'materialCategory', 150),
      } } as const;
    }
    default: throw masterInvalid('kind', 'Canonical transaction writer is not admitted for this category.');
  }
}
