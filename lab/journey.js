import assert from 'node:assert/strict';
import {compareOffers} from './competition.js';

const marked = (page, key, value) => page.locator('[data-' + key + (value ? '="' + value + '"' : '') + ']');

async function tap(page, key, value) {
  await marked(page, key, value).click();
}

async function result(page, command, target, status = 201) {
  const wait = page.waitForResponse(reply => reply.url().endsWith('/api/actions/' + command));
  await target.click();
  const response = await wait;
  assert.equal(response.status(), status, await response.text());
  const body = await response.json();
  const pattern = status < 300 ? /办理已确认|原办理结果/u : /已满|更新|过期|无法/u;
  await page.getByRole('status').filter({hasText: pattern}).waitFor();
  return body;
}

async function retrieve(page, id) {
  await page.getByRole('button', {name: '找回预约卡'}).click();
  await page.getByLabel('到场代码').fill(id);
  await page.getByRole('button', {name: '查找预约'}).click();
  await marked(page, 'code', id).waitFor();
}

async function move(page, reserved) {
  await tap(page, 'move');
  assert.equal(await marked(page, 'slot', 'grove-b').isDisabled(), true);
  const receipt = await result(page, 'move', marked(page, 'slot', 'grove-c'));
  assert.equal(receipt.ticket.key, reserved.key);
  assert.equal(receipt.ticket.revision, 1);
  assert.equal(receipt.ticket.slot, 'grove-c');
  return receipt.ticket;
}

async function advance(page, minute = '08:22') {
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'desk', 'grove').waitFor();
  await page.getByLabel('推进演示时钟').fill(minute);
  const response = await result(page, 'advance', marked(page, 'clock'));
  assert.equal(response.now, Number(minute.slice(0, 2)) * 60 + Number(minute.slice(3)));
  return response.now;
}

async function lostArrival(page) {
  let first;
  await page.route('**/api/actions/arrive', async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 201);
    first = await response.json();
    await route.abort('failed');
  }, {times: 1});
  await tap(page, 'arrive');
  const resume = page.getByRole('button', {name: '确认刚才的操作'});
  await resume.waitFor();
  const restored = await result(page, 'arrive', resume, 200);
  assert.deepEqual(restored, {...first, reused: true});
  return restored.ticket;
}

async function downloadReport(page) {
  const trigger = page.waitForEvent('download');
  await page.getByRole('link', {name: '下载本班小结'}).click();
  const file = await trigger;
  const input = await file.createReadStream();
  const parts = [];
  for await (const piece of input) parts.push(piece);
  assert.equal(file.suggestedFilename(), 'grove-c.txt');
  return Buffer.concat(parts).toString('utf8');
}

async function takeOther(client, origin, slot = 'grove-c') {
  const response = await client.post(origin + '/api/actions/book', {
    headers: {'x-operation': 'competing-worker-' + slot},
    data: {role: 'parcel', slot},
  });
  assert.equal(response.status(), 201);
  return (await response.json()).ticket;
}

async function assistArrive(page, key) {
  await page.getByRole('button', {name: '现场工作台'}).click();
  await tap(page, 'assist');
  await page.getByLabel('到场代码').fill(key);
  await page.getByRole('button', {name: '核对票证'}).click();
  return (await result(page, 'arrive', marked(page, 'assist-arrive'))).ticket;
}

async function assistInspect(page, key) {
  await tap(page, 'assist');
  await page.getByLabel('到场代码').fill(key);
  await page.getByRole('button', {name: '核对票证'}).click();
  await marked(page, 'assist-state').waitFor();
}

async function assistReturn(page, key) {
  await tap(page, 'assist');
  await page.getByLabel('到场代码').fill(key);
  await page.getByRole('button', {name: '核对票证'}).click();
  await marked(page, 'assist-return').waitFor();
}

export async function walk(page, monitor, origin) {
  const direct = async (operation, data, key) => {
    const response = await page.request.post(origin + '/api/actions/' + operation, {
      headers: {'x-operation': key}, data,
    });
    assert.equal(response.status(), 201, await response.text());
    return (await response.json()).ticket;
  };

  await page.goto(origin, {waitUntil: 'load'});
  await marked(page, 'site', 'grove').waitFor();
  const initial = await monitor.metrics();
  const competition = await compareOffers(page, origin, monitor);
  monitor.boundary('choice');
  await tap(page, 'site', 'grove');
  await marked(page, 'calendar', 'grove').waitFor();
  const role = page.getByLabel('岗位');
  await role.selectOption('driver');
  await tap(page, 'filter');
  await page.getByText('与岗位不匹配').first().waitFor();
  assert.equal(await marked(page, 'slot', 'grove-b').isDisabled(), true);
  await role.selectOption('parcel');
  await tap(page, 'filter');
  await marked(page, 'slot', 'grove-b').waitFor();

  monitor.boundary('booking');
  const reserved = (await result(page, 'book', marked(page, 'slot', 'grove-b'))).ticket;
  assert.equal(reserved.state, 'booked');
  assert.equal(await marked(page, 'arrive').isDisabled(), true);
  monitor.boundary('move');
  const moved = await move(page, reserved);
  const other = await takeOther(page.request, origin);
  assert.notEqual(other.key, moved.key);
  // 后续演练需要更多同站号码：再备两张 grove-d 的票（容量 3）。
  const third = await direct('book', {role: 'parcel', slot: 'grove-d'}, 'seed-third-ticket');
  const fourth = await direct('book', {role: 'parcel', slot: 'grove-d'}, 'seed-fourth-ticket');

  monitor.boundary('shift');
  await advance(page, '08:22');
  await retrieve(page, moved.key);
  const first = await lostArrival(page);
  assert.equal(first.number, 1);
  const second = await assistArrive(page, other.key);
  assert.equal(second.number, 2);
  // 多人签到：第三、第四位经 API 签到，号码须单调递增。
  await advance(page, '08:50');
  const thirdArrived = await direct('arrive', {key: third.key, revision: 0, station: 'grove'}, 'arrive-third');
  const fourthArrived = await direct('arrive', {key: fourth.key, revision: 0, station: 'grove'}, 'arrive-fourth');
  assert.deepEqual([thirdArrived.number, fourthArrived.number], [3, 4]);

  monitor.boundary('queue');
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'call', '2').waitFor();
  assert.equal(await marked(page, 'call', '2').isDisabled(), true);
  await result(page, 'call', marked(page, 'call', '1'));
  assert.equal(await marked(page, 'call', '2').isDisabled(), true);

  // 1 号过号暂挂：窗口立刻放行，2 号可叫。
  const parked = (await result(page, 'park', marked(page, 'park', '1'))).ticket;
  assert.equal(parked.state, 'parked');
  assert.equal(parked.number, 1);
  await marked(page, 'queue', 'held').waitFor();
  assert.equal(await marked(page, 'call', '2').isEnabled(), true);
  await result(page, 'call', marked(page, 'call', '2'));

  // 回场复排：2 号仍在受理，等候区队首为 3 号，1 号须排在 3 号之后、4 号之前。
  await retrieve(page, moved.key);
  await marked(page, 'stage', 'parked').waitFor();
  const returned = (await result(page, 'return', marked(page, 'return'))).ticket;
  assert.equal(returned.state, 'queued');
  assert.equal(returned.number, 1);
  await marked(page, 'ahead', '2').waitFor();
  // 工作台叫号顺序：3 -> 1 -> 4（1 号回场只让队首 3 号一次）。
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'desk', 'grove').waitFor();
  const orderBefore = await page.locator('.panel:has([data-queue="waiting"]) [data-call]').evaluateAll(
    nodes => nodes.map(node => Number(node.dataset.call)));
  assert.deepEqual(orderBefore, [3, 1, 4]);

  // 协助签到页核对同一张票：状态与前方等待人数和预约卡一致。
  await assistInspect(page, moved.key);
  assert.equal(await marked(page, 'assist-state', 'queued').count(), 1);
  await page.getByText('前方还有 2 位。').waitFor();

  // 办结 2 号后，3 号先叫；3 号主动取消，1 号自动前移为队首，不再向 4 号让位。
  await page.getByRole('button', {name: '现场工作台'}).click();
  await result(page, 'finish', marked(page, 'finish', '2'));
  const calledThree = (await result(page, 'call', marked(page, 'call', '3'))).ticket;
  const cancelledThree = await direct('cancel',
    {key: third.key, revision: calledThree.revision}, 'cancel-buffer-three');
  assert.equal(cancelledThree.state, 'cancelled');
  assert.equal(cancelledThree.number, null);
  await page.getByRole('button', {name: '刷新现场队列'}).click();
  const head = await page.locator('.panel:has([data-queue="waiting"]) [data-call]').first();
  assert.equal(Number(await head.getAttribute('data-call')), 1);
  await result(page, 'call', marked(page, 'call', '1'));
  // 1 号二次过号：失去复排资格，不再反刍进等候区。
  const secondPark = (await result(page, 'park', marked(page, 'park', '1'))).ticket;
  assert.equal(secondPark.state, 'parked');
  assert.equal(secondPark.canReturn, false);
  await retrieve(page, moved.key);
  await marked(page, 'disqualified').waitFor();
  assert.equal(await marked(page, 'return').count(), 0);

  // 4 号过号暂挂，由现场人员在协助签到页代办回场复排（每张卡一次）。
  await page.getByRole('button', {name: '现场工作台'}).click();
  await marked(page, 'desk', 'grove').waitFor();
  await result(page, 'call', marked(page, 'call', '4'));
  const parkedFour = (await result(page, 'park', marked(page, 'park', '4'))).ticket;
  assert.equal(parkedFour.number, 4);
  await assistReturn(page, fourth.key);
  const assistedBack = (await result(page, 'return', marked(page, 'assist-return'))).ticket;
  assert.equal(assistedBack.state, 'queued');
  assert.equal(assistedBack.number, 4);

  // 4 号随即改去 hall-c：立刻脱离 grove 队列，原排队号不退回号码池。
  const movedFour = await direct('move', {key: fourth.key, slot: 'hall-c',
    revision: assistedBack.revision}, 'move-returned-four');
  assert.equal(movedFour.state, 'booked');
  assert.equal(movedFour.number, null);
  // 新来者签到：grove 后续号码必须继续递增，绝不能重发 1–4。
  const fifth = await direct('book', {role: 'parcel', slot: 'grove-d'}, 'seed-fifth-ticket');
  const fifthArrived = await direct('arrive', {key: fifth.key, revision: 0, station: 'grove'}, 'arrive-fifth');
  assert.equal(fifthArrived.number, 5);
  const usedNumbers = [1, 2, 3, 4];
  assert.ok(!usedNumbers.includes(fifthArrived.number));

  monitor.boundary('summary');
  await page.getByRole('button', {name: '现场工作台'}).click();
  await tap(page, 'report');
  await tap(page, 'report-slot', 'grove-c');
  const output = await downloadReport(page);
  assert.match(output, /改签转入 1/u);
  assert.match(output, /过号暂挂 2/u);
  assert.match(output, /回场复排 1/u);
  assert.match(output, /08:5\d · 过号暂挂 · 1 号/u);
  assert.match(output, /回场复排 · 1 号/u);

  monitor.boundary('history');
  await retrieve(page, moved.key);
  await tap(page, 'history', moved.key);
  await marked(page, 'history-event', 'park').first().waitFor();
  await marked(page, 'history-event', 'return').first().waitFor();
  const actions = await page.locator('[data-history-event]').allTextContents();
  const end = await monitor.metrics();
  return {initial, end, requests: monitor.rows(),
    result: {competition, actions, first: first.number, second: second.number,
      third: thirdArrived.number, fourth: fourthArrived.number, fifth: fifthArrived.number,
      returned: returned.number, order: orderBefore, summary: output}};
}
