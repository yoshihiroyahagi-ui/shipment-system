import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { test } from 'node:test';
import { buildDeliveryHtmlFromPayload as render } from '../renderers/deliveryRenderer.js';

const A = {
  dest_id: 'DEST-A', dest_name: '架空倉庫', d_address1: '架空市1-2-3', d_address2: '第1棟',
  d_tel: '000-0000-1111', d_contact_person: '受入A'
};
const B = {
  dest_id: 'DEST-B', dest_name: '架空倉庫', d_address1: '架空市4-5-6', d_address2: '第2棟',
  d_tel: '000-0000-2222', d_contact_person: '受入B'
};
const shipment = {
  shipment_id: 'FAKE-1', job_no: 'DEMO-1', vehicle_type: '2T', eta: '2026-12-09',
  delivery_data: { remarks: ['到着前に連絡'] }
};
const line = {
  shipment_id: shipment.shipment_id, line_id: 'L-A', delivery_dest_id: A.dest_id, dests: A,
  delivery_fixed: '2026-12-09', delivery_fixed_time: '16:00:00', vehicle_type: '軽四ホロ'
};
const request = { shipment_id: shipment.shipment_id, transport_request_id: 'REQ', request_no: 'DEMO-1-A' };
const task = {
  ...request, transport_task_id: 'TASK-A', sort_no: 1, delivery_place_name: A.dest_name,
  delivery_address: '架空市1-2-3\n第1棟', vehicle_type: '軽四ホロ',
  delivery_date: '2026-12-09', delivery_time: '07:30:00',
  cargo_description: '手入力品名A <保護カバー>', quantity: 20, unit: 'CT',
  cargo_refs: [{ type: 'CONTAINER', id: 'DEMO-C' }], remarks: '荷受け前に受付へ'
};
const container = { shipment_id: shipment.shipment_id, container_no: 'DEMO-C', pcs: 20, pkg_unit: 'CT', gw: 200, cbm: 1.76 };
const tables = overrides => ({
  shipments: [shipment], shipment_lines: [line], shipment_items: [],
  shipment_containers: [container], master_codes: [], bicon_groups: [],
  transport_requests: [request], transport_tasks: [task], dests: [A, B], ...overrides
});

function db(fixture) {
  return { from(table) {
    assert.ok(Object.hasOwn(fixture, table), 'Unexpected lookup: ' + table);
    let rows = fixture[table].slice();
    const qb = {
      select: () => qb,
      eq(key, value) { rows = rows.filter(row => row[key] === value); return qb; },
      in(key, values) { assert.ok(values.length); rows = rows.filter(row => values.includes(row[key])); return qb; },
      order: () => qb,
      single: async () => ({ data: rows[0] || null, error: null }),
      maybeSingle: async () => ({ data: rows[0] || null, error: null }),
      then: (resolve, reject) => Promise.resolve({ data: rows, error: null }).then(resolve, reject)
    };
    return qb;
  } };
}

// Replace only the connector import. These are the real resolvers and renderer;
// no environment variables, network, production credentials or DB are loaded.
async function resolve(mode, fixture) {
  const filename = mode === 'normal' ? 'deliveryResolver.js' : 'advancedDeliveryResolver.js';
  const source = await readFile(new URL('../services/' + filename, import.meta.url), 'utf8');
  const importLine = "import { supabase } from '../lib/supabase.js';";
  assert.ok(source.startsWith(importLine));
  const isolated = source.replace(importLine, 'const supabase = globalThis.__deliveryDocTestDb;');
  globalThis.__deliveryDocTestDb = db(fixture);
  try {
    const module = await import('data:text/javascript;base64,' +
      Buffer.from(isolated + '\n// isolated ' + (++sequence)).toString('base64'));
    return await (mode === 'normal'
      ? module.resolveDeliveryPayload(shipment.shipment_id)
      : module.resolveAdvancedDeliveryPayload(shipment.shipment_id, request.transport_request_id));
  } finally {
    delete globalThis.__deliveryDocTestDb;
  }
}
let sequence = 0;
const section = html => html.match(/>配送先情報<\/div>[\s\S]*?<\/table>/)?.[0] || '';
const notes = html => html.match(/class="note-box">([\s\S]*?)<\/div>/)?.[1] || '';
const cells = html => [...section(html).matchAll(/<tr>\s*<td[\s\S]*?<\/tr>/g)]
  .map(row => [...row[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(cell => cell[1]));
async function savePreview(name, html) {
  if (!process.env.DELIVERY_PREVIEW_DIR) return;
  await mkdir(process.env.DELIVERY_PREVIEW_DIR, { recursive: true });
  await writeFile(process.env.DELIVERY_PREVIEW_DIR + '/' + name + '.html', html);
}

test('normal document reads authoritative product names, scoped to the inspected shipment', async () => {
  const html = render(await resolve('normal', tables({
    shipment_items: [
      { shipment_id: shipment.shipment_id, commodity: 'フィルター, 小型' },
      { shipment_id: shipment.shipment_id, commodity: 'フィルター, 小型' },
      { shipment_id: 'OTHER', commodity: '他案件の商品' }
    ],
    shipment_lines: [{ ...line, commodity: '旧来の品名', delivery_note: '朝の受入に注意' }]
  })));
  const [row] = cells(html);
  assert.equal(row[1], '16:00');
  assert.match(row[2], /000-0000-1111/);
  assert.equal(row[3], '軽四ホロ');
  assert.equal(row[4], 'フィルター, 小型');
  assert.doesNotMatch(html, /他案件の商品|旧来の品名/);
  assert.doesNotMatch(section(html), /朝の受入に注意/);
  assert.match(notes(html), /朝の受入に注意/);
  await savePreview('normal', html);
});

test('normal legacy product-only row is retained without duplicating the prior item', async () => {
  const html = render(await resolve('normal', tables({ shipment_lines: [
    { ...line, commodity: '旧品名A' },
    { shipment_id: shipment.shipment_id, line_id: 'L-extra', commodity: '旧品名B' }
  ] })));
  assert.equal(cells(html).length, 1);
  assert.equal(cells(html)[0][4], '旧品名A\n旧品名B');
});

test('normal multi-stop shipment product names are not represented as allocated to a stop', async () => {
  const html = render(await resolve('normal', tables({
    shipment_items: [{ shipment_id: shipment.shipment_id, commodity: '案件全体商品' }],
    shipment_lines: [line, { ...line, line_id: 'L-B', dests: B, delivery_dest_id: B.dest_id }]
  })));
  assert.equal(cells(html).length, 2);
  assert.ok(cells(html).every(row => !row[4].includes('案件全体商品')));
  assert.match(section(html), /品名（案件全体）[\s\S]*案件全体商品/);
  assert.equal(section(html).match(/案件全体商品/g)?.length, 1);
});

test('detailed document keeps entered product, exact contacts, vehicle, quantity and notes separate', async () => {
  const html = render(await resolve('advanced', tables({ shipment_items: [
    { shipment_id: shipment.shipment_id, commodity: '自動品名' }
  ] })));
  const [row] = cells(html);
  assert.equal(row[1], '07:30');
  assert.match(row[2], /架空市1-2-3[\s\S]*000-0000-1111[\s\S]*受入A/);
  assert.doesNotMatch(row[2], /軽四|荷受け前|000-0000-2222|受入B/);
  assert.equal(row[3], '軽四ホロ');
  assert.equal(row[4], '手入力品名A &lt;保護カバー&gt;');
  assert.equal(row[5], '20 CT');
  assert.doesNotMatch(section(html), /荷受け前|自動品名/);
  assert.equal(notes(html).match(/荷受け前に受付へ/g)?.length, 1);
  assert.match(notes(html), /到着前に連絡/);
  await savePreview('advanced', html);
});

test('detailed document leaves contacts blank for ambiguous or changed addresses', async () => {
  for (const [rows, address] of [
    [[A, { ...A, d_tel: '000-0000-9999' }, B], task.delivery_address],
    [[A, B], '架空市9-9-9']
  ]) {
    const html = render(await resolve('advanced', tables({
      dests: rows, transport_tasks: [{ ...task, delivery_address: address }]
    })));
    assert.doesNotMatch(cells(html)[0][2], /TEL:|受入A|受入B/);
  }
});

test('detailed legacy fallback works without shipment_items or a delivery-line cargo ref', async () => {
  const html = render(await resolve('advanced', tables({
    transport_tasks: [{ ...task, cargo_description: '' }],
    shipment_lines: [{ ...line, commodity: '旧品名C' }]
  })));
  assert.equal(cells(html)[0][4], '旧品名C');
});

test('detailed multiple tasks retain distinct destinations, phones, vehicle and scoped notes', async () => {
  const html = render(await resolve('advanced', tables({
    transport_tasks: [task, { ...task, transport_task_id: 'TASK-B', sort_no: 2,
      delivery_address: '架空市4-5-6\n第2棟', vehicle_type: '4t', cargo_description: '手入力品名B', remarks: '受付は北口' }]
  })));
  const [one, two] = cells(html);
  assert.match(one[2], /000-0000-1111/);
  assert.match(two[2], /000-0000-2222/);
  assert.doesNotMatch(two[2], /000-0000-1111/);
  assert.equal(two[3], '4t');
  assert.equal(two[4], '手入力品名B');
  assert.match(notes(html), /配送先 1（架空倉庫）: 荷受け前に受付へ/);
  assert.match(notes(html), /配送先 2（架空倉庫）: 受付は北口/);
});
