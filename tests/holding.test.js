import assert from 'node:assert/strict';
import {test} from 'node:test';
import {local, operations, web} from './harness.js';

test('过号暂挂腾出窗口，回场号只在队首之后缓冲且不打断受理', t => {
  const desk = local(t);
  const task = operations(desk);
  const t1 = task.book('grove-c');
  const t2 = task.book('grove-c');
  const t3 = task.book('grove-d');
  task.advance(530);
  const a1 = task.stage('arrive', t1);
  const a2 = task.stage('arrive', t2);
  const a3 = task.stage('arrive', t3);
  assert.deepEqual([a1.number, a2.number, a3.number], [1, 2, 3]);
  const c1 = task.stage('call', a1);
  const parked = task.stage('park', c1);
  assert.equal(parked.state, 'parked');
  assert.equal(parked.number, 1);
  const view = desk.door('grove');
  assert.deepEqual(view.held.map(row => row.number), [1]);
  assert.deepEqual(view.waiting.map(row => row.number), [2, 3]);
  assert.equal(view.active.length, 0);
  const c2 = task.stage('call', a2);
  assert.equal(c2.state, 'called');

  const returned = task.stage('return', parked);
  assert.equal(returned.state, 'queued');
  assert.equal(returned.number, 1);
  assert.equal(returned.returns, 1);
  // 回场不影响正在受理的 2 号，排位为 3 号之后、其余等候号之前。
  const after = desk.door('grove');
  assert.deepEqual(after.active.map(row => row.number), [2]);
  assert.deepEqual(after.waiting.map(row => row.number), [3, 1]);
  assert.equal(after.waiting.find(row => row.number === 3).revision, a3.revision);
  assert.equal(desk.read(t1.key).ahead, 2);
  assert.equal(desk.read(t3.key).ahead, 1);

  const f2 = task.stage('finish', c2);
  assert.equal(f2.state, 'served');
  assert.throws(() => task.stage('call', returned), error => error.code === 'queue_order' && error.details.next === 3);
  const c3 = task.stage('call', a3);
  // 缓冲号 3 在被叫前取消，回场号自动前移为队首，不再向更晚号码让位。
  task.stage('cancel', c3);
  assert.equal(desk.read(t1.key).ahead, 0);
  const recalled = task.stage('call', returned);
  assert.equal(recalled.state, 'called');
});

test('二次过号失格，班末未回场归入过期未到而非滞留等候', t => {
  const desk = local(t);
  const task = operations(desk);
  const ticket = task.book('grove-c');
  task.advance(530);
  const arrived = task.stage('arrive', ticket);
  const called = task.stage('call', arrived);
  const firstPark = task.stage('park', called);
  const returned = task.stage('return', firstPark);
  const recalled = task.stage('call', returned);
  const secondPark = task.stage('park', recalled);
  assert.equal(secondPark.canReturn, false);
  assert.throws(() => task.stage('return', secondPark), {code: 'return_used'});
  task.advance(541);
  assert.equal(desk.read(ticket.key).state, 'expired');
  const door = desk.door('grove');
  assert.deepEqual(door.held, []);
  assert.deepEqual(door.waiting, []);
  const slot = desk.register('grove').slots.find(row => row.id === 'grove-c');
  assert.equal(slot.expired, 1);
  assert.equal(slot.parked, 0);
  const brief = desk.brief('grove', 'grove-c', 530, 541);
  assert.deepEqual(brief.events.map(event => event.kind),
    ['arrive', 'call', 'park', 'return', 'call', 'park']);
});

test('暂挂取消或改签立即离队，开班前名额回池且排队号永不复用', t => {
  const desk = local(t);
  const task = operations(desk);
  task.advance(470);
  const leaving = task.book('hall-a');
  const staying = task.book('hall-a');
  const leftArrive = task.stage('arrive', leaving);
  const stayArrive = task.stage('arrive', staying);
  assert.deepEqual([leftArrive.number, stayArrive.number], [1, 2]);
  const leftCall = task.stage('call', leftArrive);
  const parked = task.stage('park', leftCall);
  assert.equal(desk.register('hall').slots.find(row => row.id === 'hall-a').available, 0);
  const moved = task.send('move', {key: leaving.key, slot: 'hall-b', revision: parked.revision}).ticket;
  assert.equal(moved.state, 'booked');
  assert.equal(moved.number, null);
  assert.equal(moved.returns, 0);
  // 开班前改签：名额立即退回可约池（另一张票仍占一席）。
  const freed = desk.register('hall').slots.find(row => row.id === 'hall-a');
  assert.equal(freed.available, 1);
  const refill = task.book('hall-a');
  const refillArrive = task.stage('arrive', refill);
  assert.equal(refillArrive.number, 3);
  // 暂挂取消同样离队，后续号码继续单调递增。
  const stayCall = task.stage('call', stayArrive);
  const parkedTwo = task.stage('park', stayCall);
  task.send('cancel', {key: staying.key, revision: parkedTwo.revision});
  task.advance(500);
  const another = task.book('hall-b');
  assert.equal(task.stage('arrive', another).number, 4);
  assert.deepEqual(desk.door('hall').held, []);
});

test('班末之后暂挂票不能回场、取消或改签，等候票同理', t => {
  const desk = local(t);
  const task = operations(desk);
  task.advance(470);
  const parkedTicket = task.book('hall-a');
  const waitingTicket = task.book('hall-b');
  const arrived = task.stage('arrive', parkedTicket);
  const called = task.stage('call', arrived);
  const parked = task.stage('park', called);
  task.advance(511);
  assert.throws(() => task.stage('return', parked), {code: 'expired'});
  assert.throws(() => task.send('cancel', {key: parkedTicket.key, revision: parked.revision}),
    {code: 'expired'});
  assert.throws(() => task.send('move', {key: parkedTicket.key, slot: 'hall-b', revision: parked.revision}),
    {code: 'expired'});
  task.advance(541);
  assert.throws(() => task.send('cancel', {key: waitingTicket.key, revision: 0}), {code: 'expired'});
});

test('从未叫到的等候票班末转过期，退出队列与前方人数统计', t => {
  const desk = local(t);
  const task = operations(desk);
  task.advance(500);
  const waiting = task.book('hall-b');
  const served = task.book('hall-b');
  const sArrive = task.stage('arrive', served);
  const wArrive = task.stage('arrive', waiting);
  assert.equal(desk.read(waiting.key).ahead, 1);
  assert.equal(desk.read(served.key).ahead, 0);
  const sCall = task.stage('call', sArrive);
  task.stage('finish', sCall);
  task.advance(541);
  assert.equal(desk.read(waiting.key).state, 'expired');
  assert.equal(desk.read(waiting.key).ahead, null);
  assert.deepEqual(desk.door('hall').waiting, []);
  const slot = desk.register('hall').slots.find(row => row.id === 'hall-b');
  assert.equal(slot.expired, 1);
  assert.equal(slot.served, 1);
  assert.throws(() => task.stage('call', wArrive), {code: 'expired'});
});

test('无人等候时回场排在下一顺位，立刻可以叫号', t => {
  const desk = local(t);
  const task = operations(desk);
  task.advance(500);
  const ticket = task.book('hall-b');
  const arrived = task.stage('arrive', ticket);
  const called = task.stage('call', arrived);
  const parked = task.stage('park', called);
  const returned = task.stage('return', parked);
  assert.equal(returned.rank, 1024);
  assert.equal(desk.read(ticket.key).ahead, 0);
  const recalled = task.stage('call', returned);
  assert.equal(recalled.state, 'called');
});

test('HTTP 工作台暴露暂挂分组并受理回场复排，小结文本含新动作流水', async t => {
  const {submit, read, fetchAt} = await web(t);
  const booked = await submit('book', {role: 'parcel', slot: 'grove-c'});
  const key = booked.value.ticket.key;
  await submit('advance', {minute: 530});
  await submit('arrive', {key, revision: 0, station: 'grove'}, 'http-arrive');
  await submit('call', {key, revision: 1, station: 'grove'}, 'http-call');
  const park = await submit('park', {key, revision: 2, station: 'grove'}, 'http-park');
  assert.equal(park.value.ticket.state, 'parked');
  const desk = await read('/api/desk/grove');
  assert.deepEqual(desk.value.held.map(row => [row.number, row.stage]), [[1, 'parked']]);
  const pass = await read('/api/ticket/' + key);
  assert.equal(pass.value.canReturn, true);
  const returned = await submit('return', {key, revision: 3, station: 'grove'}, 'http-return');
  assert.equal(returned.value.ticket.state, 'queued');
  assert.equal(returned.value.ticket.number, 1);
  const sheet = await fetchAt('/api/report/grove/grove-c.txt?from=530&through=530');
  const text = await sheet.text();
  assert.match(text, /过号暂挂 1/u);
  assert.match(text, /回场复排 1/u);
  assert.match(text, /过号暂挂 · 1 号/u);
});
