import test from 'node:test';
import assert from 'node:assert/strict';
import { getItemAvailabilityBadge, isItemLowStock } from './itemCapabilities';

test('non-stocked item types are never flagged as low stock', () => {
  assert.equal(isItemLowStock('printed_product', 0, 0, 0), false);
  assert.equal(isItemLowStock('printing_service', 0, 0, 10), false);
  assert.equal(isItemLowStock('printed_product', 0, 0, 5, false), false);
});

test('stocked items with zero or negative on-hand are always low stock even without reorder point', () => {
  assert.equal(isItemLowStock('raw_material', 0, 0, 0), true);
  assert.equal(isItemLowStock('stationery', 0, 0, 0), true);
  assert.equal(isItemLowStock('raw_material', -5, 0, 10), true);
  assert.equal(getItemAvailabilityBadge('raw_material', 0, 0, 0).label, 'Out of Stock');
});

test('stocked items compare available (onHand - reserved) against positive reorderPoint', () => {
  assert.equal(isItemLowStock('raw_material', 100, 0, 100), true);
  assert.equal(isItemLowStock('raw_material', 101, 0, 100), false);
  assert.equal(isItemLowStock('raw_material', 120, 25, 100), true);
  assert.equal(isItemLowStock('raw_material', 120, 15, 100), false);
  assert.equal(isItemLowStock('stationery', 10, 0, 0), false);
  assert.equal(getItemAvailabilityBadge('raw_material', 120, 25, 100).label, 'Low Stock · Reorder');
  assert.equal(getItemAvailabilityBadge('raw_material', 120, 15, 100).label, 'In Stock');
});
