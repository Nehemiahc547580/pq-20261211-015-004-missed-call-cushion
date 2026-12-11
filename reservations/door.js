import {must, slot, station} from '../station/availability.js';
import {arrivalLead, ensureCurrent, observed} from './ticket.js';

const labels = {queued: '等候', called: '办理中', served: '已办结', parked: '过号暂挂'};
export const baseRank = 1024;

const deskStages = ['queued', 'called', 'served', 'parked'];

function deskTickets(at, tickets, now) {
  station(at);
  return tickets.filter(ticket => slot(ticket.slot).station === at && deskStages.includes(ticket.stage)
    && observed(ticket, now) !== 'expired');
}

// 同一服务点的排队号永不复用：以全部签到动作里出现过的最大号作为水位。
function highWater(tickets, at) {
  let highest = 0;
  for (const ticket of tickets) {
    for (const event of ticket.events) {
      if (event.kind === 'arrive' && slot(event.slot).station === at) {
        highest = Math.max(highest, event.number);
      }
    }
  }
  return highest;
}

function waitingOrder(rows) {
  return rows.filter(entry => entry.stage === 'queued').sort((a, b) => a.rank - b.rank);
}

export function queue(at, tickets, now) {
  const site = station(at);
  const rows = deskTickets(at, tickets, now);
  const show = ticket => ({number: ticket.number, stage: observed(ticket, now), label: labels[observed(ticket, now)],
    key: ticket.key, revision: ticket.revision, slot: ticket.slot, rank: ticket.rank,
    returned: (ticket.returns ?? 0) > 0});
  return {site, now,
    waiting: waitingOrder(rows).map(show),
    active: rows.filter(ticket => ticket.stage === 'called').map(show),
    held: rows.filter(ticket => observed(ticket, now) === 'parked').map(show),
    done: rows.filter(ticket => ticket.stage === 'served').map(show)};
}

export function aheadCount(at, tickets, now, key) {
  const rows = waitingOrder(deskTickets(at, tickets, now));
  const index = rows.findIndex(entry => entry.key === key);
  if (index < 0) return null;
  return index + deskTickets(at, tickets, now).filter(entry => entry.stage === 'called').length;
}

// 回场号插到队首等候号之后，再把整个等候区重排成连续序号；其它票只改 rank，不动 revision。
// 队首若在被叫前取消/改走，重排后的固定顺序让回场号自然前移，无需再次让位。
function requeue(rows, returning) {
  const waiting = waitingOrder(rows);
  const ordered = waiting.length ? [waiting[0], returning, ...waiting.slice(1)] : [returning];
  const touched = new Map();
  ordered.forEach((entry, index) => {
    const rank = (index + 1) * baseRank;
    if (entry.rank !== rank) touched.set(entry.key, {...entry, rank});
  });
  return touched;
}

export function enter(ticket, operation, input, all, now) {
  ensureCurrent(ticket, input.revision);
  const spec = slot(ticket.slot);
  must(station(input.station).id === spec.station, 'wrong_station', '请到预约卡标明的服务点办理');
  const current = observed(ticket, now);
  const rows = deskTickets(spec.station, all, now);
  const active = rows.filter(entry => entry.stage === 'called');
  let stage = ticket.stage;
  let rank = ticket.rank;
  let number = ticket.number;
  if (operation === 'arrive') {
    must(current === 'booked', current === 'expired' ? 'expired' : 'bad_stage', '当前预约无法签到');
    must(now >= spec.start - arrivalLead, 'too_early', '可在预约开始前十分钟签到', 409,
      {opens: spec.start - arrivalLead});
    number = highWater(all, spec.station) + 1;
    rank = (waitingOrder(rows).at(-1)?.rank ?? 0) + baseRank;
    stage = 'queued';
  } else if (operation === 'call') {
    must(current === 'queued', current === 'expired' ? 'expired' : 'bad_stage', '只可叫号等待中的预约');
    must(!active.length, 'occupied', '请先完成正在受理的号码');
    const first = waitingOrder(rows)[0];
    must(first?.key === ticket.key, 'queue_order', '请选择排在最前的等候号', 409, {next: first?.number});
    stage = 'called';
  } else if (operation === 'finish') {
    must(current === 'called', 'bad_stage', '该号码尚未进入办理');
    stage = 'served';
  } else if (operation === 'park') {
    must(current === 'called', 'bad_stage', '只有正在受理的号码可以置为过号暂挂');
    stage = 'parked';
  } else if (operation === 'return') {
    must(current === 'parked', current === 'expired' ? 'expired' : 'bad_stage',
      current === 'expired' ? '本班已结束，该票按过期未到处理' : '只有过号暂挂的号码可以回场复排');
    must((ticket.returns ?? 0) === 0, 'return_used', '本张预约卡已经用过一次回场复排');
    must(now <= spec.end, 'shift_closed', '本班已经结束，无法回场复排');
    const draft = {...ticket, stage: 'queued', number, rank: null, returns: (ticket.returns ?? 0) + 1,
      revision: ticket.revision + 1,
      events: [...ticket.events, {kind: operation, at: now, slot: ticket.slot, number}]};
    const touched = requeue(rows, draft);
    const record = touched.get(draft.key) ?? draft;
    touched.delete(record.key);
    return {record, touched: [...touched.values()]};
  } else {
    must(false, 'missing_action', '没有这样的操作', 404);
  }
  const record = {...ticket, stage, number, rank, returns: ticket.returns ?? 0,
    revision: ticket.revision + 1,
    events: [...ticket.events, {kind: operation, at: now, slot: ticket.slot, number}]};
  return {record, touched: []};
}
