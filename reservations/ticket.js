import {randomBytes} from 'node:crypto';
import {must, openSlot, group, slot} from '../station/availability.js';
import {findStation, occupations, span} from '../station/timetable.js';

export {arrivalLead} from '../station/timing.js';

export function observed(ticket, now) {
  if (['booked', 'queued', 'parked'].includes(ticket.stage) && now > slot(ticket.slot).end) return 'expired';
  return ticket.stage;
}

export function ensureCurrent(ticket, revision) {
  must(Number.isSafeInteger(revision) && revision === ticket.revision, 'old_ticket', '预约卡已经更新，请重新读取',
    409, {revision: ticket.revision});
}

export function tracking(raw) {
  must(typeof raw === 'string' && /^[a-f0-9]{16}$/u.test(raw), 'invalid_code', '请提供 16 位到场代码', 400);
  return raw;
}

export function booking(input, all, now) {
  const role = group(input.role);
  const found = openSlot(input.slot, role, all, now);
  const key = randomBytes(8).toString('hex');
  return {key, role, slot: found.id, revision: 0, stage: 'booked', number: null, rank: null, returns: 0,
    events: [{kind: 'book', at: now, slot: found.id}]};
}

export function change(ticket, kind, input, all, now) {
  ensureCurrent(ticket, input.revision);
  const state = observed(ticket, now);
  must(['booked', 'queued', 'called', 'parked'].includes(state),
    state === 'expired' ? 'expired' : 'already_arrived',
    state === 'expired' ? '本班已结束，该票按过期未到处理' : '只能变更尚未办结的有效预约');
  if (state !== 'booked') must(now <= slot(ticket.slot).end, 'shift_closed', '本班已经结束，无法取消或改签');
  let chosen = ticket.slot;
  if (kind === 'move') {
    const next = slot(input.slot);
    must(next.id !== ticket.slot, 'unchanged_slot', '正在使用该时段');
    chosen = openSlot(next.id, ticket.role, all, now).id;
  }
  const leavingDesk = state !== 'booked';
  return {
    ...ticket, slot: chosen,
    stage: kind === 'cancel' ? 'cancelled' : leavingDesk ? 'booked' : state,
    number: leavingDesk ? null : ticket.number,
    rank: leavingDesk ? null : ticket.rank,
    returns: leavingDesk && kind === 'move' ? 0 : ticket.returns,
    revision: ticket.revision + 1,
    events: [...ticket.events, {kind, at: now, slot: chosen, from: ticket.slot}],
  };
}

export function present(ticket, now) {
  const spec = slot(ticket.slot);
  const place = findStation(spec.station);
  const state = observed(ticket, now);
  const result = {
    key: ticket.key, place, slot: spec.id, time: span(spec), start: spec.start, end: spec.end,
    role: ticket.role, roleName: occupations[ticket.role], revision: ticket.revision,
    state, number: ticket.number, rank: ticket.rank ?? null, returns: ticket.returns ?? 0, now,
    canReturn: state === 'parked' && (ticket.returns ?? 0) === 0 && now <= spec.end,
  };
  return result;
}

export function history(ticket) {
  return ticket.events.map(event => {
    const spec = slot(event.slot);
    const place = findStation(spec.station);
    return {...event, place: place.name, time: span(spec)};
  });
}
